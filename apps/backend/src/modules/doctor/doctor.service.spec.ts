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
  };
  const redis = { delByPrefix: jest.fn(), del: jest.fn() };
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
});
