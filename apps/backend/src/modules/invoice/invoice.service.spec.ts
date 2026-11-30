import { InvoiceService } from './invoice.service';

describe('InvoiceService.findAll', () => {
  it('shows the doctor assigned to a treatment-plan step invoice', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'invoice-step-1',
            invoiceCode: 'INV-STEP-1',
            invoiceType: 'STEP_PAYMENT',
            patientId: 'patient-1',
            patient: { fullName: 'Bệnh nhân', user: null },
            appointment: null,
            treatmentPlanStep: {
              doctor: { user: { fullName: 'BS. Nguyễn Minh Anh' } },
            },
            treatmentPlan: {
              doctor: { user: { fullName: 'BS. Bác sĩ phụ trách' } },
            },
            payments: [],
            items: [{ description: 'Đợt 1', qty: 1, unit_price: 150000 }],
            subtotal: 150000,
            discountAmount: 0,
            finalAmount: 150000,
            status: 'ISSUED',
            issuedAt: new Date('2026-09-13T10:00:00Z'),
          },
        ]),
      },
      videoConsultation: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const result = await new InvoiceService(prisma as never).findAll({
      status: 'UNPAID',
    });

    expect(result[0].doctor_name).toBe('BS. Nguyễn Minh Anh');
  });

  it('shows the treating doctor for a video-consultation invoice', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'invoice-1',
            invoiceCode: 'INV-VC-1',
            invoiceType: 'SERVICE',
            patientId: 'patient-1',
            patient: { fullName: 'Bệnh nhân', user: null },
            appointment: null,
            payments: [],
            items: [{ videoConsultationId: 'consultation-1', title: 'Tư vấn' }],
            subtotal: 50000,
            discountAmount: 0,
            finalAmount: 50000,
            status: 'ISSUED',
            issuedAt: new Date('2026-09-11T10:00:00Z'),
          },
        ]),
      },
      videoConsultation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'consultation-1',
            doctor: { user: { fullName: 'BS. Huỳnh Mai Chi' } },
          },
        ]),
      },
    };

    const result = await new InvoiceService(prisma as never).findAll({
      status: 'UNPAID',
    });

    expect(result[0].doctor_name).toBe('BS. Huỳnh Mai Chi');
  });

  it('hoá đơn tư vấn video hiện đúng tên dịch vụ và đơn giá (title/price/quantity)', async () => {
    const prisma = {
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'invoice-vc',
            invoiceCode: 'INV-VC-2',
            invoiceType: 'SERVICE',
            patientId: 'patient-1',
            patient: { fullName: 'Bệnh nhân', user: null },
            appointment: null,
            payments: [],
            items: [
              {
                title: 'Tư vấn trực tuyến (30 phút)',
                price: 150000,
                quantity: 1,
              },
            ],
            subtotal: 150000,
            discountAmount: 0,
            finalAmount: 150000,
            status: 'ISSUED',
            issuedAt: new Date('2026-09-11T10:00:00Z'),
          },
        ]),
      },
      videoConsultation: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const [invoice] = await new InvoiceService(prisma as never).findAll({});

    expect(invoice.items[0]).toEqual(
      expect.objectContaining({
        description: 'Tư vấn trực tuyến (30 phút)',
        qty: 1,
        unit_price: 150000,
        amount: 150000,
      }),
    );
  });

  it('giới hạn số hoá đơn khi truyền limit', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      invoice: { findMany },
      videoConsultation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new InvoiceService(prisma as never);

    await service.findAll({ status: 'PAID', limit: 100 });
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 100 }),
    );

    await service.findAll({ status: 'PAID' });
    expect(findMany.mock.calls[1][0]).not.toHaveProperty('take');
  });
});

describe('InvoiceService.findForPatientUser', () => {
  const buildPrisma = () => ({
    invoice: { findMany: jest.fn().mockResolvedValue([]) },
    videoConsultation: { findMany: jest.fn().mockResolvedValue([]) },
  });

  it('only returns non-draft invoices owned by or linked to the user', async () => {
    const prisma = buildPrisma();
    await new InvoiceService(prisma as never).findForPatientUser('user-1');

    const [[{ where }]] = prisma.invoice.findMany.mock.calls as [
      [{ where: Record<string, unknown> & { OR: unknown[] } }],
    ];
    expect(where.status).toEqual({ not: 'DRAFT' });
    expect(where.patientId).toBeUndefined();
    expect(where.OR).toEqual([
      { patient: { userId: 'user-1' } },
      { patient: { patientAccounts: { some: { userId: 'user-1' } } } },
      { appointment: { createdBy: 'user-1' } },
    ]);
  });

  it('narrows to one family profile when patientId is given', async () => {
    const prisma = buildPrisma();
    await new InvoiceService(prisma as never).findForPatientUser(
      'user-1',
      'patient-9',
    );

    const [[{ where }]] = prisma.invoice.findMany.mock.calls as [
      [{ where: Record<string, unknown> & { OR: unknown[] } }],
    ];
    expect(where.patientId).toBe('patient-9');
    expect(where.OR).toHaveLength(3);
  });
});
