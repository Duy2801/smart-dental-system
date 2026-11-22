import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';

describe('AuthService login không để lộ trạng thái tài khoản', () => {
  const passwordHash = bcrypt.hashSync('Dung-mat-khau-1', 4);
  const baseUser = {
    id: 'user-1',
    email: 'an@example.com',
    passwordHash,
    status: 'ACTIVE',
    emailVerified: true,
    role: { code: 'RECEPTIONIST' },
  };

  function createService(user: Record<string, unknown> | null) {
    const userService = { findByEmail: jest.fn().mockResolvedValue(user) };
    const captcha = { verify: jest.fn().mockResolvedValue(undefined) };
    const service = new AuthService(
      userService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      captcha as never,
    );
    const createSession = jest
      .spyOn(
        service as never as { createSession: () => unknown },
        'createSession',
      )
      .mockResolvedValue({ accessToken: 'token' } as never);
    return { service, createSession };
  }

  it.each([
    ['email không tồn tại', null],
    ['tài khoản bị khoá', { ...baseUser, status: 'SUSPENDED' }],
    ['email chưa xác thực', { ...baseUser, emailVerified: false }],
  ])('%s + sai mật khẩu -> chỉ trả lỗi chung', async (_label, user) => {
    const { service } = createService(user);
    await expect(
      service.login('an@example.com', 'sai-mat-khau'),
    ).rejects.toThrow('auth.invalid_credentials');
  });

  it('tài khoản bị khoá + đúng mật khẩu -> báo bị khoá', async () => {
    const { service, createSession } = createService({
      ...baseUser,
      status: 'SUSPENDED',
    });
    await expect(
      service.login('an@example.com', 'Dung-mat-khau-1'),
    ).rejects.toThrow('auth.account_inactive');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('chưa xác thực email + đúng mật khẩu -> báo cần xác thực', async () => {
    const { service } = createService({ ...baseUser, emailVerified: false });
    await expect(
      service.login('an@example.com', 'Dung-mat-khau-1'),
    ).rejects.toThrow('auth.email_not_verified');
  });

  it('đúng mật khẩu, tài khoản hoạt động -> đăng nhập thành công', async () => {
    const { service, createSession } = createService(baseUser);
    await expect(
      service.login('An@Example.com ', 'Dung-mat-khau-1'),
    ).resolves.toEqual({ accessToken: 'token' });
    expect(createSession).toHaveBeenCalled();
  });
});
