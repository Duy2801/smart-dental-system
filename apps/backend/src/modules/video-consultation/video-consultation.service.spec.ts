import { BadRequestException } from '@nestjs/common';
import { VideoConsultationService } from './video-consultation.service';
import { VideoConsultationStatus } from '../../../prisma/generated/enums';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';

describe('VideoConsultationService', () => {
  let service: VideoConsultationService;
  let prismaMock: any;
  let paymentServiceMock: any;
  let clinicConfigServiceMock: any;
  let eventsGatewayMock: any;
  let redisMock: any;
  let mailQueueMock: any;

  const doctorUser: AuthenticatedUser = {
    userId: 'user-doc-1',
    email: 'doctor@nhakhoa.com',
    roles: ['DOCTOR'],
    permissions: [],
  };

  const sampleConsultation = {
    id: 'consult-1',
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
    durationMinutes: 30,
    status: VideoConsultationStatus.SCHEDULED,
    meetingUrl: 'https://meet.jit.si/sds-room-1#sdsPin=123456',
    fee: 200000,
    isPaid: true,
    notes: 'Bệnh nhân cần tư vấn niềng răng',
    createdAt: new Date('2026-09-01T08:00:00Z'),
    patient: {
      id: 'patient-1',
      patientCode: 'PAT-0001',
      fullName: 'Nguyễn Văn A',
      phone: '0901234567',
      medicalHistory: 'Không dị ứng',
      user: {
        id: 'user-pat-1',
        fullName: 'Nguyễn Văn A',
        phone: '0901234567',
        email: 'patient@gmail.com',
      },
    },
    doctor: {
      id: 'doctor-1',
      specialization: 'Chỉnh nha',
      avatarUrl: null,
      user: { id: 'user-doc-1', fullName: 'BS. Trần Văn B' },
    },
  };

  beforeEach(() => {
    prismaMock = {
      videoConsultation: {
        findUnique: jest.fn().mockResolvedValue(sampleConsultation),
        findMany: jest.fn().mockResolvedValue([sampleConsultation]),
        update: jest.fn().mockImplementation(({ data }) => ({
          ...sampleConsultation,
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      doctor: {
        findUnique: jest.fn().mockResolvedValue({ id: 'doctor-1' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      doctorAvailability: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      appointment: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      patient: {
        findUnique: jest.fn().mockResolvedValue({ id: 'patient-1' }),
      },
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            patientId: 'patient-1',
            items: [{ videoConsultationId: 'consult-1' }],
          },
        ]),
        update: jest.fn().mockResolvedValue({ id: 'inv-1' }),
      },
      refundRequest: {
        create: jest.fn().mockResolvedValue({ id: 'ref-1' }),
      },
      notification: {
        create: jest.fn().mockResolvedValue({ id: 'notif-1' }),
      },
      chatbotConversation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'chat-1',
            status: 'COMPLETED',
            startedAt: new Date('2026-09-05T09:00:00Z'),
            endedAt: new Date('2026-09-05T09:15:00Z'),
            messages: [
              { role: 'user', content: 'Tôi bị đau răng hàm dưới' },
              {
                role: 'assistant',
                content: 'Bạn nên đến khám trực tiếp hoặc đặt tư vấn video',
              },
            ],
          },
        ]),
      },
      $transaction: jest.fn((cb) => cb(prismaMock)),
      $queryRaw: jest.fn().mockResolvedValue([]),
    };

    paymentServiceMock = {};
    clinicConfigServiceMock = {};
    eventsGatewayMock = {
      emitToUser: jest.fn(),
      emitToRoom: jest.fn(),
    };
    redisMock = {
      del: jest.fn(),
      get: jest.fn(),
      set: jest.fn(),
      incr: jest.fn().mockResolvedValue(1),
      expire: jest.fn(),
      rememberJson: jest.fn((_key, _ttl, loader) => loader()),
      delByPrefix: jest.fn().mockResolvedValue(undefined),
    };
    mailQueueMock = { add: jest.fn().mockResolvedValue({}) };

    service = new VideoConsultationService(
      prismaMock,
      paymentServiceMock,
      clinicConfigServiceMock,
      eventsGatewayMock,
      redisMock,
      mailQueueMock,
    );
  });

  describe('doctor schedule eligibility', () => {
    it('only queries doctors with an approved active working schedule', async () => {
      await service.findDoctorsForConsultation();

      expect(prismaMock.doctor.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            availability: {
              some: expect.objectContaining({
                isActive: true,
                approvalStatus: 'APPROVED',
                recordType: { in: ['WEEKLY', 'DATE_OVERRIDE'] },
              }),
            },
          }),
        }),
      );
    });

    it('only lists doctors that accept online consultations', async () => {
      await service.findDoctorsForConsultation();

      expect(prismaMock.doctor.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ acceptsVideoConsultation: true }),
        }),
      );
    });

    it('opens no new slot for a doctor who stopped accepting consultations', async () => {
      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-off',
        isActive: true,
        acceptsVideoConsultation: false,
        user: { status: 'ACTIVE' },
      });
      prismaMock.doctorAvailability.findMany.mockClear();

      await expect(
        service.getAvailableSlots('doctor-off', '2026-12-10', 30),
      ).resolves.toEqual([]);
      expect(prismaMock.doctorAvailability.findMany).not.toHaveBeenCalled();
    });

    it('rejects available slots for a locked (SUSPENDED) doctor', async () => {
      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-locked',
        isActive: true,
        acceptsVideoConsultation: true,
        user: { status: 'SUSPENDED' },
      });

      await expect(
        service.getAvailableSlots('doctor-locked', '2026-12-10', 30),
      ).rejects.toThrow('Không tìm thấy bác sĩ');
    });

    it('returns no consultation slots when the doctor has no approved schedule', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(tomorrow);

      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-1',
        isActive: true,
        user: { status: 'ACTIVE' },
      });
      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: false, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '08:00',
          end: '17:00',
        })),
      });

      await expect(
        service.getAvailableSlots('doctor-1', date, 30),
      ).resolves.toEqual([]);
    });

    it('only treats active in-clinic appointments as occupied consultation slots', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(tomorrow);

      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-1',
        isActive: true,
        user: { status: 'ACTIVE' },
      });
      prismaMock.doctorAvailability.findMany
        .mockResolvedValueOnce([
          {
            recordType: 'WEEKLY',
            dayOfWeek: tomorrow.getDay(),
            startTime: '08:00',
            endTime: '17:00',
          },
        ])
        .mockResolvedValueOnce([]);
      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: false, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '08:00',
          end: '17:00',
        })),
      });
      prismaMock.appointment.findMany.mockResolvedValue([]);
      prismaMock.videoConsultation.findMany.mockResolvedValue([]);

      await service.getAvailableSlots('doctor-1', date, 30);

      expect(prismaMock.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: {
              in: ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'],
            },
          }),
        }),
      );
    });
  });

  describe('cancel by DOCTOR', () => {
    it('should successfully cancel consultation and create 100% refund request if paid', async () => {
      const res = await service.cancel('consult-1', doctorUser);

      expect(res.consultation.status).toBe(VideoConsultationStatus.CANCELLED);
      expect(res.refundInfo.refundPercent).toBe(100);
      expect(prismaMock.refundRequest.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            videoConsultationId: 'consult-1',
            refundPercent: 100,
            status: 'PENDING',
          }),
        }),
      );
      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-pat-1',
          }),
        }),
      );
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException if consultation is already cancelled', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        status: VideoConsultationStatus.CANCELLED,
      });

      await expect(service.cancel('consult-1', doctorUser)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('consultation state transitions', () => {
    it('rejects starting a consultation that is still pending payment', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        status: VideoConsultationStatus.PENDING_PAYMENT,
        isPaid: false,
      });

      await expect(service.start('consult-1', doctorUser)).rejects.toThrow(
        'Chỉ có thể bắt đầu lịch đã thanh toán',
      );
    });

    it('rejects completing a consultation that is not in progress', async () => {
      await expect(service.complete('consult-1', doctorUser)).rejects.toThrow(
        'Chỉ có thể hoàn thành buổi tư vấn đang diễn ra',
      );
    });

    it('starts a paid consultation inside the allowed window with an unguessable link', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        scheduledAt: new Date(Date.now() + 5 * 60 * 1000),
        meetingUrl: null,
      });

      const result = await service.start('consult-1', doctorUser);

      expect(result.status).toBe(VideoConsultationStatus.IN_PROGRESS);
      expect(result.meetingUrl).toBe(
        'https://meet.darmstadt.social/sds-consult-consult-1',
      );
      expect(result.roomPin).toBeNull();
      expect(eventsGatewayMock.emitToUser).toHaveBeenCalledWith(
        'user-pat-1',
        'consultation_updated',
        expect.objectContaining({
          id: 'consult-1',
          status: VideoConsultationStatus.IN_PROGRESS,
          meetingUrl: 'https://meet.darmstadt.social/sds-consult-consult-1',
        }),
      );
      expect(eventsGatewayMock.emitToUser).toHaveBeenCalledWith(
        'user-doc-1',
        'consultation_updated',
        expect.objectContaining({
          id: 'consult-1',
          status: VideoConsultationStatus.IN_PROGRESS,
        }),
      );
    });

    it('emits realtime consultation_updated to patient and doctor when completing an in-progress consultation', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        status: VideoConsultationStatus.IN_PROGRESS,
      });

      const result = await service.complete('consult-1', doctorUser);

      expect(result.status).toBe(VideoConsultationStatus.COMPLETED);
      expect(eventsGatewayMock.emitToUser).toHaveBeenCalledWith(
        'user-pat-1',
        'consultation_updated',
        expect.objectContaining({
          id: 'consult-1',
          status: VideoConsultationStatus.COMPLETED,
          meetingUrl: null,
        }),
      );
      expect(eventsGatewayMock.emitToUser).toHaveBeenCalledWith(
        'user-doc-1',
        'consultation_updated',
        expect.objectContaining({
          id: 'consult-1',
          status: VideoConsultationStatus.COMPLETED,
          meetingUrl: null,
        }),
      );
    });

    it('allows a patient to join the waiting room before the doctor starts', async () => {
      const res = await service.joinPatientRoom(
        { ...doctorUser, roles: ['PATIENT'] },
        'consult-1',
      );
      expect(res.status).toBe(VideoConsultationStatus.SCHEDULED);
      expect(res.isDoctorStarted).toBe(false);
      expect(res.meetingUrl).toBe('https://meet.darmstadt.social/sds-room-1');
    });
  });

  describe('patient booking payment', () => {
    it('issues the invoice before creating its bank-transfer payment', async () => {
      const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      scheduledAt.setHours(10, 0, 0, 0);
      prismaMock.consultationPackage = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ isActive: true, price: 200000 }),
      };
      prismaMock.patient.findUnique.mockResolvedValue({
        id: 'patient-1',
        fullName: 'Bệnh nhân',
        user: { fullName: 'Bệnh nhân' },
      });
      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-1',
        isActive: true,
        userId: 'doctor-user-1',
        user: { fullName: 'Bác sĩ', status: 'ACTIVE' },
      });
      prismaMock.doctorAvailability.findMany
        .mockResolvedValueOnce([
          {
            id: 'availability-1',
            doctorId: 'doctor-1',
            recordType: 'WEEKLY',
            dayOfWeek: scheduledAt.getDay(),
            specificDate: null,
            startTime: '00:00',
            endTime: '23:59',
            reason: null,
            isActive: true,
          },
        ])
        .mockResolvedValueOnce([]);
      prismaMock.appointment = {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      };
      prismaMock.videoConsultation.findMany.mockResolvedValue([]);
      prismaMock.videoConsultation.create = jest.fn().mockResolvedValue({
        ...sampleConsultation,
        status: VideoConsultationStatus.PENDING_PAYMENT,
        isPaid: false,
        scheduledAt,
      });
      prismaMock.invoice.create = jest.fn().mockImplementation(({ data }) => ({
        id: 'invoice-1',
        ...data,
      }));
      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: false, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '00:00',
          end: '23:59',
        })),
      });
      paymentServiceMock.createPayment = jest.fn().mockImplementation(() => {
        const invoiceData = prismaMock.invoice.create.mock.calls[0][0].data;
        if (invoiceData.status === 'DRAFT') {
          throw new BadRequestException('invoice.not_payable');
        }
        return { id: 'payment-1' };
      });

      await service.createBooking(
        { ...doctorUser, userId: 'patient-user-1', roles: ['PATIENT'] },
        {
          doctorId: 'doctor-1',
          scheduledAt: scheduledAt.toISOString(),
          durationMinutes: 30,
        },
      );

      expect(prismaMock.invoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'ISSUED' }),
        }),
      );
      expect(paymentServiceMock.createPayment).toHaveBeenCalled();
      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
      expect(prismaMock.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
        prismaMock.appointment.findFirst.mock.invocationCallOrder[0],
      );
      expect(prismaMock.appointment.findFirst).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: expect.objectContaining({
            status: {
              in: ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'],
            },
          }),
        }),
      );
      expect(prismaMock.appointment.findFirst).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            status: {
              in: ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS'],
            },
          }),
        }),
      );
    });

    it('rejects a consultation overlapping the clinic lunch break', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(tomorrow);
      const scheduledAt = new Date(`${date}T12:15:00+07:00`);

      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: true, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '08:00',
          end: '17:00',
        })),
      });

      await expect(
        service.createBooking(
          { ...doctorUser, userId: 'patient-user-1', roles: ['PATIENT'] },
          {
            doctorId: 'doctor-1',
            scheduledAt: scheduledAt.toISOString(),
            durationMinutes: 30,
          },
        ),
      ).rejects.toThrow('giờ nghỉ trưa');
    });
  });

  describe('booking schedule validation', () => {
    it('rejects booking a time outside the doctor approved schedule', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(tomorrow);
      const scheduledAt = new Date(`${date}T10:00:00+07:00`);

      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-1',
        isActive: true,
        user: { fullName: 'Bác sĩ', status: 'ACTIVE' },
      });
      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: false, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '08:00',
          end: '17:00',
        })),
      });

      await expect(
        service.createBooking(
          { ...doctorUser, userId: 'patient-user-1', roles: ['PATIENT'] },
          {
            doctorId: 'doctor-1',
            scheduledAt: scheduledAt.toISOString(),
            durationMinutes: 30,
          },
        ),
      ).rejects.toThrow('Bác sĩ không có lịch làm việc vào khung giờ này');
    });

    it('rejects consultation booking with a suspended doctor', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(tomorrow);
      const scheduledAt = new Date(`${date}T10:00:00+07:00`);

      prismaMock.consultationPackage = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ isActive: true, price: 200000 }),
      };
      prismaMock.patient.findUnique.mockResolvedValue({
        id: 'patient-1',
        fullName: 'Bệnh nhân',
        user: { fullName: 'Bệnh nhân' },
      });
      prismaMock.doctor.findUnique.mockResolvedValue({
        id: 'doctor-locked',
        isActive: true,
        user: { fullName: 'nguyen', status: 'SUSPENDED' },
      });
      clinicConfigServiceMock.getClinicConfig = jest.fn().mockResolvedValue({
        specialDates: [],
        lunchBreak: { isEnabled: false, start: '12:00', end: '13:30' },
        businessHours: Array.from({ length: 7 }, (_, id) => ({
          id,
          isOpen: true,
          start: '08:00',
          end: '17:00',
        })),
      });

      await expect(
        service.createBooking(
          { ...doctorUser, userId: 'patient-user-1', roles: ['PATIENT'] },
          {
            doctorId: 'doctor-locked',
            scheduledAt: scheduledAt.toISOString(),
            durationMinutes: 30,
          },
        ),
      ).rejects.toThrow('Không tìm thấy bác sĩ');
    });
  });

  describe('notes concurrency', () => {
    it('rejects overwriting notes changed by another tab', async () => {
      prismaMock.videoConsultation.updateMany.mockResolvedValueOnce({
        count: 0,
      });

      await expect(
        service.updateNotes(
          'consult-1',
          doctorUser,
          'Ghi chú mới',
          sampleConsultation.notes,
        ),
      ).rejects.toThrow('Ghi chú đã được cập nhật ở nơi khác');
    });
  });

  describe('sendConsultationReminderToPatient', () => {
    it('should send in-app notification and enqueue email to patient', async () => {
      const res = await service.sendConsultationReminderToPatient(
        'consult-1',
        doctorUser,
      );

      expect(res.success).toBe(true);
      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-pat-1',
            type: 'APPOINTMENT_REMINDER',
          }),
        }),
      );
      expect(mailQueueMock.add).toHaveBeenCalledWith(
        'send-consultation-reminder',
        expect.objectContaining({
          email: 'patient@gmail.com',
          doctorName: 'BS. Trần Văn B',
          roomPin: '123456',
        }),
      );
    });

    it('rate limits repeated reminders', async () => {
      redisMock.incr.mockResolvedValueOnce(2);

      await expect(
        service.sendConsultationReminderToPatient('consult-1', doctorUser),
      ).rejects.toThrow('Vừa gửi lời nhắc');
      expect(prismaMock.notification.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return consultation with clean meetingUrl, roomPin, and mapped chatbotSessions', async () => {
      const res = await service.findOne('consult-1', doctorUser);

      expect(res.id).toBe('consult-1');
      expect(res.meetingUrl).toBe('https://meet.darmstadt.social/sds-room-1');
      expect(res.roomPin).toBe('123456');
      expect(res.chatbotSessions).toHaveLength(1);
      expect(res.chatbotSessions[0].messages).toHaveLength(2);
    });
  });

  describe('rescheduleBookingByPatient', () => {
    const patientUser: AuthenticatedUser = {
      userId: 'user-pat-1',
      email: 'patient@gmail.com',
      roles: ['PATIENT'],
      permissions: [],
    };
    const inTwoDays = () => new Date(Date.now() + 48 * 60 * 60 * 1000);

    it('rejects when the consultation was already rescheduled once', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        scheduledAt: inTwoDays(),
        rescheduleHistory: [{ scheduledAt: new Date().toISOString() }],
      });

      await expect(
        service.rescheduleBookingByPatient(patientUser, 'consult-1', {
          scheduledAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        }),
      ).rejects.toThrow('đã được đổi 1 lần');
    });

    it('rejects when the current consultation starts in less than 6 hours', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        scheduledAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
        rescheduleHistory: null,
      });

      await expect(
        service.rescheduleBookingByPatient(patientUser, 'consult-1', {
          scheduledAt: inTwoDays().toISOString(),
        }),
      ).rejects.toThrow('ít nhất 6 tiếng');
    });

    it('rejects unpaid consultations', async () => {
      prismaMock.videoConsultation.findUnique.mockResolvedValueOnce({
        ...sampleConsultation,
        scheduledAt: inTwoDays(),
        isPaid: false,
        status: VideoConsultationStatus.PENDING_PAYMENT,
      });

      await expect(
        service.rescheduleBookingByPatient(patientUser, 'consult-1', {
          scheduledAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
