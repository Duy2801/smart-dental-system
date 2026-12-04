import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';

type RefreshPayload = {
  sub: string;
  email: string;
  sid?: string;
  iat?: number;
  tokenType: 'refresh';
};

type RefreshRequest = Request & {
  user?: RefreshPayload;
  refreshToken?: string;
  fallbackRefreshTokens?: string[];
};

@Injectable()
export class RefreshTokenGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private isRefreshPayload(payload: unknown): payload is RefreshPayload {
    if (!payload || typeof payload !== 'object') return false;
    const candidate = payload as Record<string, unknown>;
    return (
      typeof candidate.sub === 'string' &&
      typeof candidate.email === 'string' &&
      candidate.tokenType === 'refresh'
    );
  }

  private extractCandidateTokens(request: Request): string[] {
    const candidates: string[] = [];

    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (bearer) candidates.push(bearer);
    }

    const cookies = (request as { cookies?: unknown }).cookies;
    if (cookies && typeof cookies === 'object') {
      const cookieToken = (cookies as Record<string, unknown>).refreshToken;
      if (typeof cookieToken === 'string') {
        const trimmed = cookieToken.trim();
        if (trimmed && !candidates.includes(trimmed)) {
          candidates.push(trimmed);
        }
      }
    }

    return candidates;
  }

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<RefreshRequest>();
    const candidates = this.extractCandidateTokens(request);
    if (candidates.length === 0) {
      throw new UnauthorizedException('auth.refresh_required');
    }

    const secret = this.config.getOrThrow<string>('JWT_SECRET');
    const verified: { token: string; payload: RefreshPayload }[] = [];

    for (const token of candidates) {
      try {
        const payload = this.jwt.verify(token, { secret }) as unknown;
        if (this.isRefreshPayload(payload)) {
          verified.push({ token, payload });
        }
      } catch {
        // Bỏ qua token hết hạn/cũ nếu nguồn còn lại (cookie hoặc Bearer) vẫn hợp lệ
      }
    }

    if (verified.length === 0) {
      throw new UnauthorizedException('auth.refresh_expired');
    }

    // Ưu tiên refresh token mới hơn (iat lớn hơn) để tránh cookie cũ đè token mới
    // hoặc ngược lại khi trình duyệt chặn Set-Cookie cross-site / mở nhiều tab.
    verified.sort((a, b) => (b.payload.iat ?? 0) - (a.payload.iat ?? 0));

    const primary = verified[0];
    request.user = primary.payload;
    request.refreshToken = primary.token;
    request.fallbackRefreshTokens = verified
      .slice(1)
      .filter(
        (entry) =>
          entry.payload.sub === primary.payload.sub &&
          entry.payload.sid === primary.payload.sid,
      )
      .map((entry) => entry.token);
    return true;
  }
}
