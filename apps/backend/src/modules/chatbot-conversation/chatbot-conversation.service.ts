import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { AiClientService } from '../ai/ai-client.service';
import { AppointmentService } from '../appointment/appointment.service';
import { OCCUPYING_APPOINTMENT_STATUSES } from '../appointment/appointment-status-policy';
import { ClinicConfigService } from '../clinic-config/clinic-config.service';
import { PatientService } from '../patient/patient.service';
import { PrismaService } from '../prisma/prisma.service';
import { vnDateId } from '../../common/vn-time';
import { PatientChatDto } from './dto/chat.dto';

@Injectable()
export class ChatbotConversationService {
  private readonly logger = new Logger(ChatbotConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiClientService: AiClientService,
    private readonly appointmentService: AppointmentService,
    private readonly patientService: PatientService,
    private readonly clinicConfigService: ClinicConfigService,
  ) {}

  async handlePatientChat(user: any | null, dto: PatientChatDto) {
    const payload = await this.buildAgentPayload(user, dto, true);

    try {
      return await this.aiClientService.post<any>(
        '/api/v1/chatbot/agent-chat',
        payload,
      );
    } catch (err: any) {
      this.logger.error(`AI Chat error: ${err.message}`);
      return this.maintenanceReply();
    }
  }

  async handlePatientAgentChat(user: any | null, dto: PatientChatDto) {
    const payload = await this.buildAgentPayload(user, dto, false);

    try {
      return await this.aiClientService.post<any>(
        '/api/v1/chatbot/agent-chat',
        payload,
      );
    } catch (err: any) {
      this.logger.error(`AI Agent Chat error: ${err.message}`);
      return this.maintenanceReply();
    }
  }

  private async buildAgentPayload(
    user: any | null,
    dto: PatientChatDto,
    allowLegacyPatientFallback: boolean,
  ) {
    let patientId = dto.patientId;
    let patientName = dto.patientName;
    let patientPhone = dto.patientPhone;

    // patientId do client gửi: chỉ chấp nhận khi hồ sơ đó thuộc tài khoản đang đăng nhập
    if (patientId) {
      const owned = user?.userId
        ? await this.prisma.patient.findFirst({
            where: {
              id: patientId,
              OR: [
                { userId: user.userId },
                { patientAccounts: { some: { userId: user.userId } } },
              ],
            },
            select: { id: true },
          })
        : null;
      if (!owned) patientId = undefined;
    }

    if (allowLegacyPatientFallback && user?.userId && !patientId) {
      const patient = await this.prisma.patient.findFirst({
        where: { OR: [{ userId: user.userId }, { id: user.userId }] },
      });
      if (patient) {
        patientId = patient.id;
        patientName = patientName || patient.fullName || undefined;
        patientPhone = patientPhone || patient.phone || undefined;
      }
    }

    return {
      created_by_user_id: user?.userId || null,
      patient_id: patientId || null,
      patient_name: patientName || null,
      patient_phone: patientPhone || null,
      message: dto.message,
      metadata: dto.metadata || {},
      history: (dto.history || []).map((h) => ({
        role: h.role,
        content: h.content,
        metadata: h.metadata || {},
      })),
    };
  }

  private maintenanceReply() {
    return {
      reply:
        'Xin loi quy khach, he thong AI dat lich dang bao tri. Quy khach vui long thu lai sau nhe!',
      should_book: true,
      suggestions: [
        {
          type: 'quick_reply',
          label: 'Dat lich kham',
          value: 'Toi muon dat lich kham',
          metadata: {},
        },
      ],
    };
  }

  async getInternalClinicInfo() {
    const today = vnDateId(); // ngày theo giờ VN, không phải ngày UTC
    const config = await this.clinicConfigService.getClinicConfig();
    let packages: {
      minutes: number;
      label: string;
      price: unknown;
      description: string;
    }[] = [];
    try {
      packages = await this.prisma.consultationPackage.findMany({
        where: { isActive: true },
        orderBy: { displayOrder: 'asc' },
      });
    } catch (err) {
      this.logger.error(
        `getInternalClinicInfo packages error: ${(err as Error).message}`,
      );
    }

    return {
      name: config.name,
      phone: config.phone,
      email: config.email,
      address: config.address,
      businessHours: config.businessHours,
      lunchBreak: config.lunchBreak,
      upcomingSpecialDates: (config.specialDates || []).filter(
        (item) => Boolean(item?.date) && item.date.slice(0, 10) >= today,
      ),
      consultationPackages: packages.map((pkg) => ({
        minutes: pkg.minutes,
        label: pkg.label,
        price: Number(pkg.price),
        description: pkg.description,
      })),
    };
  }

  async getInternalServices() {
    try {
      const now = new Date();
      const activePromotions = await this.prisma.promotion.findMany({
        where: {
          isActive: true,
          startDate: { lte: now },
          endDate: { gte: now },
        },
      });

      const services = await this.prisma.service.findMany({
        where: { isActive: true },
        include: {
          treatmentMethods: {
            where: { isActive: true },
            orderBy: { displayOrder: 'asc' },
            include: {
              faqs: { orderBy: { sortOrder: 'asc' }, take: 5 },
              procedureSteps: { orderBy: { stepOrder: 'asc' }, take: 8 },
            },
          },
        },
        orderBy: { displayOrder: 'asc' },
      });

      if (services && services.length > 0) {
        return services.map((s) => {
          const servicePromo = activePromotions.find(
            (p) => p.applicableServiceSlug === s.slug,
          );

          const treatmentMethods = (s.treatmentMethods || []).map((tm) => {
            const tmPromo =
              activePromotions.find(
                (p) => p.applicableTreatmentMethodId === tm.id,
              ) || servicePromo;

            const basePrice = Number(tm.basePrice);
            let finalPrice = basePrice;
            let discountInfo: string | null = null;

            if (tmPromo) {
              if (tmPromo.discountType === 'PERCENTAGE') {
                const discount =
                  (basePrice * Number(tmPromo.discountValue)) / 100;
                finalPrice = Math.max(0, basePrice - discount);
                discountInfo = `Giảm ${Number(tmPromo.discountValue)}% (Mã: ${tmPromo.code})`;
              } else if (tmPromo.discountType === 'FIXED_AMOUNT') {
                const discount = Number(tmPromo.discountValue);
                finalPrice = Math.max(0, basePrice - discount);
                discountInfo = `Giảm ${discount.toLocaleString('vi-VN')}đ (Mã: ${tmPromo.code})`;
              }
            }

            return {
              id: tm.id,
              name: tm.name,
              description: tm.description,
              durationMinutes: tm.durationMinutes,
              faqs: tm.faqs.map((faq) => ({
                question: faq.question,
                answer: faq.answer,
              })),
              procedureSteps: tm.procedureSteps.map((step) => ({
                title: step.title,
                durationMinutes: step.durationMinutes,
              })),
              basePrice,
              finalPrice,
              promotionCode: tmPromo?.code || null,
              discountInfo,
            };
          });

          const lowestPrice =
            treatmentMethods.length > 0
              ? Math.min(...treatmentMethods.map((m) => m.finalPrice))
              : Number(s.basePrice || 200000);

          return {
            id: s.id,
            name: s.name,
            slug: s.slug,
            description: s.description || s.shortDescription || '',
            price: lowestPrice,
            promotionCode: servicePromo?.code || null,
            discountInfo: servicePromo
              ? servicePromo.discountType === 'PERCENTAGE'
                ? `Giảm ${Number(servicePromo.discountValue)}% (Mã: ${servicePromo.code})`
                : `Giảm ${Number(servicePromo.discountValue).toLocaleString('vi-VN')}đ (Mã: ${servicePromo.code})`
              : null,
            treatmentMethods,
          };
        });
      }
    } catch (err: any) {
      this.logger.error(`getInternalServices error: ${err.message}`);
    }

    const options = await this.appointmentService.getBookingOptions({});
    const services = (options.services || []) as any[];

    return services.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      price: s.treatmentMethods?.[0]?.basePrice
        ? Number(s.treatmentMethods[0].basePrice)
        : 200000,
      treatmentMethods: s.treatmentMethods || [],
    }));
  }

  async getInternalPatients(userId: string) {
    if (!userId) return [];
    try {
      return await this.patientService.getManagedPatientProfiles(userId);
    } catch (err: any) {
      this.logger.error(`getInternalPatients error: ${err.message}`);
      return [];
    }
  }

  async createInternalPatient(
    userId: string,
    dto: {
      fullName: string;
      dateOfBirth?: string;
      gender?: string;
      phone?: string;
      relationship?: string;
    },
  ) {
    if (!userId) throw new BadRequestException('auth.login_required');
    return this.patientService.createManagedPatientProfile(userId, {
      fullName: dto.fullName,
      dateOfBirth: dto.dateOfBirth,
      gender: dto.gender as any,
      phone: dto.phone,
      relationship: (dto.relationship as any) || 'CHILD',
    });
  }

  async getInternalDoctors() {
    try {
      const doctors = await this.prisma.doctor.findMany({
        where: { isActive: true, user: { status: 'ACTIVE' } },
        include: {
          user: { select: { fullName: true } },
          specializations: {
            include: { specialization: { select: { name: true } } },
          },
        },
      });

      if (doctors && doctors.length > 0) {
        return doctors.map((d) => {
          const specs =
            d.specializations
              ?.map((ds) => ds.specialization?.name)
              .filter(Boolean) || [];
          const specText =
            specs.length > 0
              ? specs.join(', ')
              : d.specialization || 'Nha khoa tổng quát';
          return {
            id: d.id,
            fullName: d.user?.fullName || 'Bác sĩ',
            title: d.position || '',
            specialization: specText,
            yearsExperience: d.yearsExperience || 0,
            bio: d.bio || '',
          };
        });
      }
    } catch (err: any) {
      this.logger.error(
        `getInternalDoctors prisma query error: ${err.message}`,
      );
    }

    // Fallback to appointmentService booking options if direct prisma query fails or returns empty
    const options = await this.appointmentService.getBookingOptions({});
    const doctors = (options.doctors || []) as any[];

    return doctors.map((d) => ({
      id: d.id,
      fullName: d.user?.fullName || d.fullName || 'Bác sĩ',
      title: d.title || d.position || '',
      specialization: d.specialization || 'Nha khoa tổng quát',
      yearsExperience: d.yearsExperience || 0,
    }));
  }

  async getInternalSlots(query: {
    date: string;
    doctorId?: string;
    serviceId?: string;
    treatmentMethodId?: string;
    time?: string;
  }) {
    const options = await this.appointmentService.getBookingOptions({
      date: query.date,
      doctorId: query.doctorId,
      serviceId: query.serviceId,
      treatmentMethodId: query.treatmentMethodId,
      time: query.time,
    });
    return {
      date: query.date,
      dates: options.dates || [],
      selectedDateId: options.selectedDateId,
      doctors: (options.doctors || []).map((d: any) => ({
        id: d.id,
        name: d.user?.fullName || d.fullName || 'Bác sĩ',
        title: d.title,
        specialization: d.specialization,
      })),
      timeSlots: options.timeSlots || [],
    };
  }

  /**
   * Các khoảng giờ người khám đã bận trong 1 ngày (lịch khám + lịch tư vấn video),
   * để trợ lý AI không gợi ý khung giờ trùng lịch của chính người khám.
   */
  async getInternalPatientBusyRanges(patientId: string, date: string) {
    if (!patientId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return [];

    const dayStart = new Date(`${date}T00:00:00.000+07:00`);
    const dayEnd = new Date(`${date}T23:59:59.999+07:00`);
    // Buổi tư vấn dài nhất 60 phút: lấy từ 1 tiếng trước để bắt buổi bắt đầu hôm trước kéo qua
    const videoLookback = new Date(dayStart.getTime() - 60 * 60 * 1000);
    const now = new Date();

    const [appointments, consultations] = await Promise.all([
      this.prisma.appointment.findMany({
        where: {
          patientId,
          status: { in: OCCUPYING_APPOINTMENT_STATUSES },
          scheduledAt: { lt: dayEnd },
          endAt: { gt: dayStart },
        },
        select: { scheduledAt: true, endAt: true },
      }),
      this.prisma.videoConsultation.findMany({
        where: {
          patientId,
          status: { in: ['PENDING_PAYMENT', 'SCHEDULED', 'IN_PROGRESS'] },
          scheduledAt: { gt: videoLookback, lt: dayEnd },
          NOT: { status: 'PENDING_PAYMENT', expiresAt: { lte: now } },
        },
        select: { scheduledAt: true, durationMinutes: true },
      }),
    ]);

    return [
      ...appointments.map((item) => ({
        type: 'APPOINTMENT',
        start: item.scheduledAt.toISOString(),
        end: item.endAt.toISOString(),
      })),
      ...consultations.map((item) => ({
        type: 'VIDEO_CONSULTATION',
        start: item.scheduledAt.toISOString(),
        end: new Date(
          item.scheduledAt.getTime() + item.durationMinutes * 60 * 1000,
        ).toISOString(),
      })),
    ];
  }

  async getInternalAppointments(userId: string) {
    if (!userId) return [];

    try {
      // Hồ sơ của chính chủ + hồ sơ người thân liên kết qua tài khoản
      const [patients, links] = await Promise.all([
        this.prisma.patient.findMany({
          where: { OR: [{ userId }, { id: userId }] },
          select: { id: true },
        }),
        this.prisma.patientAccount.findMany({
          where: { userId },
          select: { patientId: true },
        }),
      ]);
      const patientIds = [
        ...new Set([
          ...patients.map((p) => p.id),
          ...links.map((link) => link.patientId),
        ]),
      ];

      const appointments = await this.prisma.appointment.findMany({
        where: {
          OR: [{ createdBy: userId }, { patientId: { in: patientIds } }],
          status: { notIn: ['CANCELLED'] },
        },
        include: {
          patient: { select: { id: true, fullName: true, phone: true } },
          doctor: {
            select: { id: true, user: { select: { fullName: true } } },
          },
          treatmentMethod: {
            select: {
              id: true,
              name: true,
              service: { select: { name: true } },
            },
          },
        },
        // Lấy lịch gần nhất trước để không bị lịch cũ chiếm hết chỗ
        orderBy: { scheduledAt: 'desc' },
        take: 20,
      });

      return appointments.reverse().map((apt) => ({
        id: apt.id,
        patientId: apt.patient?.id ?? null,
        appointmentCode:
          apt.appointmentCode || apt.id.substring(0, 8).toUpperCase(),
        patientName: apt.patient?.fullName || 'Bệnh nhân',
        doctorName: apt.doctor?.user?.fullName || 'Bác sĩ',
        serviceName:
          apt.treatmentMethod?.service?.name ||
          apt.treatmentMethod?.name ||
          'Khám nha khoa',
        treatmentMethodName: apt.treatmentMethod?.name || '',
        scheduledAt: apt.scheduledAt ? apt.scheduledAt.toISOString() : '',
        status: apt.status,
      }));
    } catch (err: any) {
      this.logger.error(`getInternalAppointments error: ${err.message}`);
      return [];
    }
  }

  async bookInternalAppointment(dto: {
    createdByUserId?: string;
    patientId?: string;
    doctorId?: string;
    treatmentMethodId?: string;
    scheduledAt: string;
    notes?: string;
    patientName?: string;
    patientPhone?: string;
    promotionCode?: string;
  }) {
    if (!dto.createdByUserId) {
      throw new BadRequestException('auth.login_required');
    }
    if (!dto.patientId) {
      throw new BadRequestException('patient.required');
    }
    if (!dto.doctorId) {
      throw new BadRequestException('doctor.required');
    }
    if (!dto.treatmentMethodId) {
      throw new BadRequestException('treatment_method.required');
    }

    // Auto-detect active promotion for this treatment method / service if not explicitly provided
    let promotionCode = dto.promotionCode;
    if (!promotionCode && dto.treatmentMethodId) {
      try {
        const tm = await this.prisma.treatmentMethod.findUnique({
          where: { id: dto.treatmentMethodId },
          include: { service: true },
        });
        const now = new Date();
        const promo = await this.prisma.promotion.findFirst({
          where: {
            isActive: true,
            startDate: { lte: now },
            endDate: { gte: now },
            OR: [
              { applicableTreatmentMethodId: dto.treatmentMethodId },
              ...(tm?.service?.slug
                ? [{ applicableServiceSlug: tm.service.slug }]
                : []),
            ],
          },
          orderBy: { discountValue: 'desc' },
        });
        if (promo) {
          promotionCode = promo.code;
        }
      } catch (err: any) {
        this.logger.warn(`Auto promotion lookup error: ${err.message}`);
      }
    }

    const createdAppointment =
      (await this.appointmentService.createAppointmentForPatient(
        dto.createdByUserId,
        {
          patientId: dto.patientId,
          doctorId: dto.doctorId,
          treatmentMethodId: dto.treatmentMethodId,
          scheduledAt: dto.scheduledAt,
          promotionCode: promotionCode,
          notes: dto.notes
            ? `[AI Agent] ${dto.notes}`
            : '[AI Agent] Dat lich tu dong qua AI Chatbot',
        },
      )) as any;

    // Chi phí dự kiến để chatbot báo cho bệnh nhân (không làm hỏng việc đặt lịch nếu lỗi)
    let price: Awaited<
      ReturnType<AppointmentService['estimateAppointmentPrice']>
    > = null;
    try {
      price = await this.appointmentService.estimateAppointmentPrice(
        dto.treatmentMethodId,
        promotionCode,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Estimate price error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      success: true,
      appointmentId: createdAppointment.id,
      appointmentCode: createdAppointment.appointmentCode,
      appliedPromotionCode: promotionCode || null,
      basePrice: price?.basePrice ?? null,
      discountAmount: price?.discountAmount ?? null,
      estimatedPrice: price?.estimatedPrice ?? null,
      patientName:
        createdAppointment.patientName ||
        createdAppointment.patient?.fullName ||
        dto.patientName ||
        'Bệnh nhân',
      patientPhone: createdAppointment.patient?.phone || dto.patientPhone || '',
      doctorName:
        (typeof createdAppointment.doctorName === 'string'
          ? createdAppointment.doctorName
          : null) ||
        createdAppointment.doctor?.user?.fullName ||
        createdAppointment.doctor?.fullName ||
        'Bác sĩ chuyên khoa',
      serviceName:
        (typeof createdAppointment.serviceName === 'string'
          ? createdAppointment.serviceName
          : null) ||
        createdAppointment.service?.name ||
        createdAppointment.treatmentMethod?.service?.name ||
        createdAppointment.treatmentMethod?.name ||
        'Khám nha khoa',
      scheduledAt:
        createdAppointment.scheduledAt instanceof Date
          ? createdAppointment.scheduledAt.toISOString()
          : createdAppointment.scheduledAt,
      status: createdAppointment.status,
    };
  }
}
