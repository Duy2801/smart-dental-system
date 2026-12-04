import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { uploadImageBuffer } from '../../common/cloudinary';
import {
  DOCTOR_CATALOG_CACHE_PREFIX,
  invalidateDoctorVisibilityCaches,
} from '../../common/doctor-cache';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { CreateDoctorDto } from './dto/create-doctor-dto';
import { UpdateDoctorDto } from './dto/update-doctor-dto';

const doctorCacheTtlSeconds = 10 * 60;

/** 'public': API không cần đăng nhập; 'staff': trang quản trị */
export type DoctorAudience = 'public' | 'staff';

@Injectable()
export class DoctorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Form nhân sự gửi ảnh chọn từ máy dạng data URL (base64, tới ~2,7MB). Lưu thẳng vào DB
   * làm API công khai /doctors nặng lên theo số bác sĩ và app mobile không hiển thị được,
   * nên tải lên Cloudinary rồi chỉ lưu link http.
   */
  private async resolveAvatar(
    value: string | undefined,
  ): Promise<string | undefined> {
    const trimmed = value?.trim();
    const match = trimmed?.match(/^data:image\/[\w.+-]+;base64,(.+)$/);
    if (!match) return trimmed;
    return uploadImageBuffer(this.config, Buffer.from(match[1], 'base64'), {
      folder: 'smart-dental/doctors/avatars',
    });
  }

  async listSpecializationNames(): Promise<string[]> {
    const [doctors, specializations] = await Promise.all([
      this.prisma.doctor.findMany({
        where: { isActive: true, user: { status: 'ACTIVE' } },
        distinct: ['specialization'],
        select: { specialization: true },
      }),
      this.prisma.specialization.findMany({
        where: { isActive: true },
        select: { name: true },
      }),
    ]);
    // Gộp, bỏ trùng không phân biệt hoa thường, giữ cách viết gặp đầu tiên
    const byKey = new Map<string, string>();
    for (const name of [
      ...specializations.map((s) => s.name),
      ...doctors.map((d) => d.specialization),
    ]) {
      const trimmed = name?.trim();
      if (trimmed && !byKey.has(trimmed.toLowerCase())) {
        byKey.set(trimmed.toLowerCase(), trimmed);
      }
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'vi'));
  }

  private includeDoctorRelations(audience: DoctorAudience = 'staff') {
    // API công khai không được trả email/SĐT/tài khoản của bác sĩ và bệnh nhân
    const isPublic = audience === 'public';
    return {
      user: isPublic
        ? { select: { fullName: true, status: true } }
        : { include: { role: true } },
      specializations: {
        include: {
          specialization: true,
        },
      },
      educations: {
        orderBy: { sortOrder: 'asc' as const },
      },
      certificates: {
        orderBy: { sortOrder: 'asc' as const },
      },
      media: {
        orderBy: { sortOrder: 'asc' as const },
      },
      reviews: {
        where: { isVisible: true },
        include: {
          patient: isPublic
            ? {
                select: {
                  fullName: true,
                  user: { select: { fullName: true } },
                },
              }
            : { include: { user: true } },
          appointment: {
            include: { treatmentMethod: { include: { service: true } } },
          },
        },
        orderBy: { createdAt: 'desc' as const },
        take: 8,
      },
    };
  }

  async createDoctor(dto: CreateDoctorDto) {
    const email = dto.email.trim().toLowerCase();
    const phone = dto.phone?.trim();
    // Tải ảnh trước transaction: không giữ khoá DB trong lúc chờ Cloudinary
    const avatarUrl = await this.resolveAvatar(dto.avatarUrl);

    const result = await this.prisma.$transaction(async (tx) => {
      const existingUser = await tx.user.findFirst({
        where: {
          OR: [{ email }, ...(phone ? [{ phone }] : [])],
        },
      });

      if (existingUser) {
        throw new ConflictException('user.email_or_phone_exists');
      }

      const existingDoctor = await tx.doctor.findFirst({
        where: {
          OR: [
            { doctorCode: dto.doctorCode.trim() },
            ...(dto.licenseNumber?.trim()
              ? [{ licenseNumber: dto.licenseNumber.trim() }]
              : []),
          ],
        },
      });

      if (existingDoctor) {
        throw new ConflictException('doctor.code_or_license_exists');
      }

      const role = await tx.role.findUnique({
        where: { code: 'DOCTOR' },
      });

      if (!role) {
        throw new BadRequestException('role.doctor_not_found');
      }

      const user = await tx.user.create({
        data: {
          email,
          phone,
          fullName: dto.fullName.trim(),
          passwordHash: await bcrypt.hash(dto.password, 10),
          emailVerified: true,
          status: 'ACTIVE',
          roleId: role.id,
        },
      });

      return tx.doctor.create({
        data: {
          userId: user.id,
          doctorCode: dto.doctorCode.trim(),
          specialization: dto.specialization.trim(),
          licenseNumber: dto.licenseNumber?.trim() || null,
          avatarUrl: avatarUrl || undefined,
          bio: dto.bio?.trim() || undefined,
          position: dto.position?.trim() || undefined,
          workplace: dto.workplace?.trim() || undefined,
          yearsExperience: dto.yearsExperience ?? 0,
          isActive: true,
        },
        include: this.includeDoctorRelations(),
      });
    });
    await this.invalidateCache();
    return result;
  }

  async getAllDoctors(
    serviceId?: string,
    specializationId?: string,
    view: 'full' | 'summary' = 'full',
    audience: DoctorAudience = 'staff',
  ) {
    const cacheKey = `${DOCTOR_CATALOG_CACHE_PREFIX}v2:list:${JSON.stringify({
      serviceId: serviceId ?? '',
      specializationId: specializationId ?? '',
      view,
      audience,
    })}`;

    return this.redis.rememberJson(
      cacheKey,
      doctorCacheTtlSeconds,
      async () => {
        let targetSpecializationId = specializationId;

        if (!targetSpecializationId && serviceId) {
          const service = await this.prisma.service.findUnique({
            where: { id: serviceId },
            select: { specializationId: true },
          });
          targetSpecializationId = service?.specializationId ?? undefined;
        }

        const where = {
          isActive: true,
          user: { status: 'ACTIVE' as const },
          ...(targetSpecializationId
            ? {
                specializations: {
                  some: {
                    specializationId: targetSpecializationId,
                  },
                },
              }
            : {}),
        };

        if (view === 'summary') {
          return this.prisma.doctor.findMany({
            where,
            select: {
              id: true,
              avatarUrl: true,
              specialization: true,
              yearsExperience: true,
              isActive: true,
              user: {
                select: {
                  fullName: true,
                  status: true,
                },
              },
            },
            orderBy: { createdAt: 'desc' },
          });
        }

        return this.prisma.doctor.findMany({
          where: {
            ...where,
          },
          include: this.includeDoctorRelations(audience),
          orderBy: { createdAt: 'desc' },
        });
      },
    );
  }

  async getDoctorById(id: string, audience: DoctorAudience = 'staff') {
    const doctor = await this.redis.rememberJson(
      `${DOCTOR_CATALOG_CACHE_PREFIX}v2:detail:${audience}:${id}`,
      doctorCacheTtlSeconds,
      () =>
        this.prisma.doctor.findUnique({
          where: { id },
          include: this.includeDoctorRelations(audience),
        }),
    );

    if (
      !doctor ||
      (audience === 'public' &&
        (!doctor.isActive || doctor.user?.status !== 'ACTIVE'))
    ) {
      throw new NotFoundException(`Doctor with id ${id} not found`);
    }

    return doctor;
  }

  async updateDoctor(id: string, dto: UpdateDoctorDto) {
    const email = dto.email?.trim().toLowerCase();
    const phone = dto.phone?.trim();
    const avatarUrl =
      dto.avatarUrl === undefined
        ? undefined
        : await this.resolveAvatar(dto.avatarUrl);

    const result = await this.prisma.$transaction(async (tx) => {
      const doctor = await tx.doctor.findUnique({
        where: { id },
        include: { user: true },
      });

      if (!doctor) {
        throw new NotFoundException(`Doctor with id ${id} not found`);
      }

      if (email || phone) {
        const duplicateUser = await tx.user.findFirst({
          where: {
            id: { not: doctor.userId },
            OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])],
          },
        });

        if (duplicateUser) {
          throw new ConflictException('user.email_or_phone_exists');
        }
      }

      if (dto.doctorCode || dto.licenseNumber) {
        const duplicateDoctor = await tx.doctor.findFirst({
          where: {
            id: { not: id },
            OR: [
              ...(dto.doctorCode
                ? [{ doctorCode: dto.doctorCode.trim() }]
                : []),
              ...(dto.licenseNumber
                ? [{ licenseNumber: dto.licenseNumber.trim() }]
                : []),
            ],
          },
        });

        if (duplicateDoctor) {
          throw new ConflictException('doctor.code_or_license_exists');
        }
      }

      await tx.user.update({
        where: { id: doctor.userId },
        data: {
          email,
          phone,
          fullName: dto.fullName?.trim(),
          status: dto.status,
          passwordHash: dto.password
            ? await bcrypt.hash(dto.password, 10)
            : undefined,
        },
      });

      return tx.doctor.update({
        where: { id },
        data: {
          doctorCode: dto.doctorCode?.trim(),
          specialization: dto.specialization?.trim(),
          licenseNumber: dto.licenseNumber?.trim(),
          avatarUrl: avatarUrl === undefined ? undefined : avatarUrl || null,
          bio: dto.bio === undefined ? undefined : dto.bio.trim() || null,
          position:
            dto.position === undefined
              ? undefined
              : dto.position.trim() || null,
          workplace:
            dto.workplace === undefined
              ? undefined
              : dto.workplace.trim() || null,
          yearsExperience: dto.yearsExperience,
          isActive:
            dto.isActive ?? (dto.status ? dto.status === 'ACTIVE' : undefined),
        },
        include: this.includeDoctorRelations(),
      });
    });
    await this.invalidateCache();
    return result;
  }

  async deleteDoctor(id: string) {
    const doctor = await this.prisma.doctor.findUnique({
      where: { id },
    });

    if (!doctor) {
      throw new NotFoundException(`Doctor with id ${id} not found`);
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: doctor.userId },
        data: { status: 'INACTIVE' },
      }),
      this.prisma.doctor.update({
        where: { id },
        data: { isActive: false },
      }),
    ]);
    await this.invalidateCache();

    return { message: 'doctor.deactivated' };
  }

  private invalidateCache() {
    return invalidateDoctorVisibilityCaches(this.redis);
  }
}
