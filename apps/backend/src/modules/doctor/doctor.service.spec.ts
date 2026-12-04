import { NotFoundException } from '@nestjs/common';
import { uploadImageBuffer } from '../../common/cloudinary';
import { DoctorService } from './doctor.service';

jest.mock('../../common/cloudinary', () => ({
  uploadImageBuffer: jest
    .fn()
    .mockResolvedValue('https://res.cloudinary.com/demo/avatar.png'),
}));

describe('DoctorService ảnh đại diện', () => {
  const tx = {
    doctor: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({ id: 'doctor-1' }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    user: { update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
  };
  const prisma = {
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
    doctor: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
    },
    specialization: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    service: {
      findUnique: jest.fn(),
    },
  };
  const redis = {
    delByPrefix: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    incr: jest.fn().mockResolvedValue(1),
    rememberJson: jest.fn(
      async (_key: string, _ttl: number, loader: () => Promise<unknown>) =>
        loader(),
    ),
  };
  const service = new DoctorService(
    prisma as never,
    redis as never,
    {} as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    tx.doctor.findUnique.mockResolvedValue({
      id: 'doctor-1',
      userId: 'user-1',
      user: { id: 'user-1', email: 'bs@example.com', phone: null },
    });
  });

  const avatarOf = () =>
    (tx.doctor.update.mock.calls[0][0] as { data: { avatarUrl?: unknown } })
      .data.avatarUrl;

  it('ảnh chọn từ máy (data URL) được tải lên Cloudinary, DB chỉ lưu link', async () => {
    await service.updateDoctor('doctor-1', {
      avatarUrl: 'data:image/png;base64,aGVsbG8=',
    });

    expect(uploadImageBuffer).toHaveBeenCalledWith({}, Buffer.from('hello'), {
      folder: 'smart-dental/doctors/avatars',
    });
    expect(avatarOf()).toBe('https://res.cloudinary.com/demo/avatar.png');
  });

  it('link http giữ nguyên, không tải lại', async () => {
    await service.updateDoctor('doctor-1', {
      avatarUrl: ' https://cdn.example.com/a.png ',
    });

    expect(uploadImageBuffer).not.toHaveBeenCalled();
    expect(avatarOf()).toBe('https://cdn.example.com/a.png');
  });

  it('chuỗi rỗng là xoá ảnh, không truyền thì không đổi ảnh', async () => {
    await service.updateDoctor('doctor-1', { avatarUrl: '' });
    expect(avatarOf()).toBeNull();

    tx.doctor.update.mockClear();
    await service.updateDoctor('doctor-1', { specialization: 'Chỉnh nha' });
    expect(avatarOf()).toBeUndefined();
  });

  it('ẩn bác sĩ bị khoá (SUSPENDED/INACTIVE) ở danh sách công khai và chuyên khoa', async () => {
    await service.getAllDoctors(undefined, undefined, 'summary', 'public');
    expect(prisma.doctor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          user: { status: 'ACTIVE' },
        }),
      }),
    );

    prisma.doctor.findMany.mockClear();
    await service.listSpecializationNames();
    expect(prisma.doctor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, user: { status: 'ACTIVE' } },
      }),
    );
  });

  it('chặn xem chi tiết bác sĩ bị khoá ở API công khai nhưng vẫn cho staff xem', async () => {
    prisma.doctor.findUnique.mockResolvedValueOnce({
      id: 'doctor-locked',
      isActive: true,
      user: { fullName: 'nguyen', status: 'SUSPENDED' },
    });

    await expect(
      service.getDoctorById('doctor-locked', 'public'),
    ).rejects.toThrow(NotFoundException);

    prisma.doctor.findUnique.mockResolvedValueOnce({
      id: 'doctor-inactive',
      isActive: false,
      user: { fullName: 'nguyen', status: 'ACTIVE' },
    });

    await expect(
      service.getDoctorById('doctor-inactive', 'public'),
    ).rejects.toThrow(NotFoundException);

    prisma.doctor.findUnique.mockResolvedValueOnce({
      id: 'doctor-locked',
      isActive: false,
      user: { fullName: 'nguyen', status: 'SUSPENDED' },
    });

    await expect(
      service.getDoctorById('doctor-locked', 'staff'),
    ).resolves.toMatchObject({ id: 'doctor-locked' });
  });

  it('khoá bác sĩ sẽ tắt isActive và xoá sạch toàn bộ cache liên quan đến bác sĩ', async () => {
    await service.updateDoctor('doctor-1', { status: 'SUSPENDED' as never });

    expect(tx.doctor.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isActive: false }),
      }),
    );
    expect(redis.delByPrefix).toHaveBeenCalledWith('catalog:doctors:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:catalog:doctors:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:options:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:window:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:dates:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('booking:slots:');
    expect(redis.delByPrefix).toHaveBeenCalledWith('consultation:doctors');
    expect(redis.delByPrefix).toHaveBeenCalledWith('consultation:slots:');
    expect(redis.incr).toHaveBeenCalledWith('booking:version');
  });
});
