import { randomBytes } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import { randomUUID } from 'crypto';
import { Prisma } from '../../../prisma/generated/client';
import {
  InvoiceStatus,
  InvoiceType,
  PaymentMethod,
  VideoConsultationStatus,
} from '../../../prisma/generated/enums';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { ClinicConfigService } from '../clinic-config/clinic-config.service';
import { PaymentService } from '../payment/payment.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway, SUPPORT_STAFF_ROOM } from '../socket/events.gateway';
import { RedisService } from '../redis/redis.service';
import { OCCUPYING_APPOINTMENT_STATUSES } from '../appointment/appointment-status-policy';
import { REFUND_BANK_PLACEHOLDER } from '../refund/refund-bank-placeholder';
import {
  lockDoctorSchedule,
  lockPatientSchedule,
} from '../appointment/doctor-schedule-lock';
import { CreateVideoConsultationDto } from './dto/create-video-consultation.dto';

const consultInclude = {
  patient: {
    select: {
      id: true,
      patientCode: true,
      fullName: true,
      phone: true,
      medicalHistory: true,
      user: { select: { id: true, fullName: true, phone: true, email: true } },
    },
  },
  doctor: {
    select: {
      id: true,
      specialization: true,
      avatarUrl: true,
      user: { select: { id: true, fullName: true } },
    },
  },
} as const;

type ConsultRow = {
  id: string;
  patientId: string;
  doctorId: string;
  scheduledAt: Date;
  durationMinutes: number;
  status: VideoConsultationStatus;
  meetingUrl: string | null;
  fee: unknown;
  isPaid: boolean;
  notes: string | null;
  rescheduleHistory?: unknown;
  createdAt: Date;
  patient: {
    id?: string;
    patientCode: string;
    fullName?: string | null;
    phone?: string | null;
    medicalHistory?: string | null;
    user: {
      id: string;
      fullName: string;
      phone: string | null;
      email?: string | null;
    } | null;
  };
  doctor: {
    id: string;
    specialization: string;
    avatarUrl: string | null;
    user: { id?: string; fullName: string };
  };
};

/** Giống đổi lịch khám: tối đa 1 lần, trước giờ hẹn ít nhất 6 tiếng */
const CONSULTATION_RESCHEDULE_LIMIT = 1;
const CONSULTATION_RESCHEDULE_NOTICE_HOURS = 6;

function formatIctDateTime(value: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(value);
}

const DEFAULT_JITSI_DOMAIN =
  process.env.JITSI_DOMAIN || 'meet.darmstadt.social';

/**
 * Mã hoá đơn tư vấn video. Giữ tiền tố `INV-VC-` (PaymentService dựa vào đó để
 * nhận biết hoá đơn tư vấn); thêm hậu tố ngẫu nhiên để hai lịch tạo cùng mili giây không trùng.
 */
function buildConsultationInvoiceCode(): string {
  const suffix = randomBytes(3).toString('hex').toUpperCase();
  return `INV-VC-${Date.now()}-${suffix}`;
}

function createMeetingUrl(consultationId?: string): string {
  const roomName = consultationId
    ? `sds-consult-${consultationId}`
    : `sds-consult-${randomUUID()}`;
  return `https://${DEFAULT_JITSI_DOMAIN}/${roomName}`;
}

function unpackMeeting(raw: string | null): {
  meetingUrl: string | null;
  roomPin: string | null;
} {
  if (!raw) return { meetingUrl: null, roomPin: null };
  const [base, hash = ''] = raw.split('#');
  // Chuyển đổi meet.ffmuc.net (bị chặn iframe) & meet.jit.si (bắt đăng nhập quản trị viên) sang meet.darmstadt.social
  let cleanBase = base || null;
  if (
    cleanBase &&
    (cleanBase.includes('meet.ffmuc.net') || cleanBase.includes('meet.jit.si'))
  ) {
    cleanBase = cleanBase.replace(
      /meet\.(ffmuc\.net|jit\.si)/,
      DEFAULT_JITSI_DOMAIN,
    );
  }
  const pinMatch = /(?:^|&)sdsPin=(\d{6})(?:&|$)/.exec(hash);
  return {
    meetingUrl: cleanBase,
    roomPin: pinMatch?.[1] ?? null,
  };
}

function getIctDateDetails(input: Date | string): {
  formattedDateStr: string;
  dayOfWeek: number;
  weeklyDayOfWeek: number[];
  startOfDay: Date;
  endOfDay: Date;
} {
  let cleanStr = '';
  if (typeof input === 'string') {
    cleanStr = input.slice(0, 10);
  } else {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    cleanStr = formatter.format(input);
  }

  const [y, m, d] = cleanStr.split('-').map(Number);
  const noonUtc = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayOfWeek = noonUtc.getUTCDay();
  const weeklyDayOfWeek = dayOfWeek === 0 ? [0, 7] : [dayOfWeek];

  const startOfDay = new Date(`${cleanStr}T00:00:00.000+07:00`);
  const endOfDay = new Date(`${cleanStr}T23:59:59.999+07:00`);

  return {
    formattedDateStr: cleanStr,
    dayOfWeek,
    weeklyDayOfWeek,
    startOfDay,
    endOfDay,
  };
}

@Injectable()
export class VideoConsultationService implements OnModuleInit {
  private readonly logger = new Logger(VideoConsultationService.name);

  constructor(
    private prisma: PrismaService,
    private paymentService: PaymentService,
    private clinicConfigService: ClinicConfigService,
    private eventsGateway: EventsGateway,
    private redis: RedisService,
    @InjectQueue('mail-queue')
    private readonly mailQueue: Queue,
  ) {}

  onModuleInit() {
    // Mỗi lần chạy job đều tốn query DB (tính vào quota Prisma Postgres) nên chỉ chạy dày khi cần đúng giờ:
    // nhắc lịch "trước 10 phút" và đánh dấu bác sĩ vắng mặt cần chính xác tới khoảng 1 phút.
    // Lỗi của job phải được ghi log: nuốt lỗi im lặng thì job hỏng (không hoàn tiền,
    // không nhắc lịch) mà không ai biết.
    const logJobError = (job: string) => (err: unknown) =>
      this.logger.error(
        `Background job ${job} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    setInterval(() => {
      this.processPendingNotifications().catch(
        logJobError('processPendingNotifications'),
      );
      this.checkDoctorMissedConsultations().catch(
        logJobError('checkDoctorMissedConsultations'),
      );
    }, 60_000);
    // Đặt slot và thanh toán đã tự kiểm tra expiresAt, job này chỉ đổi trạng thái hiển thị nên chạy thưa hơn.
    setInterval(() => {
      this.cleanupExpiredBookings().catch(
        logJobError('cleanupExpiredBookings'),
      );
    }, 5 * 60_000);
  }

  private emitConsultationUpdated(params: {
    id: string;
    status: VideoConsultationStatus;
    patientUserId?: string | null;
    doctorUserId?: string | null;
    meetingUrl?: string | null;
    scheduledAt?: string;
    notes?: string | null;
  }) {
    try {
      const isTerminal =
        params.status === VideoConsultationStatus.COMPLETED ||
        params.status === VideoConsultationStatus.CANCELLED ||
        params.status === VideoConsultationStatus.EXPIRED ||
        params.status === VideoConsultationStatus.DOCTOR_MISSED;

      const publicPayload: Record<string, unknown> = {
        id: params.id,
        status: params.status,
        ...(params.scheduledAt ? { scheduledAt: params.scheduledAt } : {}),
        ...(isTerminal ? { meetingUrl: null } : {}),
      };

      const patientPayload: Record<string, unknown> = {
        ...publicPayload,
        ...(params.meetingUrl !== undefined
          ? { meetingUrl: params.meetingUrl }
          : {}),
        ...(params.notes !== undefined ? { notes: params.notes } : {}),
      };

      if (params.patientUserId) {
        this.eventsGateway.emitToUser?.(
          params.patientUserId,
          'consultation_updated',
          patientPayload,
        );
      }
      if (params.doctorUserId && params.doctorUserId !== params.patientUserId) {
        this.eventsGateway.emitToUser?.(
          params.doctorUserId,
          'consultation_updated',
          {
            ...publicPayload,
            ...(params.notes !== undefined ? { notes: params.notes } : {}),
          },
        );
      }
      this.eventsGateway.emitToRoom?.(
        SUPPORT_STAFF_ROOM,
        'consultation_updated',
        publicPayload,
      );
    } catch {
      // Ignore socket errors
    }
  }

  /** Background Job 1: Dọn dẹp các đơn đặt tư vấn hết hạn 15 phút mà chưa thanh toán (EXPIRED) */
  private async cleanupExpiredBookings() {
    const now = new Date();
    const expiredConsultations = await this.prisma.videoConsultation.findMany({
      where: {
        status: VideoConsultationStatus.PENDING_PAYMENT,
        expiresAt: { lte: now },
      },
      select: { id: true },
    });

    if (expiredConsultations.length === 0) return;
    const expiredIds = expiredConsultations.map((c) => c.id);

    await this.prisma.videoConsultation.updateMany({
      where: {
        id: { in: expiredIds },
        status: VideoConsultationStatus.PENDING_PAYMENT,
        expiresAt: { lte: now },
      },
      data: { status: VideoConsultationStatus.EXPIRED },
    });

    const confirmedExpired = await this.prisma.videoConsultation.findMany({
      where: {
        id: { in: expiredIds },
        status: VideoConsultationStatus.EXPIRED,
      },
      select: {
        id: true,
        patient: { select: { userId: true } },
        doctor: { select: { userId: true } },
      },
    });
    const confirmedExpiredIds = new Set(confirmedExpired.map((row) => row.id));

    for (const row of confirmedExpired) {
      this.emitConsultationUpdated({
        id: row.id,
        status: VideoConsultationStatus.EXPIRED,
        patientUserId: row.patient?.userId,
        doctorUserId: row.doctor?.userId,
      });
    }

    const invoices = await this.prisma.invoice.findMany({
      where: {
        status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
      },
    });

    for (const inv of invoices) {
      const items = Array.isArray(inv.items)
        ? (inv.items as Array<Record<string, any>>)
        : [];
      if (
        items.some((it) => confirmedExpiredIds.has(it?.videoConsultationId))
      ) {
        await this.prisma.invoice.updateMany({
          where: {
            id: inv.id,
            status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
          },
          data: { status: InvoiceStatus.CANCELLED },
        });
      }
    }
  }

  /** Background Job 2: Bắn các thông báo PENDING đến giờ hẹn (nhắc lịch 10p) */
  private async processPendingNotifications() {
    const now = new Date();
    const batchSize = 50;
    // Lặp tới khi hết thông báo đến hạn: chiến dịch marketing hẹn giờ có thể có hàng trăm bản ghi,
    // nếu mỗi lần job chạy chỉ xử lý 50 bản thì phải đợi nhiều chu kỳ mới gửi xong.
    for (;;) {
      const pending = await this.prisma.notification.findMany({
        where: {
          status: 'PENDING',
          scheduledAt: { lte: now },
        },
        take: batchSize,
      });
      if (pending.length === 0) return;

      await this.prisma.notification.updateMany({
        where: {
          id: { in: pending.map((item) => item.id) },
          status: 'PENDING',
        },
        data: { status: 'SENT', sentAt: now },
      });
      if (this.eventsGateway?.server) {
        for (const item of pending) {
          this.eventsGateway.server
            .to(`user_${item.userId}`)
            .emit('notification', item);
        }
      }

      if (pending.length < batchSize) return;
    }
  }

  /** Background Job 3: Xử lý trường hợp Bác sĩ vắng mặt sau 10 phút (DOCTOR_MISSED) */
  private async checkDoctorMissedConsultations() {
    const tenMinsAgo = new Date(Date.now() - 10 * 60 * 1000);
    // Bác sĩ bắt đầu buổi tư vấn thì trạng thái chuyển IN_PROGRESS, nên còn SCHEDULED sau
    // 10 phút nghĩa là bác sĩ chưa vào. Trước đây lọc thêm `meetingUrl: null`, nhưng
    // meetingUrl được gán ngay khi bệnh nhân vào phòng chờ hoặc khi gửi email nhắc lịch,
    // nên đúng trường hợp bệnh nhân đã chờ mà bác sĩ không đến lại bị bỏ sót.
    const missed = await this.prisma.videoConsultation.findMany({
      where: {
        status: VideoConsultationStatus.SCHEDULED,
        isPaid: true,
        scheduledAt: { lte: tenMinsAgo },
      },
      include: {
        patient: { select: { userId: true, fullName: true } },
        doctor: { select: { userId: true } },
      },
    });

    for (const vc of missed) {
      const transitioned = await this.prisma.videoConsultation.updateMany({
        where: { id: vc.id, status: VideoConsultationStatus.SCHEDULED },
        data: { status: VideoConsultationStatus.DOCTOR_MISSED },
      });
      if (transitioned.count !== 1) continue;

      this.emitConsultationUpdated({
        id: vc.id,
        status: VideoConsultationStatus.DOCTOR_MISSED,
        patientUserId: vc.patient.userId,
        doctorUserId: vc.doctor?.userId,
      });

      // Gắn hoá đơn của buổi tư vấn: không có invoiceId thì lễ tân không xử lý xong được
      const invoices = await this.prisma.invoice.findMany({
        where: { patientId: vc.patientId },
        select: { id: true, items: true },
      });
      const invoice = invoices.find((inv) =>
        (Array.isArray(inv.items)
          ? (inv.items as Array<Record<string, unknown>>)
          : []
        ).some((it) => it?.videoConsultationId === vc.id),
      );

      const refundCode = `REF-MISSED-${randomUUID()}`;
      await this.prisma.refundRequest.create({
        data: {
          refundCode,
          patientId: vc.patientId,
          videoConsultationId: vc.id,
          invoiceId: invoice?.id ?? null,
          bankName: REFUND_BANK_PLACEHOLDER.bankName,
          accountNumber: REFUND_BANK_PLACEHOLDER.accountNumber,
          accountHolder: vc.patient.fullName ?? 'Bệnh nhân',
          requestedAmount: vc.fee,
          refundPercent: 100,
          reason:
            'Bác sĩ không tham gia cuộc hẹn sau 10 phút. Hệ thống tự động kích hoạt hoàn tiền 100%.',
          status: 'PENDING',
        },
      });

      if (vc.patient.userId) {
        try {
          const notif = await this.prisma.notification.create({
            data: {
              userId: vc.patient.userId,
              type: 'SYSTEM',
              title: 'Bác sĩ vắng mặt – bạn được hoàn 100% phí tư vấn',
              content:
                'Rất xin lỗi vì bác sĩ không tham gia buổi tư vấn. Vui lòng vào mục Tư vấn, bấm "Cập nhật STK nhận hoàn tiền" để phòng khám chuyển khoản lại cho bạn.',
              channel: 'IN_APP',
              status: 'SENT',
              sentAt: new Date(),
            },
          });
          this.eventsGateway.emitToUser?.(
            vc.patient.userId,
            'notification',
            notif,
          );
        } catch {
          // Thông báo lỗi không được chặn việc tạo yêu cầu hoàn tiền
        }
      }
    }
  }

  async invalidateConsultationSlots(doctorId?: string) {
    try {
      if (doctorId) {
        // Key thật là `consultation:slots:v2:<doctorId>:...` (xem getAvailableSlots)
        await this.redis.delByPrefix(`consultation:slots:v2:${doctorId}:`);
      } else {
        await this.redis.delByPrefix('consultation:slots:');
      }
      await this.redis.delByPrefix('booking:window:');
      // Lịch tư vấn cũng chiếm giờ bác sĩ trong lịch khám: tăng version để
      // cache booking-options / dates / slots của lịch khám tính lại ngay.
      await this.redis.incr('booking:version');
    } catch {
      // ignore
    }
  }

  /** Lấy danh sách các gói tư vấn (ConsultationPackage) từ DB */
  async getConsultationPackages() {
    return this.redis.rememberJson('consultation:packages', 1800, async () => {
      const packages = await this.prisma.consultationPackage.findMany({
        where: { isActive: true },
        orderBy: { displayOrder: 'asc' },
      });

      return packages.map((pkg) => ({
        id: pkg.id,
        minutes: pkg.minutes,
        label: pkg.label,
        price: Number(pkg.price),
        formattedPrice: `${Number(pkg.price).toLocaleString('vi-VN')} đ`,
        description: pkg.description,
        tag: pkg.tag,
        displayOrder: pkg.displayOrder,
      }));
    });
  }

  /** Tính toán giá phí tư vấn dựa theo dữ liệu gói lưu trong DB */
  async calculateConsultationFee(durationMinutes: number): Promise<number> {
    const pkg = await this.prisma.consultationPackage.findUnique({
      where: { minutes: durationMinutes },
    });
    if (!pkg || !pkg.isActive) {
      throw new BadRequestException(
        `Gói tư vấn ${durationMinutes} phút không khả dụng trong hệ thống`,
      );
    }
    return Number(pkg.price);
  }

  /** Lấy danh sách bác sĩ tư vấn online cho bệnh nhân */
  async findDoctorsForConsultation() {
    return this.redis.rememberJson('consultation:doctors:v2', 600, async () => {
      const doctors = await this.prisma.doctor.findMany({
        where: {
          isActive: true,
          acceptsVideoConsultation: true,
          user: { status: 'ACTIVE' },
          availability: {
            some: {
              isActive: true,
              approvalStatus: 'APPROVED',
              recordType: { in: ['WEEKLY', 'DATE_OVERRIDE'] },
            },
          },
        },
        select: {
          id: true,
          specialization: true,
          licenseNumber: true,
          avatarUrl: true,
          bio: true,
          yearsExperience: true,
          position: true,
          user: {
            select: {
              fullName: true,
              email: true,
              phone: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      return doctors.map((d) => ({
        id: d.id,
        fullName: d.user.fullName,
        specialization: d.specialization,
        licenseNumber: d.licenseNumber,
        avatarUrl: d.avatarUrl,
        bio: d.bio,
        yearsExperience: d.yearsExperience,
        position: d.position,
      }));
    });
  }

  /** Tính toán slot rảnh tư vấn tuân thủ 100% lịch hoạt động setting của phòng khám */
  async getAvailableSlots(
    doctorId: string,
    dateStr: string,
    durationMinutes: number,
    excludeConsultationId?: string,
  ): Promise<string[]> {
    // excludeConsultationId: khi đổi lịch, buổi tư vấn hiện tại không được tự chặn slot của chính nó
    const cacheKey = `consultation:slots:v2:${doctorId}:${dateStr}:${durationMinutes}${
      excludeConsultationId ? `:x:${excludeConsultationId}` : ''
    }`;
    return this.redis.rememberJson(cacheKey, 60, async () => {
      const {
        formattedDateStr,
        dayOfWeek,
        weeklyDayOfWeek,
        startOfDay,
        endOfDay,
      } = getIctDateDetails(dateStr);

      const doctor = await this.prisma.doctor.findUnique({
        where: { id: doctorId },
        select: {
          id: true,
          isActive: true,
          acceptsVideoConsultation: true,
          user: { select: { status: true } },
        },
      });
      if (!doctor || !doctor.isActive || doctor.user?.status !== 'ACTIVE') {
        throw new NotFoundException('Không tìm thấy bác sĩ');
      }
      // Bác sĩ đã tắt nhận tư vấn: không mở slot mới. Lịch đã đặt vẫn được đổi giờ.
      if (doctor.acceptsVideoConsultation === false && !excludeConsultationId) {
        return [];
      }

      // 1. Kiểm tra cấu hình giờ hoạt động phòng khám (ClinicConfig)
      const clinicConfig = await this.clinicConfigService.getClinicConfig();
      const businessHours = clinicConfig.businessHours;

      const specialDate = clinicConfig.specialDates.find(
        (s) => s.date === formattedDateStr,
      );
      if (specialDate && specialDate.isClosed) {
        return [];
      }

      const daySetting = businessHours.find((bh) => bh.id === dayOfWeek);

      if (!daySetting || !daySetting.isOpen) {
        return [];
      }

      let clinicStart = daySetting.start;
      let clinicEnd = daySetting.end;

      if (
        specialDate &&
        !specialDate.isClosed &&
        specialDate.start &&
        specialDate.end
      ) {
        clinicStart = specialDate.start;
        clinicEnd = specialDate.end;
      }

      // 2. Lấy lịch làm việc của Bác sĩ trong khung giờ phòng khám
      const availability = await this.prisma.doctorAvailability.findMany({
        where: {
          doctorId,
          isActive: true,
          approvalStatus: 'APPROVED',
          OR: [
            { recordType: 'WEEKLY', dayOfWeek: { in: weeklyDayOfWeek } },
            {
              recordType: 'DATE_OVERRIDE',
              specificDate: { gte: startOfDay, lte: endOfDay },
            },
          ],
        },
      });

      if (availability.length === 0) {
        return [];
      }

      const activeWorkingHours = availability.map((a) => ({
        ...a,
        startTime: a.startTime < clinicStart ? clinicStart : a.startTime,
        endTime: a.endTime > clinicEnd ? clinicEnd : a.endTime,
      }));

      const timeOffs = await this.prisma.doctorAvailability.findMany({
        where: {
          doctorId,
          isActive: true,
          approvalStatus: 'APPROVED',
          recordType: 'TIME_OFF',
          specificDate: { gte: startOfDay, lte: endOfDay },
        },
      });

      const existingAppointments = await this.prisma.appointment.findMany({
        where: {
          doctorId,
          scheduledAt: { gte: startOfDay, lte: endOfDay },
          status: { in: OCCUPYING_APPOINTMENT_STATUSES },
        },
        select: { scheduledAt: true, endAt: true },
      });

      const now = new Date();
      const existingConsultations =
        await this.prisma.videoConsultation.findMany({
          where: {
            doctorId,
            scheduledAt: { gte: startOfDay, lte: endOfDay },
            status: { notIn: ['CANCELLED', 'EXPIRED'] },
            NOT: {
              status: 'PENDING_PAYMENT',
              expiresAt: { lte: now },
            },
            ...(excludeConsultationId
              ? { id: { not: excludeConsultationId } }
              : {}),
          },
          select: { scheduledAt: true, durationMinutes: true },
        });

      const busyRanges: { startMs: number; endMs: number }[] = [];

      if (clinicConfig.lunchBreak?.isEnabled) {
        busyRanges.push({
          startMs: new Date(
            `${formattedDateStr}T${clinicConfig.lunchBreak.start}:00.000+07:00`,
          ).getTime(),
          endMs: new Date(
            `${formattedDateStr}T${clinicConfig.lunchBreak.end}:00.000+07:00`,
          ).getTime(),
        });
      }

      for (const app of existingAppointments) {
        busyRanges.push({
          startMs: app.scheduledAt.getTime(),
          endMs: app.endAt.getTime(),
        });
      }

      for (const vc of existingConsultations) {
        const startMs = vc.scheduledAt.getTime();
        const endMs = startMs + vc.durationMinutes * 60 * 1000;
        busyRanges.push({ startMs, endMs });
      }

      for (const to of timeOffs) {
        const startMs = new Date(
          `${formattedDateStr}T${to.startTime}:00.000+07:00`,
        ).getTime();
        const endMs = new Date(
          `${formattedDateStr}T${to.endTime}:00.000+07:00`,
        ).getTime();
        busyRanges.push({ startMs, endMs });
      }

      const availableSlots: string[] = [];
      const stepMinutes = 15;

      for (const avail of activeWorkingHours) {
        let current = new Date(
          `${formattedDateStr}T${avail.startTime}:00.000+07:00`,
        );
        const availEnd = new Date(
          `${formattedDateStr}T${avail.endTime}:00.000+07:00`,
        );

        while (
          current.getTime() + durationMinutes * 60 * 1000 <=
          availEnd.getTime()
        ) {
          const slotStartMs = current.getTime();
          const slotEndMs = slotStartMs + durationMinutes * 60 * 1000;

          if (slotStartMs > Date.now()) {
            const isConflict = busyRanges.some(
              (b) => slotStartMs < b.endMs && slotEndMs > b.startMs,
            );

            if (!isConflict) {
              const timeFormatter = new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Asia/Ho_Chi_Minh',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              });
              availableSlots.push(timeFormatter.format(current));
            }
          }

          current = new Date(current.getTime() + stepMinutes * 60 * 1000);
        }
      }

      return Array.from(new Set(availableSlots)).sort();
    });
  }

  /** Đặt lịch tư vấn trực tuyến cho bệnh nhân với 15m slot locking */
  async createBooking(
    user: AuthenticatedUser,
    dto: CreateVideoConsultationDto,
  ) {
    const scheduledAt = new Date(dto.scheduledAt);
    if (isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Thời gian hẹn không hợp lệ');
    }
    if (scheduledAt.getTime() < Date.now()) {
      throw new BadRequestException('Thời gian tư vấn phải ở tương lai');
    }

    const scheduledEndMs =
      scheduledAt.getTime() + dto.durationMinutes * 60 * 1000;
    const scheduledEnd = new Date(scheduledEndMs);

    // 1. Kiểm tra Giờ hoạt động phòng khám (Clinic Operating Hours) trước khi mở transaction
    const clinicConfig = await this.clinicConfigService.getClinicConfig();
    const { formattedDateStr, dayOfWeek } = getIctDateDetails(scheduledAt);

    const specialDate = clinicConfig.specialDates.find(
      (s) => s.date === formattedDateStr,
    );
    if (specialDate && specialDate.isClosed) {
      throw new BadRequestException('Phòng khám đóng cửa vào ngày này');
    }

    const daySetting = clinicConfig.businessHours.find(
      (bh) => bh.id === dayOfWeek,
    );
    if (!daySetting || !daySetting.isOpen) {
      throw new BadRequestException('Phòng khám không mở cửa vào ngày này');
    }

    let clinicStart = daySetting.start;
    let clinicEnd = daySetting.end;
    if (
      specialDate &&
      !specialDate.isClosed &&
      specialDate.start &&
      specialDate.end
    ) {
      clinicStart = specialDate.start;
      clinicEnd = specialDate.end;
    }

    const clinicStartMs = new Date(
      `${formattedDateStr}T${clinicStart}:00.000+07:00`,
    ).getTime();
    const clinicEndMs = new Date(
      `${formattedDateStr}T${clinicEnd}:00.000+07:00`,
    ).getTime();
    if (scheduledAt.getTime() < clinicStartMs || scheduledEndMs > clinicEndMs) {
      throw new BadRequestException(
        'Thời gian tư vấn nằm ngoài giờ hoạt động của phòng khám',
      );
    }

    if (clinicConfig.lunchBreak?.isEnabled) {
      const lunchStartMs = new Date(
        `${formattedDateStr}T${clinicConfig.lunchBreak.start}:00.000+07:00`,
      ).getTime();
      const lunchEndMs = new Date(
        `${formattedDateStr}T${clinicConfig.lunchBreak.end}:00.000+07:00`,
      ).getTime();
      if (scheduledAt.getTime() < lunchEndMs && scheduledEndMs > lunchStartMs) {
        throw new BadRequestException(
          'Thời gian tư vấn trùng với giờ nghỉ trưa của phòng khám',
        );
      }
    }

    const selectedTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(scheduledAt);
    const availableSlots = await this.getAvailableSlots(
      dto.doctorId,
      formattedDateStr,
      dto.durationMinutes,
    );
    if (!availableSlots.includes(selectedTime)) {
      throw new BadRequestException(
        'Bác sĩ không có lịch làm việc vào khung giờ này',
      );
    }

    const fee = await this.calculateConsultationFee(dto.durationMinutes);

    const result = await this.prisma.$transaction(
      async (tx) => {
        await lockDoctorSchedule(tx, dto.doctorId);
        let patient = await tx.patient.findUnique({
          where: { userId: user.userId },
          include: { user: { select: { fullName: true } } },
        });

        if (!patient) {
          const userRecord = await tx.user.findUnique({
            where: { id: user.userId },
          });
          if (!userRecord) {
            throw new NotFoundException('Không tìm thấy tài khoản người dùng');
          }

          patient = await tx.patient.create({
            data: {
              userId: user.userId,
              patientCode: `BN-${Date.now().toString().slice(-6)}`,
            },
            include: { user: { select: { fullName: true } } },
          });
        }

        await lockPatientSchedule(tx, patient.id);

        const doctor = await tx.doctor.findUnique({
          where: { id: dto.doctorId },
          include: { user: { select: { fullName: true, status: true } } },
        });
        if (!doctor || !doctor.isActive || doctor.user?.status !== 'ACTIVE') {
          throw new NotFoundException('Không tìm thấy bác sĩ tư vấn');
        }

        // 2. Doctor Overlapping check
        const overlappingAppointment = await tx.appointment.findFirst({
          where: {
            doctorId: dto.doctorId,
            status: { in: OCCUPYING_APPOINTMENT_STATUSES },
            AND: [
              { scheduledAt: { lt: scheduledEnd } },
              { endAt: { gt: scheduledAt } },
            ],
          },
        });

        if (overlappingAppointment) {
          throw new BadRequestException(
            'Bác sĩ đã có lịch khám tại phòng khám vào khung giờ này',
          );
        }

        const now = new Date();
        const existingDoctorConsultations = await tx.videoConsultation.findMany(
          {
            where: {
              doctorId: dto.doctorId,
              status: { notIn: ['CANCELLED', 'EXPIRED'] },
              NOT: {
                status: 'PENDING_PAYMENT',
                expiresAt: { lte: now },
              },
              AND: [{ scheduledAt: { lt: scheduledEnd } }],
            },
            select: { scheduledAt: true, durationMinutes: true },
          },
        );

        const isDoctorConflict = existingDoctorConsultations.some((vc) => {
          const vcStart = vc.scheduledAt.getTime();
          const vcEnd = vcStart + vc.durationMinutes * 60 * 1000;
          return vcStart < scheduledEndMs && vcEnd > scheduledAt.getTime();
        });

        if (isDoctorConflict) {
          throw new BadRequestException(
            'Bác sĩ đã có lịch tư vấn trực tuyến vào khung giờ này',
          );
        }

        // 3. Patient Overlapping check
        const patientAppointmentConflict = await tx.appointment.findFirst({
          where: {
            patientId: patient.id,
            status: { in: OCCUPYING_APPOINTMENT_STATUSES },
            AND: [
              { scheduledAt: { lt: scheduledEnd } },
              { endAt: { gt: scheduledAt } },
            ],
          },
        });

        if (patientAppointmentConflict) {
          throw new BadRequestException(
            'Bạn đã có lịch khám khác tại phòng khám vào khung giờ này',
          );
        }

        const patientConsultationConflict = await tx.videoConsultation.findMany(
          {
            where: {
              patientId: patient.id,
              status: { notIn: ['CANCELLED', 'EXPIRED'] },
              NOT: {
                status: 'PENDING_PAYMENT',
                expiresAt: { lte: now },
              },
              AND: [{ scheduledAt: { lt: scheduledEnd } }],
            },
            select: { scheduledAt: true, durationMinutes: true },
          },
        );

        const isPatientConflict = patientConsultationConflict.some((vc) => {
          const vcStart = vc.scheduledAt.getTime();
          const vcEnd = vcStart + vc.durationMinutes * 60 * 1000;
          return vcStart < scheduledEndMs && vcEnd > scheduledAt.getTime();
        });

        if (isPatientConflict) {
          throw new BadRequestException(
            'Bạn đã có cuộc hẹn tư vấn trực tuyến khác vào khung giờ này',
          );
        }

        const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // Lock 15 phút

        const consultation = await tx.videoConsultation.create({
          data: {
            patientId: patient.id,
            doctorId: dto.doctorId,
            scheduledAt,
            durationMinutes: dto.durationMinutes,
            fee,
            isPaid: false,
            status: VideoConsultationStatus.PENDING_PAYMENT,
            expiresAt,
            notes: dto.notes ? dto.notes.trim() : null,
          },
          include: consultInclude,
        });

        const invoiceCode = buildConsultationInvoiceCode();
        const invoice = await tx.invoice.create({
          data: {
            invoiceCode,
            patientId: patient.id,
            invoiceType: InvoiceType.SERVICE,
            subtotal: fee,
            discountAmount: 0,
            finalAmount: fee,
            status: InvoiceStatus.ISSUED,
            issuedAt: new Date(),
            createdBy: user.userId,
            items: [
              {
                title: `Tư vấn trực tuyến (${dto.durationMinutes} phút) - Bác sĩ ${doctor.user.fullName}`,
                price: fee,
                quantity: 1,
                videoConsultationId: consultation.id,
              },
            ],
          },
        });

        const paymentDetails = await this.paymentService.createPayment(
          user.userId,
          {
            invoiceId: invoice.id,
            amount: fee,
            method: PaymentMethod.BANK_TRANSFER,
          },
          tx,
        );

        await tx.notification.create({
          data: {
            userId: user.userId,
            type: 'SYSTEM',
            title: 'Đặt lịch tư vấn trực tuyến thành công',
            content: `Đơn tư vấn với Bác sĩ ${doctor.user.fullName} lúc ${scheduledAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} ngày ${scheduledAt.toLocaleDateString('vi-VN')} đã khởi tạo. Vui lòng hoàn tất thanh toán 100% trong 15 phút để giữ vị trí slot.`,
            channel: 'IN_APP',
            status: 'SENT',
            sentAt: new Date(),
          },
        });

        const reminderTime = new Date(scheduledAt.getTime() - 10 * 60 * 1000);
        if (reminderTime.getTime() > Date.now()) {
          await tx.notification.create({
            data: {
              userId: user.userId,
              type: 'APPOINTMENT_REMINDER',
              title: '⏰ Lịch tư vấn trực tuyến sắp bắt đầu trong 10 phút',
              content: `Buổi tư vấn với Bác sĩ ${doctor.user.fullName} sẽ bắt đầu lúc ${scheduledAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}. Vui lòng chuẩn bị sẵn sàng thiết bị!`,
              channel: 'IN_APP',
              scheduledAt: reminderTime,
              status: 'PENDING',
            },
          });

          if (doctor.userId) {
            await tx.notification.create({
              data: {
                userId: doctor.userId,
                type: 'APPOINTMENT_REMINDER',
                title: '⏰ Lịch tư vấn bệnh nhân sắp bắt đầu trong 10 phút',
                content: `Bạn có buổi tư vấn trực tuyến với bệnh nhân ${patient.fullName ?? patient.user?.fullName ?? 'Bệnh nhân'} lúc ${scheduledAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}.`,
                channel: 'IN_APP',
                scheduledAt: reminderTime,
                status: 'PENDING',
              },
            });
          }
        }

        return {
          consultation: this.toSummary(consultation, false),
          invoice: {
            id: invoice.id,
            invoiceCode: invoice.invoiceCode,
            finalAmount: Number(invoice.finalAmount),
          },
          payment: paymentDetails,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 15000,
        timeout: 30000,
      },
    );

    void this.invalidateConsultationSlots(dto.doctorId);
    return result;
  }

  /** Bệnh nhân hủy lịch tư vấn & Xử lý chính sách hoàn tiền */
  async cancelBookingByPatient(user: AuthenticatedUser, id: string) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const patient = await tx.patient.findUnique({
          where: { userId: user.userId },
        });
        if (!patient) {
          throw new NotFoundException('Không tìm thấy thông tin bệnh nhân');
        }

        const consultation = await tx.videoConsultation.findUnique({
          where: { id },
        });
        if (!consultation || consultation.patientId !== patient.id) {
          throw new NotFoundException('Không tìm thấy lịch tư vấn này');
        }

        if (
          consultation.status === VideoConsultationStatus.CANCELLED ||
          consultation.status === VideoConsultationStatus.EXPIRED
        ) {
          throw new BadRequestException(
            'Buổi tư vấn này đã bị hủy hoặc hết hạn trước đó',
          );
        }

        if (consultation.status === VideoConsultationStatus.COMPLETED) {
          throw new BadRequestException(
            'Không thể hủy buổi tư vấn đã hoàn thành',
          );
        }

        const hoursUntil =
          (consultation.scheduledAt.getTime() - Date.now()) / (1000 * 60 * 60);

        let refundPercent = 0;
        let refundNote = '';

        if (hoursUntil > 24) {
          refundPercent = 100;
          refundNote = 'Hủy trước >24h: Hoàn tiền 100% phí tư vấn.';
        } else if (hoursUntil >= 4) {
          refundPercent = 50;
          refundNote = 'Hủy trước 4h - 24h: Hoàn tiền 50% phí tư vấn.';
        } else {
          refundPercent = 0;
          refundNote =
            'Hủy dưới 4h: Không áp dụng hoàn tiền theo quy định phòng khám.';
        }

        const transitioned = await tx.videoConsultation.updateMany({
          where: {
            id,
            status: {
              notIn: [
                VideoConsultationStatus.CANCELLED,
                VideoConsultationStatus.EXPIRED,
                VideoConsultationStatus.COMPLETED,
              ],
            },
          },
          data: { status: VideoConsultationStatus.CANCELLED, meetingUrl: null },
        });
        if (transitioned.count !== 1)
          throw new ConflictException(
            'Buổi tư vấn đã được xử lý bởi yêu cầu khác',
          );
        const updated = await tx.videoConsultation.findUnique({
          where: { id },
          include: consultInclude,
        });
        if (!updated) throw new NotFoundException('Không tìm thấy lịch tư vấn');

        const feeNum = Number(consultation.fee);
        const refundAmount = Math.round((feeNum * refundPercent) / 100);

        const invoices = await tx.invoice.findMany({
          where: { patientId: patient.id },
        });
        const invoice = invoices.find((inv) => {
          const items = Array.isArray(inv.items)
            ? (inv.items as Array<Record<string, any>>)
            : [];
          return items.some((it) => it?.videoConsultationId === id);
        });

        if (consultation.isPaid && refundPercent > 0) {
          const refundCode = `REF-VC-${randomUUID()}`;
          await tx.refundRequest.create({
            data: {
              refundCode,
              patientId: patient.id,
              videoConsultationId: id,
              invoiceId: invoice?.id ?? null,
              bankName: REFUND_BANK_PLACEHOLDER.bankName,
              accountNumber: REFUND_BANK_PLACEHOLDER.accountNumber,
              accountHolder: patient.fullName ?? 'Bệnh nhân',
              requestedAmount: refundAmount,
              refundPercent,
              reason: refundNote,
              status: 'PENDING',
            },
          });
        } else if (invoice && !consultation.isPaid) {
          await tx.invoice.update({
            where: { id: invoice.id },
            data: { status: InvoiceStatus.CANCELLED },
          });
        }

        await tx.notification.create({
          data: {
            userId: user.userId,
            type: 'SYSTEM',
            title: 'Hủy lịch tư vấn trực tuyến',
            content: `Đơn tư vấn ngày ${consultation.scheduledAt.toLocaleDateString('vi-VN')} đã bị hủy. ${refundNote} Số tiền hoàn lại dự kiến: ${refundAmount.toLocaleString('vi-VN')} VNĐ.`,
            channel: 'IN_APP',
            status: 'SENT',
            sentAt: new Date(),
          },
        });

        return {
          consultation: this.toSummary(updated, false),
          patientUserId: updated.patient.user?.id ?? user.userId,
          doctorUserId: updated.doctor.user?.id ?? null,
          refundInfo: {
            hoursUntilBooking: Math.round(hoursUntil * 10) / 10,
            refundPercent,
            refundAmount,
            note: refundNote,
          },
        };
      },
      { maxWait: 15000, timeout: 30000 },
    );

    void this.invalidateConsultationSlots(result.consultation.doctorId);
    this.emitConsultationUpdated({
      id: result.consultation.id,
      status: VideoConsultationStatus.CANCELLED,
      patientUserId: result.patientUserId,
      doctorUserId: result.doctorUserId,
    });
    return {
      consultation: result.consultation,
      refundInfo: result.refundInfo,
    };
  }

  /**
   * Bệnh nhân đổi lịch tư vấn (cùng bác sĩ, cùng thời lượng).
   * Quy tắc giống đổi lịch khám: chỉ lịch đã thanh toán & đang chờ tư vấn,
   * phải trước giờ hẹn hiện tại và giờ hẹn mới ít nhất 6 tiếng, tối đa 1 lần.
   */
  async rescheduleBookingByPatient(
    user: AuthenticatedUser,
    id: string,
    dto: { scheduledAt: string },
  ) {
    const patient = await this.prisma.patient.findUnique({
      where: { userId: user.userId },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('Không tìm thấy thông tin bệnh nhân');
    }

    const consultation = await this.prisma.videoConsultation.findUnique({
      where: { id },
      include: consultInclude,
    });
    if (!consultation || consultation.patientId !== patient.id) {
      throw new NotFoundException('Không tìm thấy lịch tư vấn này');
    }

    if (
      consultation.status !== VideoConsultationStatus.SCHEDULED ||
      !consultation.isPaid
    ) {
      throw new BadRequestException(
        'Chỉ có thể đổi lịch tư vấn đã thanh toán và chưa diễn ra',
      );
    }

    const history = Array.isArray(consultation.rescheduleHistory)
      ? (consultation.rescheduleHistory as Prisma.JsonArray)
      : [];
    if (history.length >= CONSULTATION_RESCHEDULE_LIMIT) {
      throw new ConflictException(
        'Lịch tư vấn này đã được đổi 1 lần, không thể đổi thêm',
      );
    }

    const noticeMs = CONSULTATION_RESCHEDULE_NOTICE_HOURS * 60 * 60 * 1000;
    if (consultation.scheduledAt.getTime() - Date.now() < noticeMs) {
      throw new ConflictException(
        `Chỉ được đổi lịch trước giờ tư vấn ít nhất ${CONSULTATION_RESCHEDULE_NOTICE_HOURS} tiếng`,
      );
    }

    const scheduledAt = new Date(dto.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('Thời gian hẹn không hợp lệ');
    }
    if (scheduledAt.getTime() - Date.now() < noticeMs) {
      throw new BadRequestException(
        `Giờ tư vấn mới phải cách hiện tại ít nhất ${CONSULTATION_RESCHEDULE_NOTICE_HOURS} tiếng`,
      );
    }
    if (scheduledAt.getTime() === consultation.scheduledAt.getTime()) {
      throw new BadRequestException(
        'Vui lòng chọn khung giờ khác lịch hiện tại',
      );
    }

    const durationMs = consultation.durationMinutes * 60 * 1000;
    const scheduledEnd = new Date(scheduledAt.getTime() + durationMs);
    const { formattedDateStr } = getIctDateDetails(scheduledAt);
    const selectedTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(scheduledAt);

    // Kiểm tra giờ mở cửa, nghỉ trưa, lịch làm việc & lịch bận của bác sĩ
    const availableSlots = await this.getAvailableSlots(
      consultation.doctorId,
      formattedDateStr,
      consultation.durationMinutes,
      consultation.id,
    );
    if (!availableSlots.includes(selectedTime)) {
      throw new BadRequestException(
        'Khung giờ này không còn trống, vui lòng chọn khung giờ khác',
      );
    }

    const previousScheduledAt = consultation.scheduledAt;
    const updated = await this.prisma.$transaction(
      async (tx) => {
        await lockDoctorSchedule(tx, consultation.doctorId);
        await lockPatientSchedule(tx, patient.id);
        const now = new Date();
        const overlapsNewRange = (vc: {
          scheduledAt: Date;
          durationMinutes: number;
        }) => {
          const start = vc.scheduledAt.getTime();
          const end = start + vc.durationMinutes * 60 * 1000;
          return start < scheduledEnd.getTime() && end > scheduledAt.getTime();
        };
        const activeConsultationWhere = {
          id: { not: consultation.id },
          status: {
            notIn: [
              VideoConsultationStatus.CANCELLED,
              VideoConsultationStatus.EXPIRED,
            ],
          },
          NOT: {
            status: VideoConsultationStatus.PENDING_PAYMENT,
            expiresAt: { lte: now },
          },
          scheduledAt: { lt: scheduledEnd },
        };

        const doctorAppointment = await tx.appointment.findFirst({
          where: {
            doctorId: consultation.doctorId,
            status: { in: OCCUPYING_APPOINTMENT_STATUSES },
            scheduledAt: { lt: scheduledEnd },
            endAt: { gt: scheduledAt },
          },
          select: { id: true },
        });
        if (doctorAppointment) {
          throw new BadRequestException(
            'Bác sĩ đã có lịch khám tại phòng khám vào khung giờ này',
          );
        }

        const doctorConsultations = await tx.videoConsultation.findMany({
          where: {
            ...activeConsultationWhere,
            doctorId: consultation.doctorId,
          },
          select: { scheduledAt: true, durationMinutes: true },
        });
        if (doctorConsultations.some(overlapsNewRange)) {
          throw new BadRequestException(
            'Bác sĩ đã có lịch tư vấn trực tuyến vào khung giờ này',
          );
        }

        const patientAppointment = await tx.appointment.findFirst({
          where: {
            patientId: patient.id,
            status: { in: OCCUPYING_APPOINTMENT_STATUSES },
            scheduledAt: { lt: scheduledEnd },
            endAt: { gt: scheduledAt },
          },
          select: { id: true },
        });
        if (patientAppointment) {
          throw new BadRequestException(
            'Bạn đã có lịch khám khác tại phòng khám vào khung giờ này',
          );
        }

        const patientConsultations = await tx.videoConsultation.findMany({
          where: { ...activeConsultationWhere, patientId: patient.id },
          select: { scheduledAt: true, durationMinutes: true },
        });
        if (patientConsultations.some(overlapsNewRange)) {
          throw new BadRequestException(
            'Bạn đã có cuộc hẹn tư vấn trực tuyến khác vào khung giờ này',
          );
        }

        const transitioned = await tx.videoConsultation.updateMany({
          where: {
            id: consultation.id,
            status: VideoConsultationStatus.SCHEDULED,
            scheduledAt: previousScheduledAt,
          },
          data: {
            scheduledAt,
            rescheduleHistory: [
              ...history,
              {
                scheduledAt: previousScheduledAt.toISOString(),
                changedAt: now.toISOString(),
                changedBy: user.userId,
              },
            ],
          },
        });
        if (transitioned.count !== 1) {
          throw new ConflictException(
            'Buổi tư vấn đã được xử lý bởi yêu cầu khác',
          );
        }

        const doctorName = consultation.doctor.user.fullName;
        const patientUserId = consultation.patient.user?.id ?? user.userId;
        const patientName =
          consultation.patient.fullName ??
          consultation.patient.user?.fullName ??
          'Bệnh nhân';
        const doctorUser = await tx.doctor.findUnique({
          where: { id: consultation.doctorId },
          select: { userId: true },
        });

        // Dời nhắc lịch "trước 10 phút" của giờ cũ sang giờ mới
        const oldReminderAt = new Date(
          previousScheduledAt.getTime() - 10 * 60 * 1000,
        );
        const newReminderAt = new Date(scheduledAt.getTime() - 10 * 60 * 1000);
        const reminderUserIds = [patientUserId, doctorUser?.userId].filter(
          (value): value is string => Boolean(value),
        );
        await tx.notification.updateMany({
          where: {
            userId: { in: reminderUserIds },
            type: 'APPOINTMENT_REMINDER',
            status: 'PENDING',
            scheduledAt: oldReminderAt,
          },
          data: { scheduledAt: newReminderAt },
        });

        const oldLabel = formatIctDateTime(previousScheduledAt);
        const newLabel = formatIctDateTime(scheduledAt);
        await tx.notification.create({
          data: {
            userId: patientUserId,
            type: 'APPOINTMENT_RESCHEDULED',
            title: 'Đổi lịch tư vấn trực tuyến thành công',
            content: `Buổi tư vấn với Bác sĩ ${doctorName} đã được đổi từ ${oldLabel} sang ${newLabel}.`,
            channel: 'IN_APP',
            status: 'SENT',
            sentAt: now,
          },
        });
        if (doctorUser?.userId) {
          await tx.notification.create({
            data: {
              userId: doctorUser.userId,
              type: 'APPOINTMENT_RESCHEDULED',
              title: 'Bệnh nhân đổi lịch tư vấn trực tuyến',
              content: `Bệnh nhân ${patientName} đã đổi buổi tư vấn từ ${oldLabel} sang ${newLabel}.`,
              channel: 'IN_APP',
              status: 'SENT',
              sentAt: now,
            },
          });
        }

        return tx.videoConsultation.findUnique({
          where: { id: consultation.id },
          include: consultInclude,
        });
      },
      { maxWait: 15000, timeout: 30000 },
    );

    if (!updated) throw new NotFoundException('Không tìm thấy lịch tư vấn');

    void this.invalidateConsultationSlots(consultation.doctorId);
    this.emitConsultationUpdated({
      id: updated.id,
      status: updated.status,
      scheduledAt: updated.scheduledAt.toISOString(),
      patientUserId: updated.patient.user?.id ?? user.userId,
      doctorUserId: updated.doctor.user?.id ?? null,
    });

    return this.toSummary(updated, false);
  }

  /** Lấy thông tin thanh toán (VietQR) cho lịch tư vấn chưa thanh toán */
  async getConsultationPaymentInfo(user: AuthenticatedUser, id: string) {
    const patient = await this.prisma.patient.findUnique({
      where: { userId: user.userId },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('Không tìm thấy bệnh nhân');
    }

    const consultation = await this.prisma.videoConsultation.findUnique({
      where: { id },
      include: {
        doctor: { select: { user: { select: { fullName: true } } } },
      },
    });

    if (!consultation || consultation.patientId !== patient.id) {
      throw new NotFoundException('Không tìm thấy lịch tư vấn này');
    }

    if (consultation.isPaid) {
      return { isPaid: true, status: consultation.status };
    }

    // Quá 15 phút chưa thanh toán (EXPIRED) hoặc đã hủy: không tạo hóa đơn mới nữa
    if (
      consultation.status === VideoConsultationStatus.EXPIRED ||
      consultation.status === VideoConsultationStatus.CANCELLED
    ) {
      return { isPaid: false, status: consultation.status };
    }

    const fee = Number(consultation.fee);

    // Lịch cũ chưa có hoá đơn thì tạo bù. Trang thanh toán gọi API này mỗi 4 giây,
    // nên khoá dòng lịch tư vấn để hai request đồng thời không tạo hai hoá đơn.
    const invoice = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM video_consultations WHERE id = ${id}::uuid FOR UPDATE`;
      const invoices = await tx.invoice.findMany({
        where: {
          patientId: patient.id,
          invoiceType: InvoiceType.SERVICE,
          status: {
            in: [
              InvoiceStatus.DRAFT,
              InvoiceStatus.ISSUED,
              InvoiceStatus.PARTIALLY_PAID,
            ],
          },
        },
        orderBy: { issuedAt: 'desc' },
      });

      const existing = invoices.find((inv) => {
        const items = Array.isArray(inv.items)
          ? (inv.items as Array<Record<string, any>>)
          : [];
        return items.some((it) => it?.videoConsultationId === id);
      });
      if (existing) return existing;

      return tx.invoice.create({
        data: {
          invoiceCode: buildConsultationInvoiceCode(),
          patientId: patient.id,
          invoiceType: InvoiceType.SERVICE,
          subtotal: fee,
          discountAmount: 0,
          finalAmount: fee,
          status: InvoiceStatus.ISSUED,
          issuedAt: new Date(),
          createdBy: user.userId,
          items: [
            {
              title: `Tư vấn trực tuyến (${consultation.durationMinutes} phút) - Bác sĩ ${consultation.doctor.user.fullName}`,
              price: fee,
              quantity: 1,
              videoConsultationId: consultation.id,
            },
          ],
        },
      });
    });

    const paymentDetails = await this.paymentService.createPayment(
      user.userId,
      {
        invoiceId: invoice.id,
        amount: fee,
        method: PaymentMethod.BANK_TRANSFER,
      },
    );

    return {
      consultationId: consultation.id,
      isPaid: false,
      fee,
      invoice: {
        id: invoice.id,
        invoiceCode: invoice.invoiceCode,
        finalAmount: Number(invoice.finalAmount),
      },
      payment: paymentDetails,
    };
  }

  /** Bệnh nhân vào phòng họp tư vấn (hỗ trợ phòng chờ khi bác sĩ chưa bắt đầu) */
  async joinPatientRoom(user: AuthenticatedUser, id: string) {
    const row = await this.getAuthorizedRow(id, user);
    if (!row.isPaid) {
      throw new BadRequestException('Lịch tư vấn chưa được thanh toán');
    }

    // Nếu ca khám đã kết thúc, đã hủy hoặc bác sĩ vắng mặt, trả về trạng thái để UI hiển thị thông điệp phù hợp thay vì quăng lỗi 400 làm sập giao diện
    const isCompleted = row.status === VideoConsultationStatus.COMPLETED;
    const isCancelled =
      row.status === VideoConsultationStatus.CANCELLED ||
      row.status === VideoConsultationStatus.EXPIRED;
    const isDoctorMissed = row.status === VideoConsultationStatus.DOCTOR_MISSED;

    // Tự động gán meetingUrl cố định nếu chưa có (chỉ cho ca đang/sắp diễn ra)
    let meetingUrl = row.meetingUrl;
    if (!meetingUrl && !isCompleted && !isCancelled && !isDoctorMissed) {
      meetingUrl = createMeetingUrl(row.id);
      await this.prisma.videoConsultation.update({
        where: { id: row.id },
        data: { meetingUrl },
      });
    }

    const { meetingUrl: cleanUrl } = unpackMeeting(meetingUrl);
    return {
      id: row.id,
      meetingUrl:
        isCompleted || isCancelled || isDoctorMissed
          ? null
          : (cleanUrl ?? meetingUrl),
      roomPin: null,
      doctorName: row.doctor.user.fullName,
      doctorAvatarUrl: row.doctor.avatarUrl,
      doctorSpecialization: row.doctor.specialization,
      scheduledAt: row.scheduledAt.toISOString(),
      durationMinutes: row.durationMinutes,
      status: row.status,
      isDoctorStarted: row.status === VideoConsultationStatus.IN_PROGRESS,
    };
  }

  /** Lấy danh sách buổi tư vấn cá nhân của bệnh nhân */
  async findByPatient(user: AuthenticatedUser) {
    const patient = await this.prisma.patient.findUnique({
      where: { userId: user.userId },
      select: { id: true },
    });
    if (!patient) return [];

    const rows = await this.prisma.videoConsultation.findMany({
      where: { patientId: patient.id },
      include: {
        patient: {
          select: {
            id: true,
            patientCode: true,
            user: { select: { fullName: true, phone: true } },
          },
        },
        doctor: {
          select: {
            id: true,
            specialization: true,
            avatarUrl: true,
            user: { select: { fullName: true } },
          },
        },
        refundRequests: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { scheduledAt: 'desc' },
    });

    return rows.map((row) => {
      const summary = this.toSummary(row as unknown as ConsultRow, true);
      const latestRefund = row.refundRequests?.[0];
      return {
        ...summary,
        doctorName: row.doctor.user.fullName,
        doctorSpecialization: row.doctor.specialization,
        doctorAvatarUrl: row.doctor.avatarUrl,
        refundRequest: latestRefund
          ? {
              id: latestRefund.id,
              refundCode: latestRefund.refundCode,
              bankName: latestRefund.bankName,
              accountNumber: latestRefund.accountNumber,
              accountHolder: latestRefund.accountHolder,
              qrCodeUrl: latestRefund.qrCodeUrl,
              requestedAmount: Number(latestRefund.requestedAmount),
              refundPercent: latestRefund.refundPercent,
              reason: latestRefund.reason,
              status: latestRefund.status,
              rejectReason: latestRefund.rejectReason,
              proofImageUrl: latestRefund.proofImageUrl,
              createdAt: latestRefund.createdAt.toISOString(),
            }
          : null,
      };
    });
  }

  async findByDoctor(user: AuthenticatedUser, doctorIdQuery?: string) {
    const doctorId = await this.resolveDoctorIdForList(user, doctorIdQuery);

    const rows = await this.prisma.videoConsultation.findMany({
      where: { doctorId },
      include: consultInclude,
      orderBy: { scheduledAt: 'desc' },
    });

    return rows.map((row) => this.toSummary(row, false));
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const row = await this.getAuthorizedRow(id, user);

    const summary = this.toSummary(row, true);
    const meetingUrl =
      row.status === VideoConsultationStatus.IN_PROGRESS ||
      row.status === VideoConsultationStatus.SCHEDULED
        ? summary.meetingUrl
        : null;
    const roomPin =
      row.status === VideoConsultationStatus.IN_PROGRESS ||
      row.status === VideoConsultationStatus.SCHEDULED
        ? ((summary as any).roomPin ?? null)
        : null;

    const chatbotConversations = await this.prisma.chatbotConversation.findMany(
      {
        where: { patientId: row.patientId },
        orderBy: { startedAt: 'desc' },
        take: 10,
      },
    );

    const chatbotSessions = chatbotConversations.map((c) => ({
      id: c.id,
      status: c.status,
      startedAt: c.startedAt.toISOString(),
      endedAt: c.endedAt ? c.endedAt.toISOString() : null,
      messages: Array.isArray(c.messages) ? c.messages : [],
    }));

    return {
      ...this.toSummary(row, true),
      ...summary,
      meetingUrl,
      roomPin,
      notes: row.notes,
      chatbotSessions,
    };
  }

  private async getAuthorizedRow(id: string, user: AuthenticatedUser) {
    const row = await this.prisma.videoConsultation.findUnique({
      where: { id },
      include: consultInclude,
    });
    if (!row) {
      throw new NotFoundException('Không tìm thấy lịch tư vấn');
    }

    if (user.roles?.includes('PATIENT')) {
      const patient = await this.prisma.patient.findUnique({
        where: { userId: user.userId },
        select: { id: true },
      });
      if (!patient || row.patientId !== patient.id) {
        throw new ForbiddenException('Bạn không có quyền xem lịch tư vấn này');
      }
    } else if (user.roles?.includes('DOCTOR')) {
      const doctor = await this.prisma.doctor.findUnique({
        where: { userId: user.userId },
        select: { id: true },
      });
      if (!doctor || row.doctorId !== doctor.id) {
        throw new ForbiddenException(
          'Bạn không phải bác sĩ phụ trách buổi này',
        );
      }
    }

    return row;
  }

  private async resolveDoctorIdForList(
    user: AuthenticatedUser,
    doctorIdQuery?: string,
  ): Promise<string> {
    if (user.roles?.includes('DOCTOR')) {
      const doctor = await this.prisma.doctor.findUnique({
        where: { userId: user.userId },
        select: { id: true },
      });
      if (!doctor) {
        throw new ForbiddenException('Tài khoản chưa được liên kết bác sĩ');
      }
      return doctor.id;
    }

    if (!doctorIdQuery) {
      throw new BadRequestException('Vui lòng truyền doctorId');
    }
    return doctorIdQuery;
  }

  private toSummary(row: ConsultRow, includeRoomPin: boolean) {
    const feeNum = Number(row.fee);
    const { meetingUrl, roomPin } = unpackMeeting(row.meetingUrl);
    const patientUser = row.patient.user;
    const patientName =
      row.patient.fullName ?? patientUser?.fullName ?? 'Bệnh nhân';
    const patientPhone = row.patient.phone ?? patientUser?.phone ?? null;

    return {
      id: row.id,
      patientId: row.patientId,
      patientCode: row.patient.patientCode,
      patientName,
      patientPhone,
      medicalHistory: row.patient.medicalHistory ?? null,
      doctorId: row.doctorId,
      doctorName: row.doctor.user.fullName,
      scheduledAt: row.scheduledAt.toISOString(),
      durationMinutes: row.durationMinutes,
      status: row.status,
      fee: feeNum,
      isPaid: row.isPaid,
      notes: row.notes,
      rescheduleCount: Array.isArray(row.rescheduleHistory)
        ? row.rescheduleHistory.length
        : 0,
      meetingUrl,
      ...(includeRoomPin ? { roomPin } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async start(id: string, user: AuthenticatedUser) {
    return this.startConsultation(id, user);
  }

  async startConsultation(id: string, user: AuthenticatedUser) {
    const row = await this.getAuthorizedRow(id, user);
    if (row.status !== VideoConsultationStatus.SCHEDULED || !row.isPaid) {
      throw new BadRequestException(
        'Chỉ có thể bắt đầu lịch đã thanh toán và đang chờ tư vấn',
      );
    }
    const now = Date.now();
    // Cho phép bắt đầu từ 60 phút trước giờ hẹn đến khi hết thời lượng + 60 phút gia hạn
    const opensAt = row.scheduledAt.getTime() - 60 * 60 * 1000;
    const closesAt =
      row.scheduledAt.getTime() + (row.durationMinutes + 60) * 60 * 1000;
    if (now < opensAt || now >= closesAt) {
      throw new BadRequestException(
        'Chỉ có thể bắt đầu từ trước giờ hẹn đến khi hết thời lượng ca khám',
      );
    }

    const existingRoom = unpackMeeting(row.meetingUrl);
    // Tái sử dụng meetingUrl đã có, không bao giờ sinh ngẫu nhiên làm lệch phòng với bệnh nhân
    const meetingUrl = existingRoom.meetingUrl ?? createMeetingUrl(row.id);

    const transitioned = await this.prisma.videoConsultation.updateMany({
      where: { id, status: VideoConsultationStatus.SCHEDULED },
      data: {
        status: VideoConsultationStatus.IN_PROGRESS,
        meetingUrl,
      },
    });
    if (transitioned.count !== 1)
      throw new ConflictException('Buổi tư vấn đã được xử lý bởi yêu cầu khác');
    const updated = {
      ...row,
      status: VideoConsultationStatus.IN_PROGRESS,
      meetingUrl,
    } as ConsultRow;

    // Phát sự kiện WebSocket Realtime cho Bệnh nhân và Bác sĩ
    this.emitConsultationUpdated({
      id: row.id,
      status: VideoConsultationStatus.IN_PROGRESS,
      patientUserId: row.patient.user?.id,
      doctorUserId: row.doctor.user?.id,
      meetingUrl,
    });

    return {
      ...this.toSummary(updated, false),
      roomPin: null,
      meetingUrl,
    };
  }

  async complete(id: string, user: AuthenticatedUser) {
    return this.completeConsultation(id, user);
  }

  async completeConsultation(
    id: string,
    user: AuthenticatedUser,
    summaryNotes?: string,
  ) {
    const row = await this.getAuthorizedRow(id, user);

    if (row.status !== VideoConsultationStatus.IN_PROGRESS) {
      throw new BadRequestException(
        'Chỉ có thể hoàn thành buổi tư vấn đang diễn ra',
      );
    }

    const notes = summaryNotes?.trim()
      ? [row.notes, `[Ghi chú tổng kết]: ${summaryNotes.trim()}`]
          .filter(Boolean)
          .join('\n\n')
      : row.notes;

    const transitioned = await this.prisma.videoConsultation.updateMany({
      where: { id, status: VideoConsultationStatus.IN_PROGRESS },
      data: {
        status: VideoConsultationStatus.COMPLETED,
        notes,
      },
    });
    if (transitioned.count !== 1)
      throw new ConflictException('Buổi tư vấn đã được xử lý bởi yêu cầu khác');
    const updated = {
      ...row,
      status: VideoConsultationStatus.COMPLETED,
      notes,
    } as ConsultRow;

    // Phát sự kiện WebSocket Realtime cho Bệnh nhân và Bác sĩ biết ca khám đã hoàn thành
    this.emitConsultationUpdated({
      id: row.id,
      status: VideoConsultationStatus.COMPLETED,
      patientUserId: row.patient.user?.id,
      doctorUserId: row.doctor.user?.id,
      meetingUrl: null,
      notes,
    });

    return this.toSummary(updated, false);
  }

  async cancel(id: string, user: AuthenticatedUser) {
    if (user.roles?.includes('PATIENT')) {
      return this.cancelBookingByPatient(user, id);
    }
    return this.cancelConsultationByDoctorOrAdmin(id, user);
  }

  async cancelConsultationByDoctorOrAdmin(id: string, user: AuthenticatedUser) {
    const row = await this.getAuthorizedRow(id, user);

    if (
      row.status === VideoConsultationStatus.CANCELLED ||
      row.status === VideoConsultationStatus.EXPIRED
    ) {
      throw new BadRequestException(
        'Buổi tư vấn này đã bị hủy hoặc hết hạn trước đó',
      );
    }

    if (row.status === VideoConsultationStatus.COMPLETED) {
      throw new BadRequestException('Không thể hủy buổi tư vấn đã hoàn thành');
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        const transitioned = await tx.videoConsultation.updateMany({
          where: {
            id,
            status: {
              in: [
                VideoConsultationStatus.SCHEDULED,
                VideoConsultationStatus.IN_PROGRESS,
              ],
            },
          },
          data: { status: VideoConsultationStatus.CANCELLED, meetingUrl: null },
        });
        if (transitioned.count !== 1) {
          throw new ConflictException(
            'Buổi tư vấn đã được xử lý bởi yêu cầu khác',
          );
        }
        const updated = {
          ...row,
          status: VideoConsultationStatus.CANCELLED,
          meetingUrl: null,
        } as ConsultRow;

        const feeNum = Number(row.fee);
        const refundPercent = 100;
        const refundAmount = feeNum;
        const refundNote =
          'Bác sĩ / Phòng khám hủy buổi tư vấn: Hoàn tiền 100% phí tư vấn.';

        const invoices = await tx.invoice.findMany({
          where: { patientId: row.patientId },
        });
        const invoice = invoices.find((inv) => {
          const items = Array.isArray(inv.items)
            ? (inv.items as Array<Record<string, any>>)
            : [];
          return items.some((it) => it?.videoConsultationId === id);
        });

        if (row.isPaid && feeNum > 0) {
          const refundCode = `REF-VC-${randomUUID()}`;
          await tx.refundRequest.create({
            data: {
              refundCode,
              patientId: row.patientId,
              videoConsultationId: id,
              invoiceId: invoice?.id ?? null,
              bankName: REFUND_BANK_PLACEHOLDER.bankName,
              accountNumber: REFUND_BANK_PLACEHOLDER.accountNumber,
              accountHolder: row.patient.fullName ?? 'Bệnh nhân',
              requestedAmount: refundAmount,
              refundPercent,
              reason: refundNote,
              status: 'PENDING',
            },
          });
        } else if (invoice && !row.isPaid) {
          await tx.invoice.update({
            where: { id: invoice.id },
            data: { status: InvoiceStatus.CANCELLED },
          });
        }

        const patientUserId = row.patient.user?.id;
        if (patientUserId) {
          await tx.notification.create({
            data: {
              userId: patientUserId,
              type: 'SYSTEM',
              title: 'Lịch tư vấn trực tuyến đã bị hủy',
              content: `Buổi tư vấn ngày ${new Date(row.scheduledAt).toLocaleDateString('vi-VN')} đã được hủy bởi bác sĩ / phòng khám. ${row.isPaid ? 'Khoản phí tư vấn sẽ được hoàn lại 100%.' : ''}`,
              channel: 'IN_APP',
              status: 'SENT',
              sentAt: new Date(),
            },
          });
        }

        return {
          consultation: this.toSummary(updated, false),
          refundInfo: {
            refundPercent,
            refundAmount,
            note: refundNote,
          },
        };
      },
      { maxWait: 15000, timeout: 30000 },
    );

    void this.invalidateConsultationSlots(row.doctorId);
    this.emitConsultationUpdated({
      id: row.id,
      status: VideoConsultationStatus.CANCELLED,
      patientUserId: row.patient.user?.id,
      doctorUserId: row.doctor.user?.id,
      meetingUrl: null,
    });
    return result;
  }

  async updateNotes(
    id: string,
    user: AuthenticatedUser,
    notes: string | null,
    previousNotes: string | null,
  ) {
    const row = await this.getAuthorizedRow(id, user);
    if (
      row.status !== VideoConsultationStatus.SCHEDULED &&
      row.status !== VideoConsultationStatus.IN_PROGRESS &&
      row.status !== VideoConsultationStatus.COMPLETED
    ) {
      throw new BadRequestException(
        'Không thể sửa ghi chú của buổi tư vấn này',
      );
    }
    const result = await this.prisma.videoConsultation.updateMany({
      where: { id: row.id, notes: previousNotes },
      data: { notes },
    });
    if (result.count !== 1)
      throw new ConflictException(
        'Ghi chú đã được cập nhật ở nơi khác. Vui lòng tải lại trang',
      );
    const updated = { ...row, notes } as ConsultRow;
    this.emitConsultationUpdated({
      id: row.id,
      status: row.status,
      patientUserId: row.patient.user?.id,
      doctorUserId: row.doctor.user?.id,
      notes,
    });
    return this.toSummary(updated, false);
  }

  async sendConsultationReminderToPatient(id: string, user: AuthenticatedUser) {
    const row = await this.getAuthorizedRow(id, user);

    const now = Date.now();
    const untilStart = row.scheduledAt.getTime() - now;
    if (
      row.status !== VideoConsultationStatus.SCHEDULED ||
      !row.isPaid ||
      untilStart < 0 ||
      untilStart > 24 * 60 * 60 * 1000
    ) {
      throw new BadRequestException(
        'Chỉ gửi nhắc cho lịch đã thanh toán trong vòng 24 giờ trước giờ hẹn',
      );
    }

    const reminderKey = `consultation:manual-reminder:${id}`;
    const reminderCount = await this.redis.incr(reminderKey);
    await this.redis.expire(reminderKey, 5 * 60);
    if (reminderCount > 1)
      throw new BadRequestException(
        'Vừa gửi lời nhắc. Vui lòng thử lại sau 5 phút',
      );

    let meetingUrl = row.meetingUrl;
    let pin: string | null = null;
    let urlOnly: string | null = null;

    if (!meetingUrl) {
      meetingUrl = createMeetingUrl();
      urlOnly = meetingUrl;

      await this.prisma.videoConsultation.update({
        where: { id },
        data: { meetingUrl },
      });
    } else {
      const unpacked = unpackMeeting(meetingUrl);
      urlOnly = unpacked.meetingUrl;
      pin = unpacked.roomPin;
    }

    const patientUser = row.patient.user;
    if (patientUser?.id) {
      await this.prisma.notification.create({
        data: {
          userId: patientUser.id,
          type: 'APPOINTMENT_REMINDER',
          title: '⏰ Nhắc nhở từ phòng khám',
          content: `Bác sĩ ${row.doctor.user.fullName} đang nhắc bạn tham gia buổi tư vấn trực tuyến. Vui lòng truy cập phòng ngay!`,
          channel: 'IN_APP',
          status: 'SENT',
          sentAt: new Date(),
        },
      });
    }

    const patientEmail = (patientUser as any)?.email;
    if (patientEmail) {
      try {
        await this.mailQueue.add('send-consultation-reminder', {
          name:
            row.patient.fullName ?? row.patient.user?.fullName ?? 'Quý khách',
          email: patientEmail,
          patientCode: row.patient.patientCode,
          doctorName: row.doctor.user.fullName,
          scheduledAt: row.scheduledAt,
          durationMinutes: row.durationMinutes,
          meetingUrl: urlOnly ?? '',
          roomPin: pin,
        });
      } catch (err) {
        this.logger.error('Failed to queue consultation reminder mail', err);
      }
    }

    return {
      success: true,
      message: 'Đã gửi thông báo và email nhắc nhở tới bệnh nhân',
    };
  }
}
