import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConsultationAdminService } from './consultation-admin.service';

const basePackage = {
  id: 'pkg-30',
  minutes: 30,
  label: '30 Phút - Tiêu Chuẩn',
  price: 20000,
  description: 'Tư vấn tiêu chuẩn',
  tag: null,
  displayOrder: 2,
  isActive: true,
  updatedAt: new Date('2026-11-30T00:00:00Z'),
};

function build(overrides: Record<string, unknown> = {}) {
  const prisma = {
    consultationPackage: {
      findMany: jest.fn().mockResolvedValue([basePackage]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'pkg-new' }),
      update: jest.fn().mockResolvedValue(basePackage),
      count: jest.fn().mockResolvedValue(3),
      aggregate: jest.fn().mockResolvedValue({ _max: { displayOrder: 3 } }),
    },
    videoConsultation: {
      groupBy: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    doctor: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ id: 'doc-1' }),
      update: jest.fn().mockResolvedValue({}),
    },
    ...overrides,
  };
  const redis = {
    del: jest.fn().mockResolvedValue(undefined),
    delByPrefix: jest.fn().mockResolvedValue(undefined),
  };
  return {
    service: new ConsultationAdminService(prisma as never, redis as never),
    prisma,
    redis,
  };
}

describe('ConsultationAdminService', () => {
  it('lists packages with booking counts', async () => {
    const { service, prisma } = build();
    prisma.videoConsultation.groupBy
      .mockResolvedValueOnce([{ durationMinutes: 30, _count: { _all: 7 } }])
      .mockResolvedValueOnce([{ durationMinutes: 30, _count: { _all: 2 } }]);

    const [row] = await service.listPackages();

    expect(row).toMatchObject({
      minutes: 30,
      price: 20000,
      bookingCount: 7,
      upcomingCount: 2,
    });
  });

  it('creates a package, rounds the price and clears caches', async () => {
    const { service, prisma, redis } = build();

    await service.createPackage({
      minutes: 45,
      label: '45 Phút',
      price: 25400,
      description: 'Tư vấn 45 phút',
      tag: '',
    });

    expect(prisma.consultationPackage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        minutes: 45,
        price: 25000,
        tag: null,
        displayOrder: 4,
        isActive: true,
      }) as unknown,
    });
    expect(redis.del).toHaveBeenCalledWith('consultation:packages');
  });

  it('rejects durations that are not a multiple of 15 minutes', async () => {
    const { service } = build();

    await expect(
      service.createPackage({
        minutes: 20,
        label: '20 Phút',
        price: 15000,
        description: 'x',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a duplicate duration', async () => {
    const { service, prisma } = build();
    prisma.consultationPackage.findUnique.mockResolvedValue(basePackage);

    await expect(
      service.createPackage({
        minutes: 30,
        label: 'Trùng',
        price: 1000,
        description: 'x',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps the duration of a package that already has bookings', async () => {
    const { service, prisma } = build();
    prisma.consultationPackage.findUnique.mockResolvedValueOnce(basePackage);
    prisma.videoConsultation.count.mockResolvedValue(4);

    await expect(
      service.updatePackage('pkg-30', { minutes: 45 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.consultationPackage.update).not.toHaveBeenCalled();
  });

  it('allows changing the price of a package that already has bookings', async () => {
    const { service, prisma } = build();
    prisma.consultationPackage.findUnique.mockResolvedValueOnce(basePackage);
    prisma.videoConsultation.count.mockResolvedValue(4);

    await service.updatePackage('pkg-30', { price: 30000 });

    expect(prisma.consultationPackage.update).toHaveBeenCalledWith({
      where: { id: 'pkg-30' },
      data: expect.objectContaining({ price: 30000 }) as unknown,
    });
  });

  it('refuses to turn off the last active package', async () => {
    const { service, prisma } = build();
    prisma.consultationPackage.findUnique.mockResolvedValueOnce(basePackage);
    prisma.consultationPackage.count.mockResolvedValue(1);

    await expect(
      service.updatePackage('pkg-30', { isActive: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('toggles a doctor and clears that doctor slot cache', async () => {
    const { service, prisma, redis } = build();

    await service.setDoctorAcceptsConsultation('doc-1', false);

    expect(prisma.doctor.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { acceptsVideoConsultation: false },
    });
    expect(redis.delByPrefix).toHaveBeenCalledWith(
      'consultation:slots:v2:doc-1:',
    );
    expect(redis.del).toHaveBeenCalledWith('consultation:doctors:v2');
  });
});
