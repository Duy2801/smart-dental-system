import { RateLimit } from '../../common/decorators/rate-limit.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RefreshTokenGuard } from '../../common/guards/jwt-refresh.guard';
import { AuthService } from './auth.service';
import {
  EmailDto,
  GoogleLoginDto,
  LoginDto,
  RegisterDto,
  ResendOtpDto,
  ResetPasswordDto,
  VerifyOtpDto,
} from './dto';

type LocalizedRequest = Request & {
  locale?: 'en' | 'vi';
  user?: { sub: string; sid?: string };
  refreshToken?: string;
  fallbackRefreshTokens?: string[];
};

@ApiTags('Auth')
@Controller(['auth', 'admin/auth'])
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  private isSecureCookieContext(request?: Request): boolean {
    if (
      process.env.NODE_ENV === 'production' ||
      this.config.get<string>('NODE_ENV') === 'production'
    ) {
      return true;
    }
    if (!request) return false;
    const forwardedProto = request.headers['x-forwarded-proto'];
    const proto = Array.isArray(forwardedProto)
      ? forwardedProto[0]
      : forwardedProto;
    return Boolean(
      request.secure || proto?.split(',')[0]?.trim().toLowerCase() === 'https',
    );
  }

  private setRefreshCookie(
    response: Response,
    refreshToken: string,
    request?: Request,
  ) {
    const useSecureCookie = this.isSecureCookieContext(request);
    response.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: useSecureCookie,
      sameSite: useSecureCookie ? 'none' : 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/api/v1',
    });
  }

  private clearRefreshCookie(response: Response, request?: Request) {
    const useSecureCookie = this.isSecureCookieContext(request);
    response.clearCookie('refreshToken', {
      httpOnly: true,
      secure: useSecureCookie,
      sameSite: useSecureCookie ? 'none' : 'lax',
      path: '/api/v1',
    });
  }

  private hideRefreshToken<T extends { refreshToken: string }>(
    session: T,
    response: Response,
    request?: Request,
  ): T {
    this.setRefreshCookie(response, session.refreshToken, request);
    return session;
  }

  @Post('register')
  @RateLimit(5, 10 * 60)
  register(@Body() dto: RegisterDto, @Req() req: LocalizedRequest) {
    return this.auth.register(dto, req.locale ?? 'vi');
  }

  @Post('login')
  @RateLimit(10, 60)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = await this.auth.login(dto.email, dto.password);
    return this.hideRefreshToken(session, response, req);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() req: Request & { user: { userId: string } }) {
    return this.auth.me(req.user.userId);
  }

  @ApiCookieAuth('refreshToken')
  @UseGuards(RefreshTokenGuard)
  @Post('refresh')
  async refreshToken(
    @Req() req: LocalizedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = await this.auth.refreshToken(
      req.user!.sub,
      req.refreshToken!,
      req.fallbackRefreshTokens,
    );
    return this.hideRefreshToken(session, response, req);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('logout')
  async logout(
    @Req()
    req: Request & {
      user: { userId: string; sessionId?: string };
    },
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.logout(req.user.userId, req.user.sessionId);
    this.clearRefreshCookie(response, req);
    return result;
  }

  @Post('verify-otp')
  @RateLimit(10, 60)
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = await this.auth.verifyOtp(dto);
    return this.hideRefreshToken(session, response, req);
  }

  @Post('resend-otp')
  @RateLimit(5, 10 * 60)
  resendOtp(@Body() dto: ResendOtpDto, @Req() req: LocalizedRequest) {
    return this.auth.resendOtp(dto.email, req.locale ?? 'vi');
  }

  @Post('forgot-password')
  @RateLimit(5, 10 * 60)
  forgotPassword(@Body() dto: EmailDto, @Req() req: LocalizedRequest) {
    return this.auth.forgotPassword(dto.email, req.locale ?? 'vi');
  }

  @Post('reset-password')
  @RateLimit(10, 10 * 60)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @Post('google')
  @RateLimit(20, 60)
  async googleLogin(
    @Body() dto: GoogleLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const rawToken = dto.idToken || dto.accessToken || dto.token;
    if (!rawToken) {
      throw new BadRequestException('auth.google_token_required');
    }
    const session = await this.auth.loginWithGoogle(rawToken);
    return this.hideRefreshToken(session, response, req);
  }
}
