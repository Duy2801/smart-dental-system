import {
  AppointmentService,
  STALE_PENDING_CANCELLATION_REASON,
  STALE_PENDING_GRACE_MS,
} from './appointment.service';

describe('AppointmentService.cancelStalePendingAppointments', () => {
  const now = new Date('2026-11-30T12:00:00.000Z');

  const build = (stale: { id: string; patientId: string | null }[]) => {
    const prisma = {
      appointment: {
        findMany: jest.fn().mockResolvedValue(stale),
        updateMany: jest.fn().mockResolvedValue({ count: stale.length }),
      },
    };
    const redis = {
      incr: jest.fn().mockResolvedValue(1),
      delByPrefix: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AppointmentService(
      prisma as never,
      {} as never,
      {} as never,
      redis as never,
      { add: jest.fn() } as never,
    );
    return { service, prisma, redis };
  };

  it('cancels PENDING appointments that ended before the grace cutoff', async () => {
    const { service, prisma, redis } = build([
      { id: 'a1', patientId: 'p1' },
      { id: 'a2', patientId: null },
    ]);

    await expect(service.cancelStalePendingAppointments(now)).resolves.toBe(2);

    const [[{ where }]] = prisma.appointment.findMany.mock.calls as [
      [{ where: { status: string; endAt: { lt: Date } } }],
    ];
    expect(where.status).toBe('PENDING');
    expect(where.endAt.lt.getTime()).toBe(
      now.getTime() - STALE_PENDING_GRACE_MS,
    );
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a1', 'a2'] }, status: 'PENDING' },
      data: {
        status: 'CANCELLED',
        cancellationReason: STALE_PENDING_CANCELLATION_REASON,
        cancelledAt: now,
      },
    });
    expect(redis.del).toHaveBeenCalledWith('patient:records:p1');
  });

  it('does nothing when there is no stale appointment', async () => {
    const { service, prisma } = build([]);

    await expect(service.cancelStalePendingAppointments(now)).resolves.toBe(0);
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });
});
