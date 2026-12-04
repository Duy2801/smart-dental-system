import { InjectQueue } from '@nestjs/bull';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Queue } from 'bull';
import { randomBytes } from 'crypto';
import {
  AppointmentPaymentOption,
  AppointmentPaymentStatus,
  AppointmentStatus,
  BookingSource,
  DiscountType,
  InvoiceStatus,
  InvoiceType,
  VideoConsultationStatus,
} from '../../../prisma/generated/enums';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../../../prisma/generated/client';
import { ClinicConfigService } from '../clinic-config/clinic-config.service';
import { NotificationService } from '../notification/notification.service';
import { RedisService } from '../redis/redis.service';
import { nextDailyCode } from '../../common/daily-code';
import {
  BusinessHourDto,
  ClinicSpecialDateDto,
  LunchBreakDto,
} from '../clinic-config/dto/update-clinic-config.dto';
import { overlapsLunchBreak } from '../clinic-config/clinic-schedule-time';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { CreateStaffAppointmentDto } from './dto/create-staff-appointment.dto';
import { OCCUPYING_APPOINTMENT_STATUSES } from './appointment-status-policy';
import {
  lockDoctorSchedule,
  lockPatientSchedule,
} from './doctor-schedule-lock';

const activeAppointmentStatuses = OCCUPYING_APPOINTMENT_STATUSES;
const activeVideoConsultationStatuses = [
  VideoConsultationStatus.PENDING_PAYMENT,
  VideoConsultationStatus.SCHEDULED,
  VideoConsultationStatus.IN_PROGRESS,
];

const incompleteAppointmentStatuses = [...activeAppointmentStatuses];
const patientCancelableStatuses: AppointmentStatus[] = [
  AppointmentStatus.PENDING,
  AppointmentStatus.CONFIRMED,
];
const patientReschedulableStatuses: AppointmentStatus[] = [
  ...patientCancelableStatuses,
];
const patientRescheduleNoticeHours = 6;
const noShowOnlineBookingBlockedThreshold = 3;
/** Bệnh nhân tự đặt/đổi lịch online: tối đa hôm nay + 14 ngày (15 ngày hiện trên lịch chọn) */
export const ONLINE_BOOKING_MAX_DAYS_AHEAD = 14;

const appointmentInclude = {
  patient: {
    include: {
      user: true,
      // Quan hệ người khám với tài khoản đặt lịch (bản thân / con / cha / mẹ...)
      patientAccounts: { select: { userId: true, relationship: true } },
    },
  },
  doctor: { include: { user: true } },
  treatmentMethod: { include: { service: true } },
  medicalRecords: { select: { id: true }, take: 1 },
  invoices: {
    select: {
      id: true,
      invoiceCode: true,
      invoiceType: true,
      status: true,
      items: true,
      subtotal: true,
      discountAmount: true,
      finalAmount: true,
      issuedAt: true,
      payments: {
        select: {
          id: true,
          amount: true,
          status: true,
          paymentMethod: true,
          paidAt: true,
        },
        orderBy: { createdAt: 'asc' as const },
      },
    },
  },
};

type BookingOptionQuery = {
  serviceId?: string;
  treatmentMethodId?: string;
  doctorId?: string;
  date?: string;
  time?: string;
  appointmentId?: string;
};

type AppointmentSlotSnapshot = {
  id?: string;
  doctorId: string;
  scheduledAt: Date;
  endAt: Date;
};

type PatientBookingPolicy = {
  noShowCount: number;
  requiresDeposit: boolean;
  onlineBookingBlocked: boolean;
};

/** Lịch PENDING đã qua giờ kết thúc quá khoảng này mà chưa được xác nhận thì tự huỷ */
export const STALE_PENDING_GRACE_MS = 2 * 60 * 60 * 1000;
const STALE_PENDING_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
export const STALE_PENDING_CANCELLATION_REASON =
  'Tự động huỷ: đã qua giờ hẹn nhưng phòng khám chưa xác nhận lịch.';

@Injectable()
export class AppointmentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppointmentService.name);
  private stalePendingTimer?: ReturnType<typeof setInterval>;

  constructor(
    private prisma: PrismaService,
    private clinicConfigService: ClinicConfigService,
    private notificationService: NotificationService,
    private redis: RedisService,
    @InjectQueue('mail-queue') private readonly mailQueue: Queue,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    const run = () =>
      this.cancelStalePendingAppointments().catch((err: unknown) =>
        this.logger.error(
          `Background job cancelStalePendingAppointments failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    void run();
    this.stalePendingTimer = setInterval(
      () => void run(),
      STALE_PENDING_SWEEP_INTERVAL_MS,
    );
    this.stalePendingTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.stalePendingTimer) clearInterval(this.stalePendingTimer);
  }

  /**
   * Lịch hẹn vẫn "Chờ xác nhận" dù đã qua giờ khám (quá STALE_PENDING_GRACE_MS) thì không
   * còn ý nghĩa: chuyển sang CANCELLED (không phải NO_SHOW, vì lỗi không do bệnh nhân,
   * nên không bị tính vào giới hạn vắng mặt). Không gửi email.
   */
  async cancelStalePendingAppointments(now = new Date()) {
    const cutoff = new Date(now.getTime() - STALE_PENDING_GRACE_MS);
    const stale = await this.prisma.appointment.findMany({
      where: { status: AppointmentStatus.PENDING, endAt: { lt: cutoff } },
      select: { id: true, patientId: true },
      take: 500,
    });
    if (stale.length === 0) return 0;

    const result = await this.prisma.appointment.updateMany({
      where: {
        id: { in: stale.map((row) => row.id) },
        status: AppointmentStatus.PENDING,
      },
      data: {
        status: AppointmentStatus.CANCELLED,
        cancellationReason: STALE_PENDING_CANCELLATION_REASON,
        cancelledAt: now,
      },
    });

    const patientIds = [
      ...new Set(stale.map((row) => row.patientId).filter(Boolean)),
    ] as string[];
    await this.invalidateBookingCache();
    await Promise.all(
      patientIds.map((id) =>
        this.redis.del(`patient:records:${id}`).catch(() => undefined),
      ),
    );
    this.logger.log(
      `Auto-cancelled ${result.count} stale pending appointment(s)`,
    );
    return result.count;
  }

  private withDerivedService<T extends Record<string, any>>(appointment: T) {
    const service =
      appointment.service ?? appointment.treatmentMethod?.service ?? null;
    return {
      ...appointment,
      service,
      serviceId:
        appointment.serviceId ??
        (service && typeof service === 'object' && 'id' in service
          ? (service as { id: string }).id
          : null),
    };
  }

  private withDerivedServices<T extends Record<string, any>>(
    appointments: T[],
  ) {
    return appointments.map((appointment) =>
      this.withDerivedService(appointment),
    );
  }

  async createAppointmentForReceptionist(
    staffUserId: string,
    dto: CreateStaffAppointmentDto,
  ) {
    const scheduledAt = new Date(dto.scheduledAt);
    if (
      dto.walkIn &&
      !Number.isNaN(scheduledAt.getTime()) &&
      this.formatDateId(scheduledAt) !== this.formatDateId(new Date())
    ) {
      throw new BadRequestException('appointment.walk_in_today_only');
    }

    const appointment = await this.createAppointment({
      patientId: dto.patientId,
      doctorId: dto.doctorId,
      treatmentMethodId: dto.treatmentMethodId,
      scheduledAt: dto.scheduledAt,
      notes: dto.notes,
      paymentOption: AppointmentPaymentOption.PAY_AT_COUNTER,
      bookingSource: BookingSource.RECEPTIONIST,
      createdBy: staffUserId,
      skipOnlineBookingBlock: true,
      notify: false,
    });

    if (dto.walkIn) {
      const updated = await this.prisma.appointment.update({
        where: { id: appointment.id },
        data: {
          status: AppointmentStatus.CHECKED_IN,
          checkedInAt: new Date(),
        },
        include: appointmentInclude,
      });
      return this.withDerivedService(updated);
    }

    const updated = await this.prisma.appointment.update({
      where: { id: appointment.id },
      data: {
        status: AppointmentStatus.CONFIRMED,
        scheduleConfirmedAt: new Date(),
      },
      include: appointmentInclude,
    });
    const result = this.withDerivedService(updated);
    void this.dispatchAppointmentConfirmationNotification(result);
    return result;
  }

  async createAppointmentForPatient(userId: string, dto: CreateAppointmentDto) {
    const patient = dto.patientId
      ? await this.ensureUserCanBookPatient(userId, dto.patientId)
      : await this.findOrCreatePatientProfile(userId);

    return this.createAppointment({
      patientId: patient.id,
      doctorId: dto.doctorId,
      treatmentMethodId: dto.treatmentMethodId,
      scheduledAt: dto.scheduledAt,
      notes: dto.notes,
      paymentOption: AppointmentPaymentOption.PAY_AT_COUNTER,
      promotionCode: dto.promotionCode,
      bookingSource: BookingSource.PATIENT_APP,
      createdBy: userId,
    });
  }

  async rescheduleAppointmentForPatient(
    userId: string,
    appointmentId: string,
    dto: { scheduledAt: string },
  ) {
    const ownerWhere = await this.buildPatientAppointmentOwnerWhere(userId);
    const appointment = await this.prisma.appointment.findFirst({
      where: {
        id: appointmentId,
        ...ownerWhere,
      },
      include: {
        doctor: true,
        treatmentMethod: true,
      },
    });

    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }

    if (appointment.patientId) {
      await this.ensureUserCanBookPatient(userId, appointment.patientId);
    }

    this.ensurePatientRescheduleAllowed(appointment);
    this.ensureOnlineBookingAllowed(
      await this.getPatientBookingPolicy(
        appointment.patientId,
        appointment.createdBy,
      ),
    );

    const previousSchedule = {
      scheduledAt: appointment.scheduledAt,
      endAt: appointment.endAt,
      status: appointment.status,
      changedAt: new Date(),
    };

    const rescheduleHistory = Array.isArray(appointment.rescheduleHistory)
      ? appointment.rescheduleHistory
      : [];

    if (rescheduleHistory.length >= 1) {
      throw new ConflictException('appointment.reschedule_limit_reached');
    }

    const scheduledAt = new Date(dto.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('appointment.invalid_time');
    }
    if (scheduledAt <= new Date()) {
      throw new BadRequestException('appointment.time_in_past');
    }
    this.ensureWithinOnlineBookingWindow(scheduledAt);

    const endAt = new Date(
      scheduledAt.getTime() +
        (appointment.treatmentMethod?.durationMinutes ?? 30) * 60 * 1000,
    );

    if (
      !this.hasRequiredNoticeBeforeAppointment(
        scheduledAt,
        patientRescheduleNoticeHours,
      )
    ) {
      throw new ConflictException('appointment.reschedule_deadline_passed');
    }

    await this.ensureClinicOpen(scheduledAt, endAt);
    await this.ensureDoctorAvailableForExistingAppointment(
      appointment.doctorId,
      appointment.id,
      scheduledAt,
      endAt,
    );
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockDoctorSchedule(tx, appointment.doctorId);
      if (appointment.patientId) {
        await lockPatientSchedule(tx, appointment.patientId);
      }
      // Đọc lại sau khi đã khoá: hai request đổi lịch gửi cùng lúc đều đọc thấy
      // "chưa đổi lần nào" ở bước kiểm tra phía trên, nên phải kiểm tra lại tại đây.
      const fresh = await tx.appointment.findUnique({
        where: { id: appointment.id },
        select: { status: true, rescheduleHistory: true },
      });
      const freshHistory = Array.isArray(fresh?.rescheduleHistory)
        ? fresh.rescheduleHistory
        : [];
      if (!fresh || freshHistory.length >= 1) {
        throw new ConflictException('appointment.reschedule_limit_reached');
      }
      this.ensurePatientRescheduleAllowed({ ...appointment, ...fresh });
      await this.ensurePatientHasNoOverlappingAppointment(
        appointment.patientId,
        appointment.createdBy,
        scheduledAt,
        endAt,
        appointment.id,
        tx,
      );
      await this.ensureNoConflict(
        appointment.doctorId,
        scheduledAt,
        endAt,
        appointment.id,
        tx,
      );
      return tx.appointment.update({
        where: { id: appointment.id },
        data: {
          scheduledAt,
          endAt,
          rescheduleHistory: [...freshHistory, previousSchedule],
        },
        include: appointmentInclude,
      });
    });
    void this.invalidateBookingCache(
      userId,
      appointment.patientId || undefined,
    );
    const result = this.withDerivedService(updated);
    void this.dispatchAppointmentRescheduledNotification(
      result,
      previousSchedule.scheduledAt,
      scheduledAt,
    );
    return result;
  }

  async cancelAppointmentForPatient(userId: string, appointmentId: string) {
    const ownerWhere = await this.buildPatientAppointmentOwnerWhere(userId);
    const appointment = await this.prisma.appointment.findFirst({
      where: {
        id: appointmentId,
        ...ownerWhere,
      },
      include: appointmentInclude,
    });

    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }

    if (appointment.patientId) {
      await this.ensureUserCanBookPatient(userId, appointment.patientId);
    }

    this.ensurePatientCancellationAllowed(appointment);

    const claimed = await this.prisma.appointment.updateMany({
      where: {
        id: appointment.id,
        status: { in: patientCancelableStatuses },
      },
      data: {
        status: AppointmentStatus.CANCELLATION_REQUESTED,
        cancellationReason: 'Cancellation requested by patient',
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException('appointment.cancel_not_allowed');
    }

    await this.invalidateBookingCache(
      userId,
      appointment.patientId || undefined,
      { requireVersionBump: true },
    );
    return this.withDerivedService({
      ...appointment,
      status: AppointmentStatus.CANCELLATION_REQUESTED,
      cancellationReason: 'Cancellation requested by patient',
    });
  }

  async findByDoctorAndWeek(doctorId: string, from: string, to: string) {
    const parseBound = (raw: string, endOfDay: boolean) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [y, m, d] = raw.split('-').map(Number);
        const utc = Date.UTC(
          y,
          m - 1,
          d,
          endOfDay ? 23 : 0,
          endOfDay ? 59 : 0,
          endOfDay ? 59 : 0,
          endOfDay ? 999 : 0,
        );
        return new Date(utc - 7 * 60 * 60_000);
      }
      const value = new Date(raw);
      if (endOfDay) value.setHours(23, 59, 59, 999);
      return value;
    };

    const fromDate = parseBound(from, false);
    const toDate = parseBound(to, true);

    const appointments = await this.prisma.appointment.findMany({
      where: {
        doctorId,
        scheduledAt: { gte: fromDate, lte: toDate },
      },
      include: appointmentInclude,
      orderBy: { scheduledAt: 'asc' },
    });
    return this.withDerivedServices(appointments);
  }

  async findByDate(params: {
    date?: string;
    from?: string;
    to?: string;
    doctorId?: string;
    search?: string;
  }) {
    const fromRaw = params.from ?? params.date;
    const toRaw = params.to ?? params.date;
    if (!fromRaw || !toRaw) {
      throw new BadRequestException('appointment.date_required');
    }

    const parseBound = (raw: string, endOfDay: boolean) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        return endOfDay
          ? new Date(`${raw}T23:59:59.999+07:00`)
          : new Date(`${raw}T00:00:00.000+07:00`);
      }
      const value = new Date(raw);
      if (endOfDay) value.setHours(23, 59, 59, 999);
      return value;
    };

    const fromDate = parseBound(fromRaw, false);
    const toDate = parseBound(toRaw, true);
    const search = params.search?.trim();

    const appointments = await this.prisma.appointment.findMany({
      where: {
        ...(params.doctorId ? { doctorId: params.doctorId } : {}),
        scheduledAt: { gte: fromDate, lte: toDate },
        ...(search
          ? {
              OR: [
                {
                  appointmentCode: {
                    contains: search,
                    mode: 'insensitive',
                  },
                },
                {
                  patient: {
                    is: {
                      OR: [
                        { fullName: { contains: search, mode: 'insensitive' } },
                        { phone: { contains: search } },
                        {
                          user: {
                            is: {
                              OR: [
                                {
                                  fullName: {
                                    contains: search,
                                    mode: 'insensitive',
                                  },
                                },
                                { phone: { contains: search } },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            }
          : {}),
      },
      include: appointmentInclude,
      orderBy: { scheduledAt: 'asc' },
    });
    return this.withDerivedServices(appointments);
  }

  async findOne(appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: appointmentInclude,
    });
    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    return this.withDerivedService(appointment);
  }

  async confirmAppointment(appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { scheduledAt: true },
    });
    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    if (
      this.formatDateId(appointment.scheduledAt) < this.formatDateId(new Date())
    ) {
      throw new BadRequestException(
        'appointment.cannot_confirm_past_appointment',
      );
    }
    const updated = await this.transitionAppointment(
      appointmentId,
      [AppointmentStatus.PENDING],
      {
        status: AppointmentStatus.CONFIRMED,
        scheduleConfirmedAt: new Date(),
      },
      'appointment.must_be_pending_to_confirm',
    );
    void this.dispatchAppointmentConfirmationNotification(updated);
    return updated;
  }

  async checkInAppointment(
    appointmentId: string,
    notes?: string,
    medicalHistoryConfirmed = false,
  ) {
    if (!medicalHistoryConfirmed) {
      throw new BadRequestException(
        'appointment.medical_history_confirmation_required',
      );
    }
    const current = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { notes: true, scheduledAt: true },
    });
    if (!current) {
      throw new BadRequestException('appointment.not_found');
    }
    if (
      this.formatDateId(current.scheduledAt) !== this.formatDateId(new Date())
    ) {
      throw new BadRequestException('appointment.check_in_today_only');
    }
    const checkInOpensAt = current.scheduledAt.getTime() - 30 * 60 * 1000;
    if (Date.now() < checkInOpensAt) {
      throw new BadRequestException('appointment.check_in_too_early');
    }

    const staffNote = notes?.trim();
    const mergedNotes = staffNote
      ? [current.notes, `[Check-in] ${staffNote}`].filter(Boolean).join('\n')
      : undefined;

    const claimed = await this.prisma.appointment.updateMany({
      where: {
        id: appointmentId,
        status: {
          in: [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED],
        },
      },
      data: {
        status: AppointmentStatus.CHECKED_IN,
        checkedInAt: new Date(),
        ...(mergedNotes ? { notes: mergedNotes } : {}),
      },
    });
    if (claimed.count !== 1) {
      throw new BadRequestException(
        'appointment.must_be_confirmed_to_check_in',
      );
    }
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: appointmentInclude,
    });
    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    void this.invalidateBookingCache(
      appointment.createdBy,
      appointment.patientId || undefined,
    );
    const updated = this.withDerivedService(appointment);
    void this.dispatchAppointmentCheckInNotification(updated);
    return updated;
  }

  async findDoctorByUserId(userId: string) {
    return this.prisma.doctor.findUnique({
      where: { userId },
    });
  }

  async markNoShow(appointmentId: string) {
    const appt = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { scheduledAt: true },
    });
    if (!appt) {
      throw new BadRequestException('appointment.not_found');
    }
    if (new Date(appt.scheduledAt) > new Date()) {
      throw new BadRequestException('appointment.cannot_mark_future_no_show');
    }
    return this.transitionAppointment(
      appointmentId,
      [AppointmentStatus.PENDING, AppointmentStatus.CONFIRMED],
      { status: AppointmentStatus.NO_SHOW },
      'appointment.cannot_mark_no_show',
    );
  }

  async cancelByStaff(appointmentId: string, reason?: string) {
    const cancellationReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim().slice(0, 500)
        : 'Cancelled by staff';
    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.appointment.updateMany({
        where: {
          id: appointmentId,
          status: {
            in: [
              AppointmentStatus.PENDING,
              AppointmentStatus.CONFIRMED,
              AppointmentStatus.CANCELLATION_REQUESTED,
            ],
          },
        },
        data: {
          status: AppointmentStatus.CANCELLED,
          cancelledAt: new Date(),
          cancellationReason,
        },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('appointment.cannot_cancel');
      }
      await tx.invoice.updateMany({
        where: {
          appointmentId,
          status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
        },
        data: { status: InvoiceStatus.CANCELLED },
      });
      const appointment = await tx.appointment.findUnique({
        where: { id: appointmentId },
        include: appointmentInclude,
      });
      if (!appointment) {
        throw new BadRequestException('appointment.not_found');
      }
      return this.withDerivedService(appointment);
    });
    void this.invalidateBookingCache(
      updated.createdBy,
      updated.patientId || undefined,
    );
    void this.dispatchAppointmentCancelledNotification(
      updated,
      cancellationReason,
    );
    return updated;
  }

  /** Lễ tân/admin đổi giờ — không áp hạn mức/notice của bệnh nhân. */
  async rescheduleByStaff(appointmentId: string, dto: { scheduledAt: string }) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: true,
        treatmentMethod: true,
      },
    });

    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    const reschedulable: AppointmentStatus[] = [
      AppointmentStatus.PENDING,
      AppointmentStatus.CONFIRMED,
    ];
    if (!reschedulable.includes(appointment.status)) {
      throw new ConflictException('appointment.reschedule_not_allowed');
    }

    const scheduledAt = new Date(dto.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('appointment.invalid_time');
    }
    // Giống các luồng đặt/đổi lịch khác: không cho dời lịch về thời điểm đã qua
    if (scheduledAt.getTime() <= Date.now()) {
      throw new BadRequestException('appointment.time_in_past');
    }

    const endAt = new Date(
      scheduledAt.getTime() +
        (appointment.treatmentMethod?.durationMinutes ?? 30) * 60 * 1000,
    );

    const previousSchedule = {
      scheduledAt: appointment.scheduledAt,
      endAt: appointment.endAt,
      status: appointment.status,
      changedAt: new Date(),
    };
    const rescheduleHistory = Array.isArray(appointment.rescheduleHistory)
      ? appointment.rescheduleHistory
      : [];

    await this.ensureClinicOpen(scheduledAt, endAt);
    await this.ensureDoctorAvailableForExistingAppointment(
      appointment.doctorId,
      appointment.id,
      scheduledAt,
      endAt,
    );
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockDoctorSchedule(tx, appointment.doctorId);
      if (appointment.patientId) {
        await lockPatientSchedule(tx, appointment.patientId);
        await this.ensurePatientHasNoOverlappingAppointment(
          appointment.patientId,
          appointment.createdBy,
          scheduledAt,
          endAt,
          appointment.id,
          tx,
        );
      }
      await this.ensureNoConflict(
        appointment.doctorId,
        scheduledAt,
        endAt,
        appointment.id,
        tx,
      );
      return tx.appointment.update({
        where: { id: appointment.id },
        data: {
          scheduledAt,
          endAt,
          rescheduleHistory: [...rescheduleHistory, previousSchedule].slice(
            -10,
          ),
        },
        include: appointmentInclude,
      });
    });
    void this.invalidateBookingCache(
      updated.createdBy,
      updated.patientId || undefined,
    );
    const result = this.withDerivedService(updated);
    void this.dispatchAppointmentRescheduledNotification(
      result,
      previousSchedule.scheduledAt,
      scheduledAt,
    );
    return result;
  }

  async sendManualReminder(appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: appointmentInclude,
    });
    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    if (appointment.scheduledAt.getTime() <= Date.now()) {
      throw new BadRequestException(
        'appointment.cannot_remind_past_appointment',
      );
    }

    const patient = appointment.patient;
    const email = patient?.email || patient?.user?.email;
    const name = patient?.fullName || patient?.user?.fullName || 'Quý khách';
    const doctorName =
      appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
    const service =
      (appointment as any).service ?? appointment.treatmentMethod?.service;
    const serviceName =
      service && typeof service === 'object' && 'name' in service
        ? service.name
        : 'Khám nha khoa';
    const scheduledAt = appointment.scheduledAt;
    const code = appointment.appointmentCode;

    if (email) {
      await this.mailQueue.add('send-appointment-reminder', {
        email,
        name,
        appointmentCode: code,
        serviceName,
        doctorName,
        scheduledAt: new Date(scheduledAt).toISOString(),
        locale: 'vi',
      });
    }

    const targetUserId = patient?.userId || appointment.createdBy;
    if (targetUserId) {
      const timeStr = new Intl.DateTimeFormat('vi-VN', {
        dateStyle: 'full',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(new Date(scheduledAt));

      await this.notificationService.createNotification({
        userId: targetUserId,
        type: 'APPOINTMENT_REMINDER',
        title: 'Nhắc lịch hẹn khám sắp tới',
        content: `Quý khách có lịch hẹn #${code} (${serviceName} với ${doctorName}) lúc ${timeStr}. Vui lòng đến trước 15 phút.`,
        appointmentId: appointment.id,
      });
    }

    return {
      success: true,
      message: `Đã gửi Gmail & Thông báo nhắc lịch đến bệnh nhân ${name}`,
    };
  }

  private async dispatchAppointmentConfirmationNotification(appointment: any) {
    try {
      const patient = appointment.patient;
      const email = patient?.email || patient?.user?.email;
      const name = patient?.fullName || patient?.user?.fullName || 'Quý khách';
      const doctorName =
        appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
      const service =
        appointment.service ?? appointment.treatmentMethod?.service;
      const serviceName =
        service && typeof service === 'object' && 'name' in service
          ? service.name
          : 'Khám nha khoa';
      const scheduledAt = appointment.scheduledAt;
      const code = appointment.appointmentCode;

      if (email) {
        await this.mailQueue.add('send-appointment-confirmation', {
          email,
          name,
          appointmentCode: code,
          serviceName,
          doctorName,
          scheduledAt: new Date(scheduledAt).toISOString(),
          locale: 'vi',
        });
      }

      const targetUserId =
        patient?.userId ||
        (appointment.bookingSource === BookingSource.RECEPTIONIST
          ? null
          : appointment.createdBy);
      if (targetUserId) {
        const timeStr = new Intl.DateTimeFormat('vi-VN', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(new Date(scheduledAt));

        await this.notificationService.createNotification({
          userId: targetUserId,
          type: 'APPOINTMENT_CONFIRMED',
          title: 'Lịch hẹn đã được xác nhận',
          content: `Lịch hẹn khám #${code} (${serviceName} - ${doctorName}) lúc ${timeStr} đã được xác nhận.`,
          appointmentId: appointment.id,
        });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch appointment confirmation notification: ${err}`,
      );
    }
  }

  private async dispatchAppointmentRescheduledNotification(
    appointment: any,
    oldScheduledAt: Date,
    newScheduledAt: Date,
  ) {
    try {
      const patient = appointment.patient;
      const email = patient?.email || patient?.user?.email;
      const name = patient?.fullName || patient?.user?.fullName || 'Quý khách';
      const doctorName =
        appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
      const service =
        appointment.service ?? appointment.treatmentMethod?.service;
      const serviceName =
        service && typeof service === 'object' && 'name' in service
          ? service.name
          : 'Khám nha khoa';
      const code = appointment.appointmentCode;

      if (email) {
        await this.mailQueue.add('send-appointment-rescheduled', {
          email,
          name,
          appointmentCode: code,
          serviceName,
          doctorName,
          oldScheduledAt: new Date(oldScheduledAt).toISOString(),
          newScheduledAt: new Date(newScheduledAt).toISOString(),
          locale: 'vi',
        });
      }

      const targetUserId = patient?.userId || appointment.createdBy;
      if (targetUserId) {
        const newTimeStr = new Intl.DateTimeFormat('vi-VN', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'Asia/Ho_Chi_Minh',
        }).format(new Date(newScheduledAt));

        await this.notificationService.createNotification({
          userId: targetUserId,
          type: 'APPOINTMENT_RESCHEDULED',
          title: 'Lịch hẹn đã được dời',
          content: `Lịch hẹn khám #${code} (${serviceName}) đã được dời sang ${newTimeStr}.`,
          appointmentId: appointment.id,
        });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch appointment rescheduled notification: ${err}`,
      );
    }
  }

  private async dispatchAppointmentCancelledNotification(
    appointment: any,
    reason?: string,
  ) {
    try {
      const patient = appointment.patient;
      const email = patient?.email || patient?.user?.email;
      const name = patient?.fullName || patient?.user?.fullName || 'Quý khách';
      const doctorName =
        appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
      const service =
        appointment.service ?? appointment.treatmentMethod?.service;
      const serviceName =
        service && typeof service === 'object' && 'name' in service
          ? service.name
          : 'Khám nha khoa';
      const scheduledAt = appointment.scheduledAt;
      const code = appointment.appointmentCode;

      if (email) {
        await this.mailQueue.add('send-appointment-cancelled', {
          email,
          name,
          appointmentCode: code,
          serviceName,
          doctorName,
          scheduledAt: new Date(scheduledAt).toISOString(),
          reason,
          locale: 'vi',
        });
      }

      const targetUserId = patient?.userId || appointment.createdBy;
      if (targetUserId) {
        await this.notificationService.createNotification({
          userId: targetUserId,
          type: 'APPOINTMENT_CANCELLED',
          title: 'Lịch hẹn đã bị hủy',
          content: `Lịch hẹn khám #${code} (${serviceName}) đã được hủy. Lý do: ${reason || 'Theo yêu cầu'}.`,
          appointmentId: appointment.id,
        });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch appointment cancelled notification: ${err}`,
      );
    }
  }

  private async dispatchAppointmentCheckInNotification(appointment: any) {
    try {
      const patient = appointment.patient;
      const email = patient?.email || patient?.user?.email;
      const name = patient?.fullName || patient?.user?.fullName || 'Quý khách';
      const doctorName =
        appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
      const doctorUserId = appointment.doctor?.userId;
      const service =
        (appointment as any).service ?? appointment.treatmentMethod?.service;
      const serviceName =
        service && typeof service === 'object' && 'name' in service
          ? service.name
          : 'Khám nha khoa';
      const code = appointment.appointmentCode;
      const queueNumber = `#${code.slice(-4)}`;

      if (email) {
        await this.mailQueue.add('send-check-in-welcome', {
          email,
          name,
          appointmentCode: code,
          queueNumber,
          doctorName,
          roomName: 'Phòng khám Smart Dental - Tầng 1',
          serviceName,
          checkedInAt: new Date().toISOString(),
        });
      }

      // In-App for Patient
      const patientUserId = patient?.userId || appointment.createdBy;
      if (patientUserId) {
        await this.notificationService.createNotification({
          userId: patientUserId,
          type: 'APPOINTMENT_CHECKED_IN',
          title: 'Tiếp nhận khám thành công',
          content: `Bạn đã check-in thành công. Số thứ tự: ${queueNumber} (${serviceName} - ${doctorName}). Vui lòng theo dõi thông báo tại sảnh chờ.`,
          appointmentId: appointment.id,
        });
      }

      // In-App for Doctor
      if (doctorUserId) {
        await this.notificationService.createNotification({
          userId: doctorUserId,
          type: 'PATIENT_WAITING',
          title: 'Bệnh nhân đã đến phòng khám',
          content: `Bệnh nhân ${name} (${serviceName}, STT ${queueNumber}) đã check-in tại quầy và đang chờ tại sảnh.`,
          appointmentId: appointment.id,
        });
      }
    } catch (err) {
      this.logger.warn(`Failed to dispatch check-in notification: ${err}`);
    }
  }

  private async dispatchAppointmentInProgressNotification(appointment: any) {
    try {
      const patient = appointment.patient;
      const doctorName =
        appointment.doctor?.user?.fullName || 'Bác sĩ chuyên khoa';
      const patientUserId = patient?.userId || appointment.createdBy;
      const code = appointment.appointmentCode;

      if (patientUserId) {
        await this.notificationService.createNotification({
          userId: patientUserId,
          type: 'APPOINTMENT_IN_PROGRESS',
          title: 'Đến lượt vào phòng khám',
          content: `Lịch hẹn #${code}: Mời bạn di chuyển vào phòng khám / ghế nha khoa gặp ${doctorName}.`,
          appointmentId: appointment.id,
        });
      }
    } catch (err) {
      this.logger.warn(`Failed to dispatch in-progress notification: ${err}`);
    }
  }

  private async transitionAppointment(
    appointmentId: string,
    allowed: AppointmentStatus[],
    data: Record<string, unknown>,
    errorCode: string,
  ) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
    });
    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }
    if (!allowed.includes(appointment.status)) {
      throw new BadRequestException(errorCode);
    }
    const claimed = await this.prisma.appointment.updateMany({
      where: { id: appointmentId, status: { in: allowed } },
      data,
    });
    if (claimed.count !== 1) {
      throw new BadRequestException(errorCode);
    }
    const updated = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: appointmentInclude,
    });
    if (!updated) {
      throw new BadRequestException('appointment.not_found');
    }
    void this.invalidateBookingCache(
      updated.createdBy,
      updated.patientId || undefined,
    );
    return this.withDerivedService(updated);
  }

  async startAppointment(appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
    });

    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }

    if (
      this.formatDateId(appointment.scheduledAt) !==
      this.formatDateId(new Date())
    ) {
      throw new BadRequestException('appointment.start_today_only');
    }

    if (appointment.status !== AppointmentStatus.CHECKED_IN) {
      throw new BadRequestException('appointment.must_be_checked_in_to_start');
    }

    let createdRecord: { id: string } | null = null;
    if (appointment.patientId) {
      createdRecord = await this.ensureMedicalRecord(appointment);
    }

    const updated = await this.prisma.appointment.update({
      where: { id: appointmentId },
      data: { status: AppointmentStatus.IN_PROGRESS },
      include: appointmentInclude,
    });
    const result = {
      ...this.withDerivedService(updated),
      medicalRecordId:
        createdRecord?.id ?? updated.medicalRecords?.[0]?.id ?? null,
    };
    void this.dispatchAppointmentInProgressNotification(result);
    return result;
  }

  async completeAppointment(appointmentId: string) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { treatmentMethod: { include: { service: true } } },
    });

    if (!appointment) {
      throw new BadRequestException('appointment.not_found');
    }

    if (appointment.status !== AppointmentStatus.IN_PROGRESS) {
      throw new BadRequestException(
        'appointment.must_be_in_progress_to_complete',
      );
    }

    if (appointment.patientId) {
      const medicalRecord = await this.ensureMedicalRecord(appointment);
      if (
        !medicalRecord?.diagnosis?.trim() ||
        !medicalRecord.treatmentNotes?.trim()
      ) {
        throw new BadRequestException(
          'appointment.medical_record_required_before_complete',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.appointment.updateMany({
        where: { id: appointmentId, status: AppointmentStatus.IN_PROGRESS },
        data: { status: AppointmentStatus.COMPLETED, completedAt: new Date() },
      });
      if (claimed.count !== 1)
        throw new BadRequestException(
          'appointment.must_be_in_progress_to_complete',
        );
      if (appointment.patientId)
        await this.ensureInvoiceAfterComplete(appointment, tx);
      return tx.appointment.findUniqueOrThrow({
        where: { id: appointmentId },
        include: appointmentInclude,
      });
    });

    void this.invalidateBookingCache(
      updated.createdBy,
      updated.patientId || undefined,
    );
    return this.withDerivedService(updated);
  }

  /** Tạo hồ sơ bệnh án trống nếu ca khám chưa có — để bác sĩ cập nhật sau khi khám. */
  private async ensureMedicalRecord(appointment: {
    id: string;
    patientId: string | null;
    doctorId: string;
    notes?: string | null;
    treatmentPlanStepId?: string | null;
  }) {
    if (!appointment.patientId) return null;

    const existing = await this.prisma.medicalRecord.findFirst({
      where: { appointmentId: appointment.id },
    });
    if (existing) return existing;

    return this.prisma.medicalRecord.create({
      data: {
        patientId: appointment.patientId,
        appointmentId: appointment.id,
        doctorId: appointment.doctorId,
        treatmentPlanStepId: appointment.treatmentPlanStepId ?? null,
        chiefComplaint: appointment.notes?.trim() || null,
      },
    });
  }

  /** Ca ngắn → SERVICE. Có cọc → FINAL. Lịch gắn bước KH → STEP. */
  private async ensureInvoiceAfterComplete(
    appointment: {
      id: string;
      patientId: string | null;
      createdBy: string;
      treatmentPlanStepId?: string | null;
      treatmentMethod?: {
        id: string;
        name: string;
        basePrice: unknown;
        service: { id: string; name: string };
      } | null;
    },
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!appointment.patientId || !appointment.treatmentMethod) return;

    if (appointment.treatmentPlanStepId) {
      await this.ensureStepInvoice(
        {
          stepId: appointment.treatmentPlanStepId,
          appointmentId: appointment.id,
          patientId: appointment.patientId,
          createdBy: appointment.createdBy,
          fallbackServiceName: appointment.treatmentMethod.name,
          fallbackAmount: Number(appointment.treatmentMethod.basePrice),
        },
        db,
      );
      return;
    }

    const invoices = await db.invoice.findMany({
      where: { appointmentId: appointment.id },
      select: {
        id: true,
        invoiceType: true,
        status: true,
        finalAmount: true,
      },
    });

    const openStatuses: InvoiceStatus[] = [
      InvoiceStatus.DRAFT,
      InvoiceStatus.ISSUED,
      InvoiceStatus.PARTIALLY_PAID,
    ];
    const hasOpen = invoices.some((inv) => openStatuses.includes(inv.status));
    if (hasOpen) return;

    const paidDeposit = invoices.find(
      (inv) =>
        inv.invoiceType === InvoiceType.DEPOSIT &&
        inv.status === InvoiceStatus.PAID,
    );
    const hasServiceOrFinal = invoices.some(
      (inv) =>
        inv.invoiceType === InvoiceType.SERVICE ||
        inv.invoiceType === InvoiceType.FINAL_PAYMENT ||
        inv.invoiceType === InvoiceType.STEP_PAYMENT,
    );
    if (hasServiceOrFinal) return;

    const basePrice = Number(appointment.treatmentMethod.basePrice);
    const depositPaid = paidDeposit ? Number(paidDeposit.finalAmount) : 0;
    const remaining = Number((basePrice - depositPaid).toFixed(2));

    if (remaining <= 0) return;

    const isBalance = depositPaid > 0;
    await db.invoice.create({
      data: {
        invoiceCode: await this.generateInvoiceCode(db),
        patientId: appointment.patientId,
        appointmentId: appointment.id,
        invoiceType: isBalance
          ? InvoiceType.FINAL_PAYMENT
          : InvoiceType.SERVICE,
        items: [
          {
            service_id: appointment.treatmentMethod.service.id,
            treatment_method_id: appointment.treatmentMethod.id,
            description: isBalance
              ? `Phan con lai sau coc - ${appointment.treatmentMethod.name}`
              : appointment.treatmentMethod.name,
            qty: 1,
            unit_price: remaining,
            amount: remaining,
            type: isBalance ? 'BALANCE' : 'SERVICE',
          },
        ],
        subtotal: remaining,
        finalAmount: remaining,
        status: InvoiceStatus.ISSUED,
        issuedAt: new Date(),
        createdBy: appointment.createdBy,
      },
    });
  }

  /** Tạo HĐ STEP_PAYMENT cho một bước kế hoạch (idempotent). */
  async ensureStepInvoice(
    input: {
      stepId: string;
      appointmentId?: string | null;
      patientId: string;
      createdBy: string;
      fallbackServiceName?: string;
      fallbackAmount?: number;
    },
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const existing = await db.invoice.findFirst({
      where: {
        treatmentPlanStepId: input.stepId,
        status: {
          notIn: [InvoiceStatus.CANCELLED, InvoiceStatus.REFUNDED],
        },
      },
      select: { id: true },
    });
    if (existing) return existing;

    const step = await db.treatmentPlanStep.findUnique({
      where: { id: input.stepId },
      select: {
        id: true,
        title: true,
        stepOrder: true,
        estimatedCost: true,
        paymentAmount: true,
        treatmentPlanId: true,
        paymentStatus: true,
      },
    });
    if (!step) return null;

    const amount = Number(
      step.paymentAmount ?? step.estimatedCost ?? input.fallbackAmount ?? 0,
    );
    if (amount <= 0) return null;

    const invoice = await db.invoice.create({
      data: {
        invoiceCode: await this.generateInvoiceCode(db),
        patientId: input.patientId,
        appointmentId: input.appointmentId ?? null,
        treatmentPlanId: step.treatmentPlanId,
        treatmentPlanStepId: step.id,
        invoiceType: InvoiceType.STEP_PAYMENT,
        items: [
          {
            description: `Đợt ${step.stepOrder}: ${step.title}`,
            qty: 1,
            unit_price: amount,
            amount,
            type: 'STEP',
          },
        ],
        subtotal: amount,
        finalAmount: amount,
        status: InvoiceStatus.ISSUED,
        issuedAt: new Date(),
        createdBy: input.createdBy,
      },
      select: { id: true },
    });

    if (step.paymentStatus === 'UNBILLED') {
      await db.treatmentPlanStep.update({
        where: { id: step.id },
        data: { paymentStatus: 'INVOICED' },
      });
    }

    return invoice;
  }

  async invalidateBookingCache(
    userId?: string,
    patientId?: string,
    options: { requireVersionBump?: boolean } = {},
  ) {
    let versionError: unknown;
    try {
      await this.redis.incr('booking:version');
    } catch (err: unknown) {
      versionError = err;
      this.logger.warn(
        `Failed to advance booking cache version: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      await Promise.all([
        this.redis.delByPrefix('booking:options:'),
        this.redis.delByPrefix('booking:window:'),
        this.redis.delByPrefix('booking:slots:'),
        this.redis.delByPrefix('booking:dates:'),
        this.redis.delByPrefix('patient:appointments:'),
        patientId
          ? this.redis.del(`patient:records:${patientId}`)
          : Promise.resolve(),
      ]);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to invalidate booking cache: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (versionError && options.requireVersionBump) {
      throw versionError instanceof Error
        ? versionError
        : new Error('booking.version_bump_failed');
    }
  }

  private async getCachedServices(doctorId?: string) {
    const cacheKey = `booking:catalog:services:${doctorId || 'all'}`;
    return this.redis.rememberJson(cacheKey, 600, async () => {
      let doctorSpecializationIds: string[] = [];
      if (doctorId) {
        const specs = await this.prisma.doctorSpecialization.findMany({
          where: {
            doctorId,
            specialization: { isActive: true },
          },
          select: { specializationId: true },
        });
        doctorSpecializationIds = specs.map((item) => item.specializationId);
      }

      return this.prisma.service.findMany({
        where: {
          isActive: true,
          ...(doctorId
            ? { specializationId: { in: doctorSpecializationIds } }
            : {}),
        },
        select: {
          id: true,
          category: true,
          name: true,
          slug: true,
          icon: true,
          shortDescription: true,
          description: true,
          specializationId: true,
          treatmentMethods: {
            where: { isActive: true },
            orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
            select: {
              id: true,
              serviceId: true,
              name: true,
              slug: true,
              description: true,
              imageUrl: true,
              basePrice: true,
              durationMinutes: true,
            },
          },
        },
        orderBy: [
          { isFeatured: 'desc' },
          { displayOrder: 'asc' },
          { name: 'asc' },
        ],
      });
    });
  }

  private async getCachedDoctors(
    serviceSpecializationId?: string | null,
    doctorId?: string,
  ) {
    const cacheKey = `booking:catalog:doctors:${serviceSpecializationId || 'all'}:${doctorId || 'all'}`;
    return this.redis.rememberJson(cacheKey, 600, async () => {
      const doctorWhere: Prisma.DoctorWhereInput = {
        isActive: true,
        user: { status: 'ACTIVE' },
        ...(doctorId ? { id: doctorId } : {}),
      };

      if (serviceSpecializationId) {
        doctorWhere.specializations = {
          some: {
            specializationId: serviceSpecializationId,
          },
        };
      }

      const rawDoctors = await this.prisma.doctor.findMany({
        where: doctorWhere,
        select: {
          id: true,
          specialization: true,
          yearsExperience: true,
          isActive: true,
          user: {
            select: {
              fullName: true,
              status: true,
            },
          },
          specializations: {
            select: {
              specialization: {
                select: { name: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      return rawDoctors.map((doc) => ({
        ...doc,
        specialization:
          doc.specializations
            .map((s) => s.specialization.name)
            .filter(Boolean)
            .join(', ') || 'Chuyên môn nha khoa',
      }));
    });
  }

  private async getCachedBookingWindowData(
    doctorIds: string[],
    cacheVersion: string,
  ) {
    if (!doctorIds.length) {
      return {
        recordsByDoctor: new Map<string, any[]>(),
        appointmentsByDoctor: new Map<string, AppointmentSlotSnapshot[]>(),
      };
    }
    const sortedIds = [...doctorIds].sort();
    const cacheKey = `booking:window:${cacheVersion}:${sortedIds.join(',')}`;

    const raw = await this.redis.rememberJson(cacheKey, 45, async () => {
      const data = await this.getBookingWindowData(sortedIds);
      return {
        recordsByDoctorEntries: Array.from(data.recordsByDoctor.entries()),
        appointmentsByDoctorEntries: Array.from(
          data.appointmentsByDoctor.entries(),
        ).map(([docId, apps]) => [
          docId,
          apps.map((a) => ({
            id: a.id,
            doctorId: a.doctorId,
            scheduledAt: a.scheduledAt.toISOString(),
            endAt: a.endAt.toISOString(),
          })),
        ]),
      };
    });

    const recordsByDoctor = new Map<string, any[]>(
      raw.recordsByDoctorEntries as any,
    );
    const appointmentsByDoctor = new Map<string, AppointmentSlotSnapshot[]>();
    for (const [docId, apps] of raw.appointmentsByDoctorEntries as any) {
      appointmentsByDoctor.set(
        docId,
        apps.map((a: any) => ({
          id: a.id,
          doctorId: a.doctorId,
          scheduledAt: new Date(a.scheduledAt),
          endAt: new Date(a.endAt),
        })),
      );
    }

    return {
      recordsByDoctor,
      appointmentsByDoctor,
    };
  }

  async getBookingOptions(query: BookingOptionQuery) {
    const cacheVersion = (await this.redis.get('booking:version')) ?? '0';
    const fullCacheKey = `booking:options:${cacheVersion}:${query.serviceId || 'default'}:${query.treatmentMethodId || 'default'}:${query.doctorId || 'all'}:${query.date || 'default'}:${query.time || 'default'}${query.appointmentId ? `:${query.appointmentId}` : ''}`;

    return this.redis.rememberJson(fullCacheKey, 45, async () => {
      const [clinicConfig, services] = await Promise.all([
        this.clinicConfigService.getClinicScheduleConfig(),
        this.getCachedServices(query.doctorId),
      ]);

      const selectedService = query.serviceId
        ? (services.find((service) => service.id === query.serviceId) ?? null)
        : services[0];
      const selectedTreatmentMethod =
        (query.treatmentMethodId
          ? selectedService?.treatmentMethods.find(
              (method) => method.id === query.treatmentMethodId,
            )
          : selectedService?.treatmentMethods[0]) ?? null;

      const doctors = await this.getCachedDoctors(
        selectedService?.specializationId,
        query.doctorId,
      );

      const doctorIds = doctors.map((doctor) => doctor.id);
      const bookingWindow = await this.getCachedBookingWindowData(
        doctorIds,
        cacheVersion,
      );

      let effectiveAppointmentsByDoctor = bookingWindow.appointmentsByDoctor;
      if (query.appointmentId) {
        effectiveAppointmentsByDoctor = new Map();
        for (const [
          docId,
          apps,
        ] of bookingWindow.appointmentsByDoctor.entries()) {
          effectiveAppointmentsByDoctor.set(
            docId,
            apps.filter((a) => a.id !== query.appointmentId),
          );
        }
      }

      const duration = selectedTreatmentMethod?.durationMinutes ?? 30;
      const datesCacheKey = `booking:dates:${cacheVersion}:${duration}:${query.doctorId || 'all'}${query.appointmentId ? `:${query.appointmentId}` : ''}`;

      const dates = await this.redis.rememberJson(datesCacheKey, 45, () =>
        this.buildBookingDates(
          doctorIds,
          clinicConfig.businessHours,
          duration,
          clinicConfig.specialDates,
          clinicConfig.lunchBreak,
          clinicConfig.slotIntervalMinutes,
          bookingWindow.recordsByDoctor,
          effectiveAppointmentsByDoctor,
        ),
      );

      const selectedDateId =
        query.date ?? dates.find((date) => date.isOpen)?.id ?? null;

      let timeSlots: string[] = [];
      let doctorsWithAvailableSlots: any[] = [];

      if (selectedDateId && selectedService && selectedTreatmentMethod) {
        const slotCacheKey = `booking:slots:${cacheVersion}:${selectedService.id}:${selectedTreatmentMethod.id}:${query.doctorId || 'all'}:${selectedDateId}${query.appointmentId ? `:${query.appointmentId}` : ''}`;

        const slotCalc = await this.redis.rememberJson(
          slotCacheKey,
          30,
          async () => {
            const computedSlots = await this.buildTimeSlots({
              dateId: selectedDateId,
              serviceDurationMinutes: duration,
              doctors,
              businessHours: clinicConfig.businessHours,
              specialDates: clinicConfig.specialDates,
              lunchBreak: clinicConfig.lunchBreak,
              slotIntervalMinutes: clinicConfig.slotIntervalMinutes,
              recordsByDoctor: bookingWindow.recordsByDoctor,
              appointmentsByDoctor: effectiveAppointmentsByDoctor,
            });

            const docSlots = doctors.map((doctor) => ({
              ...doctor,
              availableTimeSlots: computedSlots.filter((time) => {
                const slotStart = this.buildDateTime(selectedDateId, time);
                const slotEnd = new Date(
                  slotStart.getTime() + duration * 60 * 1000,
                );
                return this.isDoctorBookableFromSnapshot(
                  doctor.id,
                  slotStart,
                  slotEnd,
                  bookingWindow.recordsByDoctor,
                  effectiveAppointmentsByDoctor,
                  selectedDateId,
                );
              }),
            }));

            return {
              timeSlots: computedSlots,
              doctorsWithAvailableSlots: docSlots,
            };
          },
        );

        timeSlots = slotCalc.timeSlots;
        doctorsWithAvailableSlots = slotCalc.doctorsWithAvailableSlots;
      } else {
        doctorsWithAvailableSlots = doctors.map((doctor) => ({
          ...doctor,
          availableTimeSlots: [],
        }));
      }

      const startAt =
        query.date && query.time
          ? this.buildDateTime(query.date, query.time)
          : null;
      const endAt =
        startAt && selectedTreatmentMethod
          ? new Date(startAt.getTime() + duration * 60 * 1000)
          : null;
      const availableDoctors =
        startAt && endAt
          ? doctorsWithAvailableSlots.filter((doctor) =>
              doctor.availableTimeSlots.includes(query.time as string),
            )
          : doctorsWithAvailableSlots;

      return {
        services,
        selectedServiceId: selectedService?.id ?? null,
        selectedTreatmentMethodId: selectedTreatmentMethod?.id ?? null,
        selectedDoctorId: query.doctorId ?? null,
        dates,
        selectedDateId,
        timeSlots,
        doctors: availableDoctors,
        slotIntervalMinutes: clinicConfig.slotIntervalMinutes,
        lunchBreak: clinicConfig.lunchBreak,
      };
    });
  }

  async findUpcomingForPatient(userId: string) {
    const cacheKey = `patient:appointments:upcoming:${userId}`;
    return this.redis.rememberJson(cacheKey, 60, async () => {
      const ownerWhere = await this.buildPatientAppointmentOwnerWhere(userId);

      const appointments = await this.prisma.appointment.findMany({
        where: {
          ...ownerWhere,
          scheduledAt: { gte: new Date() },
          status: { in: activeAppointmentStatuses },
        },
        include: appointmentInclude,
        orderBy: { scheduledAt: 'asc' },
      });
      return this.withDerivedServices(appointments);
    });
  }

  async findHistoryForPatient(userId: string) {
    const cacheKey = `patient:appointments:history:${userId}`;
    return this.redis.rememberJson(cacheKey, 60, async () => {
      const ownerWhere = await this.buildPatientAppointmentOwnerWhere(userId);

      const appointments = await this.prisma.appointment.findMany({
        where: {
          AND: [
            ownerWhere,
            {
              OR: [
                {
                  status: {
                    in: [
                      AppointmentStatus.COMPLETED,
                      AppointmentStatus.CANCELLATION_REQUESTED,
                      AppointmentStatus.CANCELLED,
                      AppointmentStatus.NO_SHOW,
                      AppointmentStatus.RESCHEDULED,
                    ],
                  },
                },
                { endAt: { lt: new Date() } },
              ],
            },
          ],
        },
        include: appointmentInclude,
        orderBy: { scheduledAt: 'desc' },
      });
      return this.withDerivedServices(appointments);
    });
  }

  private async buildPatientAppointmentOwnerWhere(userId: string) {
    const managedPatients = await this.prisma.patientAccount.findMany({
      where: { userId },
      select: { patientId: true },
    });
    const patientIds = managedPatients.map((item) => item.patientId);

    return patientIds.length
      ? { OR: [{ createdBy: userId }, { patientId: { in: patientIds } }] }
      : { createdBy: userId };
  }

  private async findOrCreatePatientProfile(userId: string) {
    const existing = await this.prisma.patient.findUnique({
      where: { userId },
      select: { id: true, patientCode: true },
    });
    if (existing) {
      await this.ensurePatientAccountLink(userId, existing.id, true);
      return existing;
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { fullName: true, phone: true, email: true },
    });

    const patient = await this.prisma.patient.create({
      data: {
        userId,
        patientCode: await this.generatePatientCode(),
        fullName: user.fullName,
        phone: user.phone,
        email: user.email,
      },
      select: { id: true, patientCode: true },
    });
    await this.ensurePatientAccountLink(userId, patient.id, true);
    return patient;
  }

  private async ensureUserCanBookPatient(userId: string, patientId: string) {
    const link = await this.prisma.patientAccount.findUnique({
      where: { userId_patientId: { userId, patientId } },
      select: {
        canBook: true,
        patient: { select: { id: true, patientCode: true } },
      },
    });

    if (!link?.canBook) {
      throw new BadRequestException('patient.booking_permission_denied');
    }

    return link.patient;
  }

  private async ensurePatientAccountLink(
    userId: string,
    patientId: string,
    isPrimary = false,
  ) {
    await this.prisma.patientAccount.upsert({
      where: { userId_patientId: { userId, patientId } },
      update: {
        relationship: 'SELF',
        isPrimary,
        canBook: true,
      },
      create: {
        userId,
        patientId,
        relationship: 'SELF',
        isPrimary,
        canBook: true,
      },
    });
  }

  private async generatePatientCode() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = `PAT-${new Date().getFullYear()}-${randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;
      const existing = await this.prisma.patient.findUnique({
        where: { patientCode: code },
        select: { id: true },
      });
      if (!existing) return code;
    }

    return `PAT-${Date.now()}`;
  }

  private async createAppointment(input: {
    patientId: string | null;
    doctorId: string;
    treatmentMethodId: string;
    scheduledAt: string;
    notes?: string;
    paymentOption?: AppointmentPaymentOption;
    promotionCode?: string;
    bookingSource: BookingSource;
    createdBy: string;
    skipOnlineBookingBlock?: boolean;
    /** false: nơi gọi tự gửi thông báo phù hợp (tránh gửi trùng) */
    notify?: boolean;
  }) {
    const scheduledAt = new Date(input.scheduledAt);

    if (Number.isNaN(scheduledAt.getTime())) {
      throw new BadRequestException('appointment.invalid_time');
    }

    if (scheduledAt <= new Date()) {
      throw new BadRequestException('appointment.time_in_past');
    }
    if (input.bookingSource !== BookingSource.RECEPTIONIST) {
      this.ensureWithinOnlineBookingWindow(scheduledAt);
    }

    const [patient, doctor, treatmentMethod] = await Promise.all([
      input.patientId
        ? this.prisma.patient.findUnique({ where: { id: input.patientId } })
        : Promise.resolve(null),
      this.prisma.doctor.findUnique({
        where: { id: input.doctorId },
        include: { user: { select: { status: true } } },
      }),
      this.prisma.treatmentMethod.findUnique({
        where: { id: input.treatmentMethodId },
        include: { service: true },
      }),
    ]);

    if (input.patientId && !patient) {
      throw new BadRequestException('patient.not_found');
    }
    if (!doctor || !doctor.isActive || doctor.user?.status !== 'ACTIVE') {
      throw new BadRequestException('doctor.unavailable');
    }
    if (
      !treatmentMethod ||
      !treatmentMethod.isActive ||
      !treatmentMethod.service.isActive
    ) {
      throw new BadRequestException('service.unavailable');
    }
    await this.ensureDoctorCanProvideTreatmentMethod(
      input.doctorId,
      treatmentMethod,
    );

    const bookingPolicy = await this.getPatientBookingPolicy(
      input.patientId,
      input.createdBy,
    );
    if (!input.skipOnlineBookingBlock) {
      this.ensureOnlineBookingAllowed(bookingPolicy);
    }
    const paymentOption = AppointmentPaymentOption.PAY_AT_COUNTER;
    const serviceBasePrice = Number(treatmentMethod.basePrice);
    // Lịch hẹn chưa có cột lưu khuyến mãi, hoá đơn chỉ tạo khi khám xong. Trước đây mã
    // được kiểm tra rồi bỏ đi, nên bệnh nhân tưởng đã được giảm giá. Ghi mã hợp lệ vào
    // ghi chú để lễ tân thấy và nhập khi thu tiền.
    let notesWithPromotion = input.notes;
    if (input.promotionCode?.trim()) {
      const promoCode = input.promotionCode.trim().toUpperCase();
      await this.resolveAppointmentPromotion({
        code: promoCode,
        serviceBasePrice,
        treatmentMethodId: treatmentMethod.id,
      });
      const promoNote = `[Mã ưu đãi khi đặt lịch: ${promoCode} – nhập mã này khi thu tiền]`;
      notesWithPromotion = input.notes?.trim()
        ? `${input.notes.trim()}
${promoNote}`
        : promoNote;
    }

    const endAt = new Date(
      scheduledAt.getTime() +
        (treatmentMethod.durationMinutes ?? 30) * 60 * 1000,
    );

    await this.ensureClinicOpen(scheduledAt, endAt);

    let appointment;
    try {
      appointment = await this.prisma.$transaction(
        async (tx) => {
          await lockDoctorSchedule(tx, input.doctorId);
          if (input.patientId) {
            await lockPatientSchedule(tx, input.patientId);
          }
          await this.ensureDoctorAvailable(input.doctorId, scheduledAt, endAt);
          await this.ensurePatientHasNoOverlappingAppointment(
            input.patientId,
            input.createdBy,
            scheduledAt,
            endAt,
            undefined,
            tx,
          );
          await this.ensureNoConflict(
            input.doctorId,
            scheduledAt,
            endAt,
            undefined,
            tx,
          );
          await this.ensurePatientHasNoIncompleteTreatmentMethodAppointment(
            input.patientId,
            input.createdBy,
            input.treatmentMethodId,
            tx,
          );
          await this.ensurePendingAppointmentLimit(
            input.patientId,
            input.createdBy,
            tx,
          );
          await this.ensureSevenDayAppointmentLimit(
            input.patientId,
            input.createdBy,
            scheduledAt,
            tx,
          );

          const paymentStatus =
            AppointmentPaymentStatus.PAY_AT_COUNTER_SELECTED;

          return await tx.appointment.create({
            data: {
              appointmentCode: await this.generateAppointmentCode(),
              patientId: input.patientId,
              doctorId: input.doctorId,
              serviceId: treatmentMethod.service.id,
              treatmentMethodId: input.treatmentMethodId,
              scheduledAt,
              endAt,
              status: AppointmentStatus.PENDING,
              bookingSource: input.bookingSource,
              paymentOption,
              paymentStatus,
              depositPercent: 0,
              depositAmount: null,
              scheduleConfirmedAt: new Date(),
              notes: notesWithPromotion,
              createdBy: input.createdBy,
            },
            include: appointmentInclude,
          });
        },
        {
          // The doctor row lock serializes writers; READ COMMITTED lets a waiter
          // see the booking committed by the previous lock holder.
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 15000,
          timeout: 30000,
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException('appointment.doctor_time_conflict');
      }
      throw error;
    }

    // Lịch vừa tạo còn PENDING: báo "đã tiếp nhận, chờ xác nhận". Email/thông báo
    // "đã xác nhận" chỉ gửi khi lễ tân xác nhận (confirmAppointment).
    const notificationUserId = patient?.userId ?? input.createdBy;
    if (input.notify !== false) {
      await this.queueAppointmentConfirmationEmail(appointment, {
        pending: true,
      });
    }
    if (input.notify !== false && notificationUserId) {
      const timeStr = new Intl.DateTimeFormat('vi-VN', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      }).format(scheduledAt);
      await this.notificationService.createNotification({
        userId: notificationUserId,
        type: 'APPOINTMENT_CONFIRMED',
        title: 'Đã tiếp nhận lịch hẹn',
        content: `Yêu cầu đặt lịch ${treatmentMethod.name} lúc ${timeStr} đã được tiếp nhận và đang chờ phòng khám xác nhận.`,
        appointmentId: appointment.id,
      });
    }

    void this.invalidateBookingCache(
      input.createdBy,
      input.patientId || undefined,
    );

    return {
      ...this.withDerivedService(appointment),
      bookingPolicy: {
        ...bookingPolicy,
        requiresDeposit: false,
        depositAmount: 0,
        depositInvoiceId: null,
      },
    };
  }

  private async queueAppointmentConfirmationEmail(
    appointment: {
      scheduledAt: Date;
      patient?: {
        user?: { fullName: string; email: string | null } | null;
      } | null;
      doctor: { user: { fullName: string } };
      treatmentMethod?: { name: string } | null;
      appointmentCode?: string | null;
    },
    options: { pending?: boolean } = {},
  ) {
    const patientUser = appointment.patient?.user;
    if (!patientUser?.email) return;

    try {
      await this.mailQueue.add('send-appointment-confirmation', {
        name: patientUser.fullName,
        email: patientUser.email,
        locale: 'vi',
        serviceName: appointment.treatmentMethod?.name ?? 'Dich vu nha khoa',
        doctorName: appointment.doctor.user.fullName,
        scheduledAt: appointment.scheduledAt.toISOString(),
        paymentLabel: 'Thanh toan tai quay',
        depositAmount: 0,
        appointmentCode: appointment.appointmentCode ?? undefined,
        pending: options.pending ?? false,
      });
    } catch (error) {
      this.logger.warn(
        `Could not queue appointment confirmation email: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private buildAppointmentOwnerWhere(
    patientId: string | null,
    createdBy: string,
  ) {
    return patientId ? { patientId } : { createdBy };
  }

  private async ensurePatientHasNoOverlappingAppointment(
    patientId: string | null,
    createdBy: string,
    scheduledAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!patientId) return;

    const overlap = await db.appointment.findFirst({
      where: {
        patientId,
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        status: { in: activeAppointmentStatuses },
        scheduledAt: { lt: endAt },
        endAt: { gt: scheduledAt },
      },
      select: { id: true },
    });

    if (overlap) {
      throw new ConflictException('appointment.patient_time_conflict');
    }

    const consultations = await db.videoConsultation.findMany({
      where: {
        patientId,
        status: { in: [...activeVideoConsultationStatuses] },
        scheduledAt: {
          gt: new Date(scheduledAt.getTime() - 60 * 60 * 1000),
          lt: endAt,
        },
        NOT: {
          status: VideoConsultationStatus.PENDING_PAYMENT,
          expiresAt: { lte: new Date() },
        },
      },
      select: { scheduledAt: true, durationMinutes: true },
    });
    if (
      consultations.some((consultation) => {
        const consultationEnd = new Date(
          consultation.scheduledAt.getTime() +
            consultation.durationMinutes * 60 * 1000,
        );
        return consultationEnd > scheduledAt;
      })
    ) {
      throw new ConflictException('appointment.patient_time_conflict');
    }
  }

  private async ensureNoConflict(
    doctorId: string,
    scheduledAt: Date,
    endAt: Date,
    excludeAppointmentId?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const conflict = await db.appointment.findFirst({
      where: {
        doctorId,
        ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        status: { in: activeAppointmentStatuses },
        scheduledAt: { lt: endAt },
        endAt: { gt: scheduledAt },
      },
    });

    if (conflict) {
      throw new ConflictException('appointment.doctor_time_conflict');
    }

    const earliestOverlappingVideoStart = new Date(
      scheduledAt.getTime() - 60 * 60 * 1000,
    );

    const existingConsultations = await db.videoConsultation.findMany({
      where: {
        doctorId,
        scheduledAt: { gt: earliestOverlappingVideoStart, lt: endAt },
        status: { in: [...activeVideoConsultationStatuses] },
        NOT: {
          status: VideoConsultationStatus.PENDING_PAYMENT,
          expiresAt: { lte: new Date() },
        },
      },
      select: { scheduledAt: true, durationMinutes: true },
    });

    const vcConflict = existingConsultations.some((vc) => {
      const vcStart = vc.scheduledAt.getTime();
      const vcEnd = vcStart + vc.durationMinutes * 60 * 1000;
      return vcStart < endAt.getTime() && vcEnd > scheduledAt.getTime();
    });

    if (vcConflict) {
      throw new ConflictException('appointment.doctor_time_conflict_video');
    }
  }

  private async ensurePatientHasNoIncompleteTreatmentMethodAppointment(
    patientId: string | null,
    createdBy: string,
    treatmentMethodId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const existing = await db.appointment.findFirst({
      where: {
        ...this.buildAppointmentOwnerWhere(patientId, createdBy),
        treatmentMethodId,
        status: { in: incompleteAppointmentStatuses },
        endAt: { gt: new Date() },
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('appointment.service_incomplete');
    }
  }

  private async ensurePendingAppointmentLimit(
    patientId: string | null,
    createdBy: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const pendingCount = await db.appointment.count({
      where: {
        ...this.buildAppointmentOwnerWhere(patientId, createdBy),
        status: AppointmentStatus.PENDING,
        endAt: { gt: new Date() },
      },
    });

    if (pendingCount >= 3) {
      throw new ConflictException('appointment.pending_limit_reached');
    }
  }

  private async ensureSevenDayAppointmentLimit(
    patientId: string | null,
    createdBy: string,
    scheduledAt: Date,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const windowStart = new Date(scheduledAt);
    windowStart.setHours(0, 0, 0, 0);

    const windowEnd = new Date(windowStart);
    windowEnd.setDate(windowEnd.getDate() + 7);

    const appointmentCount = await db.appointment.count({
      where: {
        ...this.buildAppointmentOwnerWhere(patientId, createdBy),
        status: { in: activeAppointmentStatuses },
        scheduledAt: {
          gte: windowStart,
          lt: windowEnd,
        },
      },
    });

    if (appointmentCount >= 5) {
      throw new ConflictException('appointment.seven_day_limit_reached');
    }
  }

  private async getPatientBookingPolicy(
    patientId: string | null,
    createdBy: string,
  ): Promise<PatientBookingPolicy> {
    const noShowCount = await this.countPatientNoShows(patientId, createdBy);

    return {
      noShowCount,
      requiresDeposit: false,
      onlineBookingBlocked: noShowCount >= noShowOnlineBookingBlockedThreshold,
    };
  }

  private async countPatientNoShows(
    patientId: string | null,
    createdBy: string,
  ) {
    return this.prisma.appointment.count({
      where: {
        ...this.buildAppointmentOwnerWhere(patientId, createdBy),
        status: AppointmentStatus.NO_SHOW,
      },
    });
  }

  private ensureOnlineBookingAllowed(bookingPolicy: PatientBookingPolicy) {
    if (bookingPolicy.onlineBookingBlocked) {
      throw new ConflictException('appointment.online_booking_blocked');
    }
  }

  /**
   * Chi phí dự kiến của một phương pháp (giá gốc trừ ưu đãi nếu mã hợp lệ).
   * Chỉ để báo cho bệnh nhân lúc đặt lịch; báo giá chính thức sau khi bác sĩ khám.
   */
  async estimateAppointmentPrice(
    treatmentMethodId: string,
    promotionCode?: string | null,
  ) {
    const treatmentMethod = await this.prisma.treatmentMethod.findUnique({
      where: { id: treatmentMethodId },
      select: { id: true, basePrice: true },
    });
    if (!treatmentMethod) return null;
    const basePrice = Number(treatmentMethod.basePrice);
    let discountAmount = 0;
    if (promotionCode?.trim()) {
      try {
        ({ discountAmount } = await this.resolveAppointmentPromotion({
          code: promotionCode.trim().toUpperCase(),
          serviceBasePrice: basePrice,
          treatmentMethodId: treatmentMethod.id,
        }));
      } catch {
        discountAmount = 0;
      }
    }
    return {
      basePrice,
      discountAmount,
      estimatedPrice: Math.max(0, basePrice - discountAmount),
    };
  }

  private async resolveAppointmentPromotion(input: {
    code: string;
    serviceBasePrice: number;
    treatmentMethodId: string;
  }) {
    const now = new Date();
    const promo = await this.prisma.promotion.findFirst({
      where: {
        code: { equals: input.code, mode: 'insensitive' },
        isActive: true,
        startDate: { lte: now },
        endDate: { gte: now },
        OR: [
          { applicableTreatmentMethodId: null },
          { applicableTreatmentMethodId: input.treatmentMethodId },
        ],
      },
    });

    if (!promo) {
      throw new BadRequestException('promotion.not_found');
    }
    if (Number(promo.minOrderAmount) > input.serviceBasePrice) {
      throw new BadRequestException('promotion.min_order_not_met');
    }
    if (promo.maxUses != null && promo.usedCount >= promo.maxUses) {
      throw new BadRequestException('promotion.exhausted');
    }

    const value = Number(promo.discountValue);
    const discountAmount =
      promo.discountType === DiscountType.PERCENTAGE
        ? Number(((input.serviceBasePrice * value) / 100).toFixed(2))
        : Math.min(value, input.serviceBasePrice);

    return {
      promotionId: promo.id,
      discountAmount,
    };
  }

  private ensurePatientCancellationAllowed(appointment: {
    status: AppointmentStatus;
  }) {
    if (!patientCancelableStatuses.includes(appointment.status)) {
      throw new ConflictException('appointment.cancel_not_allowed');
    }
  }

  private ensurePatientRescheduleAllowed(appointment: {
    status: AppointmentStatus;
    scheduledAt: Date;
  }) {
    if (!patientReschedulableStatuses.includes(appointment.status)) {
      throw new ConflictException('appointment.reschedule_not_allowed');
    }

    if (
      !this.hasRequiredNoticeBeforeAppointment(
        appointment.scheduledAt,
        patientRescheduleNoticeHours,
      )
    ) {
      throw new ConflictException('appointment.reschedule_deadline_passed');
    }
  }

  private hasRequiredNoticeBeforeAppointment(
    scheduledAt: Date,
    minimumNoticeHours: number,
  ) {
    return (
      scheduledAt.getTime() - new Date().getTime() >=
      minimumNoticeHours * 60 * 60 * 1000
    );
  }

  private async ensureDoctorAvailable(
    doctorId: string,
    scheduledAt: Date,
    endAt: Date,
  ) {
    const available = await this.isDoctorWorking(doctorId, scheduledAt, endAt);
    if (!available) {
      throw new BadRequestException('doctor.not_available_at_selected_time');
    }
  }

  private async ensureDoctorAvailableForExistingAppointment(
    doctorId: string,
    appointmentId: string,
    scheduledAt: Date,
    endAt: Date,
  ) {
    const available = await this.isDoctorWorking(doctorId, scheduledAt, endAt);
    if (!available) {
      throw new BadRequestException('doctor.not_available_at_selected_time');
    }

    await this.ensureNoConflict(doctorId, scheduledAt, endAt, appointmentId);
  }

  private async ensureDoctorCanProvideTreatmentMethod(
    doctorId: string,
    treatmentMethod: {
      service: { specializationId: string | null };
    },
  ) {
    const specializationId = treatmentMethod.service.specializationId;
    if (!specializationId) return;

    const supportedSpecialization =
      await this.prisma.doctorSpecialization.findUnique({
        where: {
          doctorId_specializationId: {
            doctorId,
            specializationId,
          },
        },
        select: { doctorId: true },
      });

    if (!supportedSpecialization) {
      throw new BadRequestException('doctor.service_not_supported');
    }
  }

  private async ensureClinicOpen(scheduledAt: Date, endAt: Date) {
    const clinicScheduleConfig =
      await this.clinicConfigService.getClinicScheduleConfig();
    const businessHour = this.getBusinessHourForDate(
      scheduledAt,
      clinicScheduleConfig.businessHours,
      clinicScheduleConfig.specialDates,
    );
    if (!businessHour?.isOpen) {
      throw new BadRequestException('clinic.closed_at_selected_time');
    }

    const startMinutes = this.dateToMinutes(scheduledAt);
    const endMinutes = this.dateToMinutes(endAt);
    if (
      startMinutes < this.timeToMinutes(businessHour.start) ||
      endMinutes > this.timeToMinutes(businessHour.end) ||
      overlapsLunchBreak(
        startMinutes,
        endMinutes,
        clinicScheduleConfig.lunchBreak,
      )
    ) {
      throw new BadRequestException('clinic.closed_at_selected_time');
    }
  }

  private async getBookingWindowData(doctorIds: string[]) {
    const nowVn = this.getVnDate(new Date());
    const todayVnStr = [
      nowVn.getUTCFullYear(),
      String(nowVn.getUTCMonth() + 1).padStart(2, '0'),
      String(nowVn.getUTCDate()).padStart(2, '0'),
    ].join('-');
    const start = this.parseDateId(todayVnStr);
    const end = new Date(start.getTime() + 16 * 24 * 60 * 60 * 1000 - 1);
    const earliestOverlappingVideoStart = new Date(
      start.getTime() - 60 * 60 * 1000,
    );

    const [availabilityRecords, activeAppointments, activeVideoConsultations] =
      await Promise.all([
        this.prisma.doctorAvailability.findMany({
          where: {
            doctorId: { in: doctorIds },
            isActive: true,
            approvalStatus: 'APPROVED',
            OR: [
              { recordType: 'WEEKLY' },
              {
                recordType: { in: ['DATE_OVERRIDE', 'TIME_OFF'] },
                specificDate: { gte: start, lte: end },
              },
            ],
          },
          select: {
            doctorId: true,
            recordType: true,
            dayOfWeek: true,
            specificDate: true,
            startTime: true,
            endTime: true,
          },
        }),
        this.prisma.appointment.findMany({
          where: {
            doctorId: { in: doctorIds },
            status: { in: activeAppointmentStatuses },
            scheduledAt: { lt: end },
            endAt: { gt: start },
          },
          select: {
            id: true,
            doctorId: true,
            scheduledAt: true,
            endAt: true,
          },
        }),
        this.prisma.videoConsultation.findMany({
          where: {
            doctorId: { in: doctorIds },
            status: { in: [...activeVideoConsultationStatuses] },
            scheduledAt: { gt: earliestOverlappingVideoStart, lt: end },
            NOT: {
              status: VideoConsultationStatus.PENDING_PAYMENT,
              expiresAt: { lte: new Date() },
            },
          },
          select: {
            doctorId: true,
            scheduledAt: true,
            durationMinutes: true,
          },
        }),
      ]);

    const activeVcSlots = activeVideoConsultations.map((vc) => ({
      doctorId: vc.doctorId,
      scheduledAt: vc.scheduledAt,
      endAt: new Date(
        vc.scheduledAt.getTime() + vc.durationMinutes * 60 * 1000,
      ),
    }));

    const recordsByDoctor = new Map<
      string,
      Array<{
        recordType: string;
        dayOfWeek: number | null;
        specificDateStr: string | null;
        startMin: number;
        endMin: number;
      }>
    >();
    for (const rec of availabilityRecords) {
      const prepared = {
        recordType: rec.recordType,
        dayOfWeek: rec.dayOfWeek,
        specificDateStr: rec.specificDate
          ? this.formatDateId(new Date(rec.specificDate))
          : null,
        startMin: this.timeToMinutes(rec.startTime),
        endMin: this.timeToMinutes(rec.endTime),
      };
      let list = recordsByDoctor.get(rec.doctorId);
      if (!list) {
        list = [];
        recordsByDoctor.set(rec.doctorId, list);
      }
      list.push(prepared);
    }

    const appointmentsByDoctor = new Map<string, AppointmentSlotSnapshot[]>();
    for (const app of [...activeAppointments, ...activeVcSlots]) {
      let list = appointmentsByDoctor.get(app.doctorId);
      if (!list) {
        list = [];
        appointmentsByDoctor.set(app.doctorId, list);
      }
      list.push(app);
    }

    return {
      recordsByDoctor,
      appointmentsByDoctor,
    };
  }

  private isDoctorBookableFromSnapshot(
    doctorId: string,
    startAt: Date,
    endAt: Date,
    recordsByDoctor: Map<string, any[]>,
    appointmentsByDoctor: Map<string, AppointmentSlotSnapshot[]>,
    dateStr: string,
  ) {
    const docRecords = recordsByDoctor.get(doctorId) || [];
    const docApps = appointmentsByDoctor.get(doctorId) || [];
    const startMinutes = this.dateToMinutes(startAt);
    const endMinutes = this.dateToMinutes(endAt);

    const hasTimeOff = docRecords.some(
      (r) =>
        r.recordType === 'TIME_OFF' &&
        r.specificDateStr === dateStr &&
        this.timeRangesOverlap(startMinutes, endMinutes, r.startMin, r.endMin),
    );
    if (hasTimeOff) return false;

    const dayOfWeek = this.dateGetDayOfWeek(startAt);
    const dateOverrides = docRecords.filter(
      (r) => r.recordType === 'DATE_OVERRIDE' && r.specificDateStr === dateStr,
    );
    let isWorking = false;

    if (dateOverrides.length > 0) {
      isWorking = dateOverrides.some(
        (r) => startMinutes >= r.startMin && endMinutes <= r.endMin,
      );
    } else {
      const weekly = docRecords.filter(
        (r) =>
          r.recordType === 'WEEKLY' &&
          (r.dayOfWeek === dayOfWeek || (dayOfWeek === 0 && r.dayOfWeek === 7)),
      );
      if (weekly.length > 0) {
        isWorking = weekly.some(
          (r) => startMinutes >= r.startMin && endMinutes <= r.endMin,
        );
      }
    }

    if (!isWorking) return false;

    const conflict = docApps.some(
      (appointment) =>
        appointment.scheduledAt < endAt && appointment.endAt > startAt,
    );

    return !conflict;
  }

  private async isDoctorWorking(doctorId: string, startAt: Date, endAt: Date) {
    const records = await this.getAvailabilityRecords(doctorId, startAt);
    const startMinutes = this.dateToMinutes(startAt);
    const endMinutes = this.dateToMinutes(endAt);

    const hasTimeOff = records.some(
      (record) =>
        record.recordType === 'TIME_OFF' &&
        this.timeRangesOverlap(
          startMinutes,
          endMinutes,
          this.timeToMinutes(record.startTime),
          this.timeToMinutes(record.endTime),
        ),
    );
    if (hasTimeOff) return false;

    const dateOverrides = records.filter(
      (record) => record.recordType === 'DATE_OVERRIDE',
    );
    const workingRecords = dateOverrides.length
      ? dateOverrides
      : records.filter((record) => record.recordType === 'WEEKLY');

    if (!workingRecords.length) {
      return false;
    }

    return workingRecords.some(
      (record) =>
        startMinutes >= this.timeToMinutes(record.startTime) &&
        endMinutes <= this.timeToMinutes(record.endTime),
    );
  }

  private async getAvailabilityRecords(doctorId: string, date: Date) {
    const dayStart = this.parseDateId(this.formatDateId(date));
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
    const dayOfWeek = this.dateGetDayOfWeek(date);
    const weeklyDayOfWeek = dayOfWeek === 0 ? [0, 7] : [dayOfWeek];

    return this.prisma.doctorAvailability.findMany({
      where: {
        doctorId,
        isActive: true,
        approvalStatus: 'APPROVED',
        OR: [
          { recordType: 'WEEKLY', dayOfWeek: { in: weeklyDayOfWeek } },
          {
            recordType: { in: ['DATE_OVERRIDE', 'TIME_OFF'] },
            specificDate: { gte: dayStart, lte: dayEnd },
          },
        ],
      },
    });
  }

  private async buildBookingDates(
    doctorIds: string[],
    businessHours: BusinessHourDto[],
    serviceDurationMinutes: number,
    specialDates: ClinicSpecialDateDto[],
    lunchBreak: LunchBreakDto,
    slotIntervalMinutes: number,
    recordsByDoctor: Map<string, any[]>,
    appointmentsByDoctor: Map<string, AppointmentSlotSnapshot[]>,
  ) {
    const dates: Array<{
      id: string;
      weekday: string;
      day: string;
      month: string;
      isOpen: boolean;
    }> = [];
    const now = new Date();
    const step = Math.max(1, slotIntervalMinutes || 30);

    const nowVn = this.getVnDate(now);
    const todayVnStr = [
      nowVn.getUTCFullYear(),
      String(nowVn.getUTCMonth() + 1).padStart(2, '0'),
      String(nowVn.getUTCDate()).padStart(2, '0'),
    ].join('-');
    const baseToday = this.parseDateId(todayVnStr);

    for (let index = 0; index <= ONLINE_BOOKING_MAX_DAYS_AHEAD; index += 1) {
      const date = new Date(baseToday.getTime() + index * 24 * 60 * 60 * 1000);
      const dateStr = this.formatDateId(date);

      const businessHour = this.getBusinessHourForDate(
        date,
        businessHours,
        specialDates,
      );

      const isOpen =
        Boolean(businessHour?.isOpen) &&
        this.hasAnyBookableSlotSync({
          date,
          dateStr,
          doctorIds,
          businessHour: businessHour!,
          lunchBreak,
          serviceDurationMinutes,
          slotStep: step,
          recordsByDoctor,
          appointmentsByDoctor,
          now,
        });

      const vnDate = this.getVnDate(date);
      dates.push({
        id: dateStr,
        weekday: new Intl.DateTimeFormat('vi-VN', {
          timeZone: 'Asia/Ho_Chi_Minh',
          weekday: 'short',
        }).format(date),
        day: String(vnDate.getUTCDate()).padStart(2, '0'),
        month: `Thg ${vnDate.getUTCMonth() + 1}`,
        isOpen,
      });
    }

    return dates;
  }

  private async buildTimeSlots({
    dateId,
    serviceDurationMinutes,
    doctors,
    businessHours,
    specialDates,
    lunchBreak,
    slotIntervalMinutes,
    recordsByDoctor,
    appointmentsByDoctor,
  }: {
    dateId: string;
    serviceDurationMinutes: number;
    doctors: Array<{ id: string }>;
    businessHours: BusinessHourDto[];
    specialDates: ClinicSpecialDateDto[];
    lunchBreak: LunchBreakDto;
    slotIntervalMinutes: number;
    recordsByDoctor: Map<string, any[]>;
    appointmentsByDoctor: Map<string, AppointmentSlotSnapshot[]>;
  }) {
    const date = this.parseDateId(dateId);
    const dateStr = this.formatDateId(date);
    const businessHour = this.getBusinessHourForDate(
      date,
      businessHours,
      specialDates,
    );
    if (!businessHour?.isOpen) return [];

    const openMinutes = this.timeToMinutes(businessHour.start);
    const closeMinutes = this.timeToMinutes(businessHour.end);
    const latestStart = closeMinutes - serviceDurationMinutes;
    const slots: string[] = [];
    const step = Math.max(1, slotIntervalMinutes || 30);
    const now = new Date();

    for (let minutes = openMinutes; minutes <= latestStart; minutes += step) {
      const startAt = this.dateWithMinutes(date, minutes);
      if (startAt <= now) continue;

      const endAt = new Date(
        startAt.getTime() + serviceDurationMinutes * 60 * 1000,
      );
      if (
        overlapsLunchBreak(
          this.dateToMinutes(startAt),
          this.dateToMinutes(endAt),
          lunchBreak,
        )
      ) {
        continue;
      }

      const hasDoctor = doctors
        .map((doctor) =>
          this.isDoctorBookableFromSnapshot(
            doctor.id,
            startAt,
            endAt,
            recordsByDoctor,
            appointmentsByDoctor,
            dateStr,
          ),
        )
        .some(Boolean);

      if (hasDoctor) slots.push(this.minutesToTime(minutes));
    }

    return slots;
  }

  private hasAnyBookableSlotSync({
    date,
    dateStr,
    doctorIds,
    businessHour,
    lunchBreak,
    serviceDurationMinutes,
    slotStep,
    recordsByDoctor,
    appointmentsByDoctor,
    now,
  }: {
    date: Date;
    dateStr: string;
    doctorIds: string[];
    businessHour: BusinessHourDto;
    lunchBreak: LunchBreakDto;
    serviceDurationMinutes: number;
    slotStep: number;
    recordsByDoctor: Map<string, any[]>;
    appointmentsByDoctor: Map<string, AppointmentSlotSnapshot[]>;
    now: Date;
  }) {
    const openMinutes = this.timeToMinutes(businessHour.start);
    const closeMinutes = this.timeToMinutes(businessHour.end);
    const latestStart = closeMinutes - serviceDurationMinutes;

    for (
      let minutes = openMinutes;
      minutes <= latestStart;
      minutes += slotStep
    ) {
      const startAt = this.dateWithMinutes(date, minutes);
      if (startAt <= now) continue;

      const endAt = new Date(
        startAt.getTime() + serviceDurationMinutes * 60 * 1000,
      );
      if (
        overlapsLunchBreak(
          this.dateToMinutes(startAt),
          this.dateToMinutes(endAt),
          lunchBreak,
        )
      ) {
        continue;
      }

      const hasDoctor = doctorIds
        .map((doctorId) =>
          this.isDoctorBookableFromSnapshot(
            doctorId,
            startAt,
            endAt,
            recordsByDoctor,
            appointmentsByDoctor,
            dateStr,
          ),
        )
        .some(Boolean);

      if (hasDoctor) return true;
    }

    return false;
  }

  private static readonly VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;

  private getVnDate(date: Date) {
    return new Date(date.getTime() + AppointmentService.VN_TIMEZONE_OFFSET_MS);
  }

  /** Lịch đặt online chỉ trong khoảng hôm nay .. hôm nay + 14 ngày (theo ngày giờ VN) */
  private ensureWithinOnlineBookingWindow(scheduledAt: Date) {
    const todayVn = this.getVnDate(new Date());
    const lastDay = Date.UTC(
      todayVn.getUTCFullYear(),
      todayVn.getUTCMonth(),
      todayVn.getUTCDate() + ONLINE_BOOKING_MAX_DAYS_AHEAD,
    );
    const targetVn = this.getVnDate(scheduledAt);
    const targetDay = Date.UTC(
      targetVn.getUTCFullYear(),
      targetVn.getUTCMonth(),
      targetVn.getUTCDate(),
    );
    if (targetDay > lastDay) {
      throw new BadRequestException('appointment.too_far_in_advance');
    }
  }

  private dateGetDayOfWeek(date: Date) {
    const vn = this.getVnDate(date);
    return vn.getUTCDay();
  }

  private getBusinessHourForDate(
    date: Date,
    businessHours: BusinessHourDto[],
    specialDates: ClinicSpecialDateDto[] = [],
  ) {
    const specialDate = specialDates.find(
      (item) => item.date === this.formatDateId(date),
    );
    const dayOfWeek = this.dateGetDayOfWeek(date);

    if (specialDate) {
      if (specialDate.isClosed) {
        return {
          id: dayOfWeek,
          label: specialDate.label,
          isOpen: false,
          start: '00:00',
          end: '00:00',
        } satisfies BusinessHourDto;
      }

      return {
        id: dayOfWeek,
        label: specialDate.label,
        isOpen: true,
        start: specialDate.start ?? '08:00',
        end: specialDate.end ?? '17:00',
      } satisfies BusinessHourDto;
    }

    return businessHours.find((hour) => hour.id === dayOfWeek);
  }

  private parseDateId(dateId: string) {
    const value = new Date(`${dateId}T00:00:00+07:00`);
    if (Number.isNaN(value.getTime())) {
      throw new BadRequestException('appointment.invalid_date');
    }
    return value;
  }

  private minutesToTime(minutes: number) {
    return [
      String(Math.floor(minutes / 60)).padStart(2, '0'),
      String(minutes % 60).padStart(2, '0'),
    ].join(':');
  }

  private buildDateTime(date: string, time: string) {
    const value = new Date(`${date}T${time}:00+07:00`);
    if (Number.isNaN(value.getTime())) {
      throw new BadRequestException('appointment.invalid_time');
    }
    return value;
  }

  private dateWithMinutes(date: Date, minutes: number) {
    return new Date(date.getTime() + minutes * 60 * 1000);
  }

  private formatDateId(date: Date) {
    const vn = this.getVnDate(date);
    return [
      vn.getUTCFullYear(),
      String(vn.getUTCMonth() + 1).padStart(2, '0'),
      String(vn.getUTCDate()).padStart(2, '0'),
    ].join('-');
  }

  private timeToMinutes(time: string) {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
  }

  private dateToMinutes(date: Date) {
    const vn = this.getVnDate(date);
    return vn.getUTCHours() * 60 + vn.getUTCMinutes();
  }

  private timeRangesOverlap(
    startA: number,
    endA: number,
    startB: number,
    endB: number,
  ) {
    return startA < endB && endA > startB;
  }

  private async generateAppointmentCode() {
    return nextDailyCode(this.redis, 'APT', async (codePrefix) => {
      const latest = await this.prisma.appointment.findFirst({
        where: { appointmentCode: { startsWith: codePrefix } },
        orderBy: { appointmentCode: 'desc' },
        select: { appointmentCode: true },
      });
      return latest?.appointmentCode ?? null;
    });
  }

  private async generateInvoiceCode(
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    return nextDailyCode(this.redis, 'INV', async (codePrefix) => {
      const latest = await db.invoice.findFirst({
        where: { invoiceCode: { startsWith: codePrefix } },
        orderBy: { invoiceCode: 'desc' },
        select: { invoiceCode: true },
      });
      return latest?.invoiceCode ?? null;
    });
  }
}
