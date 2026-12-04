import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { RefreshTokenGuard } from './jwt-refresh.guard';

describe('RefreshTokenGuard', () => {
  const jwt = {
    verify: jest.fn((token: string) => {
      if (token === 'invalid' || token === 'expired') {
        throw new Error('jwt expired');
      }
      return JSON.parse(token) as unknown;
    }),
  };
  const config = {
    getOrThrow: jest.fn(() => 'test-secret'),
  };
  const guard = new RefreshTokenGuard(jwt as never, config as never);

  function createContext(request: Record<string, unknown>): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;
  }

  it('throws auth.refresh_required when neither cookie nor Bearer is present', () => {
    const req = { headers: {}, cookies: {} };
    expect(() => guard.canActivate(createContext(req))).toThrow(
      new UnauthorizedException('auth.refresh_required'),
    );
  });

  it('accepts Authorization Bearer refresh token when cross-site cookie is blocked', () => {
    const bearer = JSON.stringify({
      sub: 'user-1',
      email: 'gg@gmail.com',
      sid: 'sid-1',
      iat: 200,
      tokenType: 'refresh',
    });
    const req: Record<string, unknown> = {
      headers: { authorization: `Bearer ${bearer}` },
      cookies: {},
    };

    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.refreshToken).toBe(bearer);
    expect(req.fallbackRefreshTokens).toEqual([]);
  });

  it('prefers the newer refresh token (higher iat) and keeps older same-session token as fallback', () => {
    const olderCookie = JSON.stringify({
      sub: 'user-1',
      email: 'gg@gmail.com',
      sid: 'sid-1',
      iat: 100,
      tokenType: 'refresh',
    });
    const newerBearer = JSON.stringify({
      sub: 'user-1',
      email: 'gg@gmail.com',
      sid: 'sid-1',
      iat: 300,
      tokenType: 'refresh',
    });
    const req: Record<string, unknown> = {
      headers: { authorization: `Bearer ${newerBearer}` },
      cookies: { refreshToken: olderCookie },
    };

    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.refreshToken).toBe(newerBearer);
    expect(req.fallbackRefreshTokens).toEqual([olderCookie]);
  });

  it('does not include a token from a different session or user in fallbackRefreshTokens', () => {
    const oldUserCookie = JSON.stringify({
      sub: 'user-old',
      email: 'old@gmail.com',
      sid: 'sid-old',
      iat: 100,
      tokenType: 'refresh',
    });
    const newGoogleBearer = JSON.stringify({
      sub: 'user-new',
      email: 'new@gmail.com',
      sid: 'sid-new',
      iat: 500,
      tokenType: 'refresh',
    });
    const req: Record<string, unknown> = {
      headers: { authorization: `Bearer ${newGoogleBearer}` },
      cookies: { refreshToken: oldUserCookie },
    };

    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.refreshToken).toBe(newGoogleBearer);
    expect(req.fallbackRefreshTokens).toEqual([]);
  });

  it('ignores an access token in Authorization header and falls back to valid refresh cookie', () => {
    const accessHeader = JSON.stringify({
      sub: 'user-1',
      email: 'gg@gmail.com',
      sid: 'sid-1',
      iat: 999,
      tokenType: 'access',
    });
    const refreshCookie = JSON.stringify({
      sub: 'user-1',
      email: 'gg@gmail.com',
      sid: 'sid-1',
      iat: 200,
      tokenType: 'refresh',
    });
    const req: Record<string, unknown> = {
      headers: { authorization: `Bearer ${accessHeader}` },
      cookies: { refreshToken: refreshCookie },
    };

    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.refreshToken).toBe(refreshCookie);
  });

  it('throws auth.refresh_expired when all provided tokens are expired or invalid', () => {
    const req = {
      headers: { authorization: 'Bearer expired' },
      cookies: { refreshToken: 'invalid' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(
      new UnauthorizedException('auth.refresh_expired'),
    );
  });
});
