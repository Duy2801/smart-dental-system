import { UserStatus } from '../../../prisma/generated/enums';
import { UserService } from './user.service';

describe('UserService doctor visibility sync', () => {
  const tx = {
    user: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
    },
    doctor: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    role: {
      findUnique: jest.fn(),
    },
  };

  const prisma = {
    user: {
      findUnique: jest.fn(),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };

  const redis = {
    delByPrefix: jest.fn().mockResolvedValue(undefined),
    incr: jest.fn().mockResolvedValue(1),
  };

  const service = new UserService(prisma as never, {} as never, redis as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-doc-1',
      email: 'nguyen@clinic.com',
      fullName: 'nguyen',
      status: UserStatus.ACTIVE,
      role: { code: 'DOCTOR' },
    });
    tx.user.update.mockImplementation(
      ({ data }: { data: { status?: UserStatus } }) => ({
        id: 'user-doc-1',
        email: 'nguyen@clinic.com',
        fullName: 'nguyen',
        status: data.status ?? UserStatus.ACTIVE,
      }),
    );
  });

  it('khoá tài khoản qua /users/:id sẽ đồng bộ tắt doctor.isActive và xoá cache bác sĩ', async () => {
    await service.update('user-doc-1', { status: UserStatus.SUSPENDED });

    expect(tx.doctor.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-doc-1' },
      data: { isActive: false },
    });
    expect(redis.delByPrefix).toHaveBeenCalledWith('catalog:doctors:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:catalog:doctors:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('consultation:doctors');
    expect(redis.incr).toHaveBeenCalledWith('booking:version');
  });

  it('mở khoá tài khoản qua /users/:id sẽ bật lại doctor.isActive và xoá cache bác sĩ', async () => {
    await service.update('user-doc-1', { status: UserStatus.ACTIVE });

    expect(tx.doctor.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-doc-1' },
      data: { isActive: true },
    });
    expect(redis.delByPrefix).toHaveBeenCalledWith('catalog:doctors:');
  });

  it('ngưng kích hoạt tài khoản qua remove() sẽ tắt doctor.isActive và xoá cache bác sĩ', async () => {
    await service.remove('user-doc-1');

    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-doc-1' },
      data: { status: 'INACTIVE' },
    });
    expect(tx.doctor.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-doc-1' },
      data: { isActive: false },
    });
    expect(redis.delByPrefix).toHaveBeenCalledWith('catalog:doctors:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('consultation:doctors');
  });
});
