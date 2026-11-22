import { AppointmentStatus } from '../../../prisma/generated/enums';
import { AppointmentService } from './appointment.service';

describe('AppointmentService clinic-time rules', () => {
  const prisma = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
    appointment: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    invoice: { updateMany: jest.fn() },
    service: { findMany: jest.fn() },
    doctor: { findMany: jest.fn() },
    doctorAvailability: { findMany: jest.fn() },
    videoConsultation: { findMany: jest.fn() },
    patientAccount: { findMany: jest.fn() },
  };
  const clinicConfig = {
    getClinicScheduleConfig: jest.fn(),
  };
  const redis = {
    get: jest.fn().mockResolvedValue('0'),
    incr: jest.fn().mockResolvedValue(1),
    del: jest.fn(),
    delByPrefix: jest.fn(),
    rememberJson: jest.fn(
      (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
    ),
  };
  const service = new AppointmentService(
    prisma as never,
    clinicConfig as never,
    { createNotification: jest.fn() } as never,
    redis as never,
    { add: jest.fn() } as never,
  );

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-09T03:00:00.000Z'));
    jest.clearAllMocks();
    redis.rememberJson.mockImplementation(
      (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
    );
    prisma.patientAccount.findMany.mockResolvedValue([]);
    prisma.appointment.updateMany.mockResolvedValue({ count: 1 });
    prisma.invoice.updateMany.mockResolvedValue({ count: 1 });
    redis.get.mockResolvedValue('0');
    redis.incr.mockResolvedValue(1);
    prisma.$transaction.mockImplementation(
      (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma),
    );
  });

  afterEach(() => jest.useRealTimers());

  it('records a patient cancellation request without finalizing its invoices', async () => {
    prisma.appointment.findFirst.mockResolvedValue({
      id: 'appointment-1',
      status: AppointmentStatus.CONFIRMED,
      patientId: null,
      createdBy: 'patient-user-1',
      patient: null,
      doctor: null,
      treatmentMethod: null,
      service: null,
      medicalRecords: [],
      invoices: [],
    });
    const result = await service.cancelAppointmentForPatient(
      'patient-user-1',
      'appointment-1',
    );

    expect(result).toMatchObject({
      status: 'CANCELLATION_REQUESTED',
      cancellationReason: 'Cancellation requested by patient',
    });
    expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
  });

  it('waits for booking cache invalidation before acknowledging a patient cancellation', async () => {
    prisma.appointment.findFirst.mockResolvedValue({
      id: 'appointment-1',
      status: AppointmentStatus.CONFIRMED,
      patientId: null,
      createdBy: 'patient-user-1',
      patient: null,
      doctor: null,
      treatmentMethod: null,
      service: null,
      medicalRecords: [],
      invoices: [],
    });
    let releaseCache!: () => void;
    let markCacheStarted!: () => void;
    const cacheGate = new Promise<void>((resolve) => {
      releaseCache = resolve;
    });
    const cacheStarted = new Promise<void>((resolve) => {
      markCacheStarted = resolve;
    });
    redis.delByPrefix.mockImplementation(() => {
      markCacheStarted();
      return cacheGate;
    });

    let settled = false;
    const cancellation = service
      .cancelAppointmentForPatient('patient-user-1', 'appointment-1')
      .then(() => {
        settled = true;
      });
    await cacheStarted;
    await Promise.resolve();

    expect(settled).toBe(false);
    releaseCache();
    await cancellation;
    expect(settled).toBe(true);
    expect(redis.incr).toHaveBeenCalledWith('booking:version');
  });

  it('rejects cancellation when another transition wins the atomic status claim', async () => {
    prisma.appointment.findFirst.mockResolvedValue({
      id: 'appointment-1',
      status: AppointmentStatus.CONFIRMED,
      patientId: null,
      createdBy: 'patient-user-1',
      patient: null,
      doctor: null,
      treatmentMethod: null,
      service: null,
      medicalRecords: [],
      invoices: [],
    });
    prisma.appointment.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.cancelAppointmentForPatient('patient-user-1', 'appointment-1'),
    ).rejects.toThrow('appointment.cancel_not_allowed');
  });

  it('does not acknowledge cancellation when the cache generation cannot advance', async () => {
    prisma.appointment.findFirst.mockResolvedValue({
      id: 'appointment-1',
      status: AppointmentStatus.CONFIRMED,
      patientId: null,
      createdBy: 'patient-user-1',
      patient: null,
      doctor: null,
      treatmentMethod: null,
      service: null,
      medicalRecords: [],
      invoices: [],
    });
    redis.incr.mockRejectedValue(new Error('redis unavailable'));

    await expect(
      service.cancelAppointmentForPatient('patient-user-1', 'appointment-1'),
    ).rejects.toThrow('redis unavailable');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:options:');
  });

  it('lets staff finalize a patient cancellation request and closes unpaid invoices', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'appointment-1',
      status: AppointmentStatus.CANCELLED,
      patientId: null,
      createdBy: 'patient-user-1',
      patient: null,
      doctor: null,
      treatmentMethod: null,
      service: null,
      medicalRecords: [],
      invoices: [],
    });
    const result = await service.cancelByStaff(
      'appointment-1',
      'Bệnh nhân yêu cầu hủy',
    );

    expect(result.status).toBe(AppointmentStatus.CANCELLED);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: {
        appointmentId: 'appointment-1',
        status: { in: ['DRAFT', 'ISSUED'] },
      },
      data: { status: 'CANCELLED' },
    });
  });

  it('shows cancellation requests in patient appointment history', async () => {
    let historyStatuses: string[] = [];
    prisma.appointment.findMany.mockImplementation(
      async (query: {
        where: { AND: Array<{ OR?: Array<{ status?: { in: string[] } }> }> };
      }) => {
        historyStatuses = query.where.AND[1].OR?.[0].status?.in ?? [];
        return [];
      },
    );

    await service.findHistoryForPatient('patient-user-1');

    expect(historyStatuses).toContain('CANCELLATION_REQUESTED');
  });

  it('rejects confirmation for an appointment before the current clinic date', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'past',
      status: AppointmentStatus.PENDING,
      scheduledAt: new Date('2026-09-08T02:00:00.000Z'),
    });

    await expect(service.confirmAppointment('past')).rejects.toThrow(
      'appointment.cannot_confirm_past_appointment',
    );
  });

  it('rejects check-in outside the current clinic date', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'future',
      status: AppointmentStatus.CONFIRMED,
      scheduledAt: new Date('2026-09-10T02:00:00.000Z'),
      notes: null,
    });

    await expect(
      service.checkInAppointment('future', undefined, true),
    ).rejects.toThrow('appointment.check_in_today_only');
  });

  it('rejects check-in more than 30 minutes before the appointment', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'too-early',
      status: AppointmentStatus.CONFIRMED,
      scheduledAt: new Date('2026-09-09T04:00:01.000Z'),
      notes: null,
    });

    await expect(
      service.checkInAppointment('too-early', undefined, true),
    ).rejects.toThrow('appointment.check_in_too_early');
  });

  it('requires medical-history confirmation before check-in', async () => {
    await expect(service.checkInAppointment('appointment-1')).rejects.toThrow(
      'appointment.medical_history_confirmation_required',
    );
    expect(prisma.appointment.findUnique).not.toHaveBeenCalled();
  });

  it('claims the check-in transition atomically', async () => {
    prisma.appointment.findUnique
      .mockResolvedValueOnce({
        id: 'appointment-1',
        status: AppointmentStatus.CONFIRMED,
        scheduledAt: new Date('2026-09-09T02:00:00.000Z'),
        notes: null,
      })
      .mockResolvedValueOnce({
        id: 'appointment-1',
        status: AppointmentStatus.CHECKED_IN,
        scheduledAt: new Date('2026-09-09T02:00:00.000Z'),
        createdBy: 'staff-1',
        patientId: null,
        patient: null,
        doctor: null,
        treatmentMethod: null,
        service: null,
        medicalRecords: [],
        invoices: [],
      });
    prisma.appointment.updateMany.mockResolvedValue({ count: 1 });

    await service.checkInAppointment('appointment-1', 'Đã đối chiếu', true);

    expect(prisma.appointment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'appointment-1',
          status: { in: ['PENDING', 'CONFIRMED'] },
        },
      }),
    );
  });

  it('rejects reminders after the appointment time', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'past',
      scheduledAt: new Date('2026-09-09T02:00:00.000Z'),
      patient: null,
      createdBy: 'staff-1',
    });

    await expect(service.sendManualReminder('past')).rejects.toThrow(
      'appointment.cannot_remind_past_appointment',
    );
  });

  it('does not let a stale no-show transition overwrite a cancellation request', async () => {
    prisma.appointment.findUnique
      .mockResolvedValueOnce({
        id: 'appointment-1',
        scheduledAt: new Date('2026-09-09T02:00:00.000Z'),
      })
      .mockResolvedValueOnce({
        id: 'appointment-1',
        status: AppointmentStatus.PENDING,
      });
    prisma.appointment.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.markNoShow('appointment-1')).rejects.toThrow(
      'appointment.cannot_mark_no_show',
    );
    expect(prisma.appointment.update).not.toHaveBeenCalled();
  });

  it('rejects starting treatment outside the current clinic date', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      id: 'future',
      status: AppointmentStatus.CHECKED_IN,
      scheduledAt: new Date('2026-09-10T02:00:00.000Z'),
    });

    await expect(service.startAppointment('future')).rejects.toThrow(
      'appointment.start_today_only',
    );
  });

  it('rejects a staff appointment in the past', async () => {
    await expect(
      service.createAppointmentForReceptionist('staff-1', {
        patientId: '11111111-1111-4111-8111-111111111111',
        doctorId: '22222222-2222-4222-8222-222222222222',
        treatmentMethodId: '33333333-3333-4333-8333-333333333333',
        scheduledAt: '2026-09-08T03:00:00.000Z',
      }),
    ).rejects.toThrow('appointment.time_in_past');
  });

  describe('online booking window (today + 14 days, VN time)', () => {
    const baseInput = {
      patientId: '11111111-1111-4111-8111-111111111111',
      doctorId: '22222222-2222-4222-8222-222222222222',
      treatmentMethodId: '33333333-3333-4333-8333-333333333333',
      createdBy: 'patient-user-1',
    };
    const createAppointment = (input: Record<string, unknown>) =>
      (
        service as never as {
          createAppointment: (
            input: Record<string, unknown>,
          ) => Promise<unknown>;
        }
      ).createAppointment(input);
    const ensureWindow = (date: Date) =>
      (
        service as never as {
          ensureWithinOnlineBookingWindow: (date: Date) => void;
        }
      ).ensureWithinOnlineBookingWindow(date);

    it('accepts the last day of the window, even late in the evening', () => {
      // Hôm nay (giả lập) 09/09 10:00 VN -> hạn cuối 23/09 theo giờ VN
      expect(() =>
        ensureWindow(new Date('2026-09-23T23:30:00+07:00')),
      ).not.toThrow();
    });

    it('rejects a patient booking beyond 14 days', async () => {
      await expect(
        createAppointment({
          ...baseInput,
          scheduledAt: '2026-09-24T08:00:00+07:00',
          bookingSource: 'PATIENT_APP',
        }),
      ).rejects.toThrow('appointment.too_far_in_advance');
      await expect(
        createAppointment({
          ...baseInput,
          scheduledAt: '2026-12-15T08:00:00+07:00',
          bookingSource: 'PATIENT_APP',
        }),
      ).rejects.toThrow('appointment.too_far_in_advance');
    });

    it('lets the receptionist schedule further ahead (follow-up visits)', async () => {
      await expect(
        createAppointment({
          ...baseInput,
          scheduledAt: '2026-12-15T08:00:00+07:00',
          bookingSource: 'RECEPTIONIST',
        }),
      ).rejects.not.toThrow('appointment.too_far_in_advance');
    });
  });

  it('rejects a concurrent second reschedule detected after taking the lock', async () => {
    const internals = service as never as Record<string, jest.Mock>;
    const stubs = [
      'buildPatientAppointmentOwnerWhere',
      'ensureUserCanBookPatient',
      'getPatientBookingPolicy',
      'ensureOnlineBookingAllowed',
      'ensureClinicOpen',
      'ensureDoctorAvailableForExistingAppointment',
      'ensurePatientHasNoOverlappingAppointment',
      'ensureNoConflict',
    ].map((name) =>
      jest
        .spyOn(internals as never as Record<string, () => unknown>, name)
        .mockImplementation(() =>
          name === 'buildPatientAppointmentOwnerWhere'
            ? Promise.resolve({})
            : Promise.resolve(undefined),
        ),
    );
    const appointment = {
      id: 'apt-1',
      patientId: 'patient-1',
      doctorId: 'doctor-1',
      createdBy: 'user-1',
      status: AppointmentStatus.CONFIRMED,
      scheduledAt: new Date('2026-09-15T03:00:00.000Z'),
      endAt: new Date('2026-09-15T03:30:00.000Z'),
      rescheduleHistory: [],
      treatmentMethod: { durationMinutes: 30 },
    };
    prisma.appointment.findFirst.mockResolvedValue(appointment);
    // Request kia đã đổi lịch xong trong lúc request này chờ khoá
    prisma.appointment.findUnique.mockResolvedValue({
      status: AppointmentStatus.CONFIRMED,
      rescheduleHistory: [{ scheduledAt: appointment.scheduledAt }],
    });

    await expect(
      service.rescheduleAppointmentForPatient('user-1', 'apt-1', {
        scheduledAt: '2026-09-16T03:00:00.000Z',
      }),
    ).rejects.toThrow('appointment.reschedule_limit_reached');
    expect(prisma.appointment.update).not.toHaveBeenCalled();
    stubs.forEach((stub) => stub.mockRestore());
  });

  it('receptionist booking sends exactly one "confirmed" email, never to the staff member', async () => {
    const created = {
      id: 'apt-1',
      appointmentCode: 'APT-20260910-0001',
      scheduledAt: new Date('2026-09-10T03:00:00.000Z'),
      bookingSource: 'RECEPTIONIST',
      createdBy: 'staff-1',
      patient: { userId: null, fullName: 'Bé Bi', email: 'parent@example.com' },
      doctor: { user: { fullName: 'BS. Nam' } },
      treatmentMethod: { name: 'Nhổ răng sữa', service: { name: 'Nhổ răng' } },
    };
    const createSpy = jest
      .spyOn(
        service as never as { createAppointment: () => unknown },
        'createAppointment',
      )
      .mockResolvedValue(created as never);
    prisma.appointment.update.mockResolvedValue({
      ...created,
      status: 'CONFIRMED',
    });
    const mailQueue = (service as never as { mailQueue: { add: jest.Mock } })
      .mailQueue;
    const notifications = (
      service as never as {
        notificationService: { createNotification: jest.Mock };
      }
    ).notificationService;

    await service.createAppointmentForReceptionist('staff-1', {
      patientId: '11111111-1111-4111-8111-111111111111',
      doctorId: '22222222-2222-4222-8222-222222222222',
      treatmentMethodId: '33333333-3333-4333-8333-333333333333',
      scheduledAt: '2026-09-10T03:00:00.000Z',
    });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    // createAppointment không tự gửi "đã tiếp nhận" (tránh gửi 2 lần)
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ notify: false }),
    );
    expect(mailQueue.add).toHaveBeenCalledTimes(1);
    expect(mailQueue.add).toHaveBeenCalledWith(
      'send-appointment-confirmation',
      expect.objectContaining({ email: 'parent@example.com' }),
    );
    // Bệnh nhân không có tài khoản: không gửi thông báo cho lễ tân đã tạo hộ
    expect(notifications.createNotification).not.toHaveBeenCalled();
    createSpy.mockRestore();
  });

  it('only permits walk-in appointments on the current clinic date', async () => {
    await expect(
      service.createAppointmentForReceptionist('staff-1', {
        patientId: '11111111-1111-4111-8111-111111111111',
        doctorId: '22222222-2222-4222-8222-222222222222',
        treatmentMethodId: '33333333-3333-4333-8333-333333333333',
        scheduledAt: '2026-09-10T03:00:00.000Z',
        walkIn: true,
      }),
    ).rejects.toThrow('appointment.walk_in_today_only');
  });

  it('does not offer slots for a doctor without an approved work schedule', async () => {
    clinicConfig.getClinicScheduleConfig.mockResolvedValue({
      businessHours: [
        { dayOfWeek: 4, isOpen: true, start: '08:00', end: '17:00' },
      ],
      specialDates: [],
      slotIntervalMinutes: 30,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 'service-1',
        specializationId: null,
        treatmentMethods: [{ id: 'method-1', durationMinutes: 30 }],
      },
    ]);
    prisma.doctor.findMany.mockResolvedValue([
      {
        id: 'doctor-1',
        user: { fullName: 'Bác sĩ A', status: 'ACTIVE' },
        specializations: [],
      },
    ]);
    prisma.doctorAvailability.findMany.mockResolvedValue([]);
    prisma.appointment.findMany.mockResolvedValue([]);
    prisma.videoConsultation.findMany.mockResolvedValue([]);

    const result = (await service.getBookingOptions({
      serviceId: 'service-1',
      date: '2026-09-10',
    })) as {
      timeSlots: string[];
      doctors: Array<{ availableTimeSlots: string[] }>;
    };

    expect(result.timeSlots).toEqual([]);
    expect(result.doctors[0].availableTimeSlots).toEqual([]);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    const videoQuery = prisma.videoConsultation.findMany.mock.calls[0][0] as {
      where: {
        status: { in: string[] };
        scheduledAt: { gt: Date; lt: Date };
      };
    };
    expect(videoQuery.where.status.in).toEqual([
      'PENDING_PAYMENT',
      'SCHEDULED',
      'IN_PROGRESS',
    ]);
    expect(videoQuery.where.scheduledAt.gt.toISOString()).toBe(
      '2026-09-08T16:00:00.000Z',
    );
  });

  it('does not silently replace an unavailable requested service', async () => {
    clinicConfig.getClinicScheduleConfig.mockResolvedValue({
      businessHours: [],
      specialDates: [],
      slotIntervalMinutes: 30,
    });
    prisma.service.findMany.mockResolvedValue([
      {
        id: 'service-1',
        specializationId: null,
        treatmentMethods: [{ id: 'method-1', durationMinutes: 30 }],
      },
    ]);
    prisma.doctor.findMany.mockResolvedValue([]);

    const result = await service.getBookingOptions({
      serviceId: 'service-not-supported',
      date: '2026-09-10',
    });

    expect(result.selectedServiceId).toBeNull();
    expect(result.selectedTreatmentMethodId).toBeNull();
    expect(result.timeSlots).toEqual([]);
  });

  it('loads treatment pricing and invoice payment details for patient history', async () => {
    prisma.appointment.findMany.mockResolvedValue([]);

    await service.findHistoryForPatient('patient-user-1');

    expect(prisma.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          treatmentMethod: {
            include: { service: true },
          },
          invoices: {
            select: expect.objectContaining({
              invoiceCode: true,
              subtotal: true,
              discountAmount: true,
              items: true,
              payments: expect.objectContaining({
                select: expect.objectContaining({
                  amount: true,
                  status: true,
                  paymentMethod: true,
                  paidAt: true,
                }),
              }),
            }),
          },
        }),
      }),
    );
  });
});

describe('AppointmentService doctor availability rules', () => {
  type AppointmentServiceInternals = {
    isDoctorWorking(
      doctorId: string,
      startAt: Date,
      endAt: Date,
    ): Promise<boolean>;
    isDoctorBookableFromSnapshot(
      doctorId: string,
      startAt: Date,
      endAt: Date,
      recordsByDoctor: Map<string, unknown[]>,
      appointmentsByDoctor: Map<string, unknown[]>,
      dateStr: string,
    ): boolean;
  };

  const prisma = {
    doctorAvailability: { findMany: jest.fn() },
  };
  const clinicConfig = {
    getClinicScheduleConfig: jest.fn(),
  };
  const service = new AppointmentService(
    prisma as never,
    clinicConfig as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const serviceInternals = service as unknown as AppointmentServiceInternals;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.doctorAvailability.findMany.mockResolvedValue([]);
    clinicConfig.getClinicScheduleConfig.mockResolvedValue({
      businessHours: [
        {
          id: 6,
          isOpen: true,
          start: '08:00',
          end: '12:00',
        },
      ],
      specialDates: [],
    });
  });

  it('does not treat clinic business hours as a doctor schedule', async () => {
    const startAt = new Date('2026-09-19T01:00:00.000Z');
    const endAt = new Date('2026-09-19T02:00:00.000Z');

    await expect(
      serviceInternals.isDoctorWorking(
        'doctor-without-schedule',
        startAt,
        endAt,
      ),
    ).resolves.toBe(false);
  });

  it('does not expose a doctor without approved availability in slot snapshots', () => {
    const startAt = new Date('2026-09-19T01:00:00.000Z');
    const endAt = new Date('2026-09-19T02:00:00.000Z');

    expect(
      serviceInternals.isDoctorBookableFromSnapshot(
        'doctor-without-schedule',
        startAt,
        endAt,
        new Map(),
        new Map(),
        '2026-09-19',
      ),
    ).toBe(false);
  });
});
