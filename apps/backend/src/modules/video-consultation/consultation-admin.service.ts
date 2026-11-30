import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { VideoConsultationStatus } from '../../../prisma/generated/enums';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  CreateConsultationPackageDto,
  UpdateConsultationPackageDto,
} from './dto/consultation-package.dto';

/** Khung giờ tư vấn được chia theo bước 15 phút nên thời lượng gói phải là bội số của 15 */
export const CONSULTATION_MINUTES_STEP = 15;

/** Buổi tư vấn còn hiệu lực (chưa diễn ra hoặc đang diễn ra) */
const UPCOMING_STATUSES = [
  VideoConsultationStatus.PENDING_PAYMENT,
  VideoConsultationStatus.SCHEDULED,
  VideoConsultationStatus.IN_PROGRESS,
];

@Injectable()
export class ConsultationAdminService {
  private readonly logger = new Logger(ConsultationAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Tất cả gói (kể cả gói đã tắt) kèm số lượt đặt để admin cân nhắc khi sửa */
  async listPackages() {
    const [packages, usage, upcoming] = await Promise.all([
      this.prisma.consultationPackage.findMany({
        orderBy: [{ displayOrder: 'asc' }, { minutes: 'asc' }],
      }),
      this.prisma.videoConsultation.groupBy({
        by: ['durationMinutes'],
        _count: { _all: true },
      }),
      this.prisma.videoConsultation.groupBy({
        by: ['durationMinutes'],
        where: {
          status: { in: UPCOMING_STATUSES },
          scheduledAt: { gte: new Date() },
        },
        _count: { _all: true },
      }),
    ]);
    const totalBy = new Map(
      usage.map((row) => [row.durationMinutes, row._count._all]),
    );
    const upcomingBy = new Map(
      upcoming.map((row) => [row.durationMinutes, row._count._all]),
    );

    return packages.map((pkg) => ({
      id: pkg.id,
      minutes: pkg.minutes,
      label: pkg.label,
      price: Number(pkg.price),
      description: pkg.description,
      tag: pkg.tag,
      displayOrder: pkg.displayOrder,
      isActive: pkg.isActive,
      bookingCount: totalBy.get(pkg.minutes) ?? 0,
      upcomingCount: upcomingBy.get(pkg.minutes) ?? 0,
      updatedAt: pkg.updatedAt.toISOString(),
    }));
  }

  async createPackage(dto: CreateConsultationPackageDto) {
    this.assertMinutes(dto.minutes);
    const existing = await this.prisma.consultationPackage.findUnique({
      where: { minutes: dto.minutes },
    });
    if (existing) {
      throw new ConflictException(
        `Đã có gói ${dto.minutes} phút. Hãy sửa gói đó thay vì tạo mới.`,
      );
    }

    const maxOrder = await this.prisma.consultationPackage.aggregate({
      _max: { displayOrder: true },
    });
    const created = await this.prisma.consultationPackage.create({
      data: {
        minutes: dto.minutes,
        label: dto.label,
        price: this.normalizePrice(dto.price),
        description: dto.description,
        tag: dto.tag?.trim() || null,
        displayOrder: dto.displayOrder ?? (maxOrder._max.displayOrder ?? 0) + 1,
        isActive: dto.isActive ?? true,
      },
    });
    await this.invalidateCaches();
    return { id: created.id };
  }

  async updatePackage(id: string, dto: UpdateConsultationPackageDto) {
    const pkg = await this.prisma.consultationPackage.findUnique({
      where: { id },
    });
    if (!pkg) throw new NotFoundException('Không tìm thấy gói tư vấn');

    if (dto.minutes !== undefined && dto.minutes !== pkg.minutes) {
      this.assertMinutes(dto.minutes);
      // Buổi tư vấn chỉ lưu số phút: đổi số phút của gói đã có lịch sẽ làm lệch lịch sử/báo cáo
      const used = await this.prisma.videoConsultation.count({
        where: { durationMinutes: pkg.minutes },
      });
      if (used > 0) {
        throw new BadRequestException(
          'Gói này đã có lịch đặt nên không đổi được thời lượng. Hãy tạo gói mới và tắt gói cũ.',
        );
      }
      const duplicate = await this.prisma.consultationPackage.findUnique({
        where: { minutes: dto.minutes },
      });
      if (duplicate) {
        throw new ConflictException(`Đã có gói ${dto.minutes} phút`);
      }
    }

    if (dto.isActive === false && pkg.isActive) {
      const activeCount = await this.prisma.consultationPackage.count({
        where: { isActive: true },
      });
      if (activeCount <= 1) {
        throw new BadRequestException(
          'Phải còn ít nhất 1 gói tư vấn đang mở để bệnh nhân đặt lịch.',
        );
      }
    }

    await this.prisma.consultationPackage.update({
      where: { id },
      data: {
        minutes: dto.minutes,
        label: dto.label,
        price:
          dto.price === undefined ? undefined : this.normalizePrice(dto.price),
        description: dto.description,
        tag: dto.tag === undefined ? undefined : dto.tag.trim() || null,
        displayOrder: dto.displayOrder,
        isActive: dto.isActive,
      },
    });
    await this.invalidateCaches();
    return { id };
  }

  /** Bác sĩ đang hoạt động kèm trạng thái nhận tư vấn và số buổi sắp tới */
  async listDoctors() {
    const now = new Date();
    const doctors = await this.prisma.doctor.findMany({
      where: { isActive: true, user: { status: 'ACTIVE' } },
      select: {
        id: true,
        doctorCode: true,
        specialization: true,
        avatarUrl: true,
        acceptsVideoConsultation: true,
        user: { select: { fullName: true } },
        availability: {
          where: { isActive: true, approvalStatus: 'APPROVED' },
          select: { id: true },
          take: 1,
        },
        _count: {
          select: {
            videoConsultations: {
              where: {
                status: { in: UPCOMING_STATUSES },
                scheduledAt: { gte: now },
              },
            },
          },
        },
      },
      orderBy: { user: { fullName: 'asc' } },
    });

    return doctors.map((doctor) => ({
      id: doctor.id,
      doctorCode: doctor.doctorCode,
      fullName: doctor.user.fullName,
      specialization: doctor.specialization,
      avatarUrl: doctor.avatarUrl,
      acceptsVideoConsultation: doctor.acceptsVideoConsultation,
      hasApprovedSchedule: doctor.availability.length > 0,
      upcomingConsultations: doctor._count.videoConsultations,
    }));
  }

  async setDoctorAcceptsConsultation(doctorId: string, accepts: boolean) {
    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      select: { id: true },
    });
    if (!doctor) throw new NotFoundException('Không tìm thấy bác sĩ');

    await this.prisma.doctor.update({
      where: { id: doctorId },
      data: { acceptsVideoConsultation: accepts },
    });
    await this.invalidateCaches(doctorId);
    return { id: doctorId, acceptsVideoConsultation: accepts };
  }

  private assertMinutes(minutes: number) {
    if (minutes % CONSULTATION_MINUTES_STEP !== 0) {
      throw new BadRequestException(
        `Thời lượng phải là bội số của ${CONSULTATION_MINUTES_STEP} phút (15, 30, 45, 60...)`,
      );
    }
  }

  /** Làm tròn tới nghìn đồng để giá hiển thị và chuyển khoản gọn, dễ đối soát */
  private normalizePrice(price: number) {
    return Math.round(price / 1000) * 1000;
  }

  /** Bệnh nhân và chatbot đọc gói/bác sĩ qua cache: xoá để thấy thay đổi ngay */
  private async invalidateCaches(doctorId?: string) {
    try {
      await Promise.all([
        this.redis.del('consultation:packages'),
        this.redis.del('consultation:doctors:v2'),
        this.redis.delByPrefix(
          doctorId
            ? `consultation:slots:v2:${doctorId}:`
            : 'consultation:slots:',
        ),
      ]);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to invalidate consultation cache: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
