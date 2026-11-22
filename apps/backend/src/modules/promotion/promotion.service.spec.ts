import { PromotionService } from './promotion.service';

describe('PromotionService validation', () => {
  const prisma = {
    promotion: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  const service = new PromotionService(prisma as never, {} as never);

  const validDto = {
    name: 'Ưu đãi tháng 12',
    discount_type: 'PERCENTAGE' as const,
    discount_value: 20,
    start_date: '2026-12-01',
    end_date: '2026-12-31',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.promotion.findUnique.mockResolvedValue(null);
    prisma.promotion.create.mockResolvedValue({ id: 'promo-1' });
    jest
      .spyOn(service as never as { findOne: () => Promise<unknown> }, 'findOne')
      .mockResolvedValue({ id: 'promo-1' });
  });

  it.each([
    ['giảm quá 100%', { discount_value: 150 }, 'không được vượt quá 100%'],
    [
      'ngày kết thúc trước ngày bắt đầu',
      { start_date: '2026-12-31', end_date: '2026-12-01' },
      'Ngày kết thúc',
    ],
    ['tên chỉ có khoảng trắng', { name: '   ' }, 'không được để trống'],
    ['ngày sai định dạng', { start_date: 'abc' }, 'không hợp lệ'],
  ])('từ chối tạo khi %s', async (_label, patch, message) => {
    await expect(service.create({ ...validDto, ...patch })).rejects.toThrow(
      message,
    );
    expect(prisma.promotion.create).not.toHaveBeenCalled();
  });

  it('cho phép giảm 100% và khuyến mãi trong đúng một ngày', async () => {
    await service.create({
      ...validDto,
      discount_value: 100,
      start_date: '2026-12-01',
      end_date: '2026-12-01',
    });
    expect(prisma.promotion.create).toHaveBeenCalled();
  });

  it('giảm số tiền cố định được phép lớn hơn 100', async () => {
    await service.create({
      ...validDto,
      discount_type: 'FIXED_AMOUNT' as never,
      discount_value: 200000,
    });
    expect(prisma.promotion.create).toHaveBeenCalled();
  });

  it('cập nhật chỉ đổi loại sang phần trăm vẫn bị kiểm tra với giá trị cũ', async () => {
    prisma.promotion.findUnique.mockResolvedValue({
      id: 'promo-1',
      name: 'Giảm 200k',
      discountType: 'FIXED_AMOUNT',
      discountValue: 200000,
      usedCount: 0,
      startDate: new Date('2026-12-01T00:00:00+07:00'),
      endDate: new Date('2026-12-31T23:59:59+07:00'),
    });

    await expect(
      service.update('promo-1', { discount_type: 'PERCENTAGE' as never }),
    ).rejects.toThrow('không được vượt quá 100%');
    expect(prisma.promotion.update).not.toHaveBeenCalled();
  });

  it('cập nhật ngày kết thúc sớm hơn ngày bắt đầu hiện có bị từ chối', async () => {
    prisma.promotion.findUnique.mockResolvedValue({
      id: 'promo-1',
      name: 'Ưu đãi',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      usedCount: 0,
      startDate: new Date('2026-12-10T00:00:00+07:00'),
      endDate: new Date('2026-12-31T23:59:59+07:00'),
    });

    await expect(
      service.update('promo-1', { end_date: '2026-12-05' }),
    ).rejects.toThrow('Ngày kết thúc');
  });
});
