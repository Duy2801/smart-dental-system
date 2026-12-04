import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import type { Queue } from 'bull';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomInt } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { UserResponseDto } from '../user/dto/user-response.dto';
import { UserService } from '../user/user.service';
import { RegisterDto, ResetPasswordDto, VerifyOtpDto } from './dto';

const OTP_TTL_SECONDS = 3 * 60;
const RESET_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const REFRESH_TOKEN_ROTATION_GRACE_SECONDS = 2 * 60;
const MAX_RESEND = 3;
const MAX_OTP_ATTEMPTS = 5;
const RESEND_WINDOW_SECONDS = 3 * 60;

/** Hash giả để so sánh khi email không tồn tại (giữ thời gian phản hồi như nhau) */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('smart-dental-dummy-password', 10);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly googleClient: OAuth2Client;

  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
    private readonly prismaService: PrismaService,
    @InjectQueue('mail-queue') private readonly mailQueue: Queue,
  ) {
    this.googleClient = new OAuth2Client();
  }

  private normalizeEmail(email: string) {
    return email.trim().toLowerCase();
  }

  private generateOtp(): string {
    // randomInt dùng nguồn ngẫu nhiên an toàn cho mật mã (khác Math.random)
    return randomInt(100000, 1000000).toString();
  }

  /** Giới hạn số email OTP gửi tới một địa chỉ trong một khoảng thời gian. */
  private async consumeOtpSendQuota(email: string) {
    const limitKey = `otp_resend_limit:${email}`;
    const sendCount = Number(await this.redisService.get(limitKey)) || 0;
    if (sendCount >= MAX_RESEND) {
      throw new BadRequestException('otp.too_many_requests');
    }
    if (sendCount === 0) {
      await this.redisService.set(limitKey, '1', RESEND_WINDOW_SECONDS);
    } else {
      await this.redisService.incr(limitKey);
    }
  }

  private toUserResponse(user: object) {
    return plainToInstance(UserResponseDto, user, {
      excludeExtraneousValues: true,
    });
  }

  private async getPatientRole() {
    return this.prismaService.role.upsert({
      where: { code: 'PATIENT' },
      update: {},
      create: {
        code: 'PATIENT',
        name: 'Patient',
        description: 'Bệnh nhân sử dụng hệ thống',
      },
    });
  }

  private async generatePatientCode() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = `PAT-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const existing = await this.prismaService.patient.findUnique({
        where: { patientCode: code },
        select: { id: true },
      });
      if (!existing) return code;
    }

    return `PAT-${Date.now()}`;
  }

  private async ensurePatientProfile(userId: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { fullName: true, phone: true, email: true },
    });
    if (!user) return;

    let patient = await this.prismaService.patient.findUnique({
      where: { userId },
      select: { id: true, fullName: true, email: true, phone: true },
    });

    if (!patient) {
      patient = await this.prismaService.patient.create({
        data: {
          userId,
          patientCode: await this.generatePatientCode(),
          fullName: user.fullName,
          phone: user.phone,
          email: user.email,
        },
        select: { id: true, fullName: true, email: true, phone: true },
      });
    } else if (!patient.fullName || !patient.email) {
      await this.prismaService.patient.update({
        where: { id: patient.id },
        data: {
          fullName: patient.fullName || user.fullName,
          email: patient.email || user.email,
          phone: patient.phone || user.phone,
        },
      });
    }

    await this.prismaService.patientAccount.upsert({
      where: { userId_patientId: { userId, patientId: patient.id } },
      update: {
        relationship: 'SELF',
        isPrimary: true,
        canBook: true,
      },
      create: {
        userId,
        patientId: patient.id,
        relationship: 'SELF',
        isPrimary: true,
        canBook: true,
      },
    });

    await this.redisService.del(`patient:profiles:${userId}`);
  }

  async register(data: RegisterDto, locale: 'en' | 'vi' = 'vi') {
    const email = this.normalizeEmail(data.email);
    const existingUser = await this.userService.findByEmail(email);
    if (existingUser?.emailVerified) {
      throw new ConflictException('auth.email_exists');
    }
    if (existingUser) {
      // Tài khoản chưa xác thực email: người đăng ký sau (chủ email thật) phải là
      // người đặt mật khẩu. Nếu giữ mật khẩu cũ, kẻ xấu đăng ký trước bằng email
      // của nạn nhân sẽ đăng nhập được ngay khi nạn nhân nhập OTP.
      await this.consumeOtpSendQuota(email);
      const phoneOwner = data.phone
        ? await this.prismaService.user.findUnique({
            where: { phone: data.phone },
            select: { id: true },
          })
        : null;
      if (phoneOwner && phoneOwner.id !== existingUser.id) {
        throw new ConflictException('auth.phone_exists');
      }
      const updated = await this.prismaService.user.update({
        where: { id: existingUser.id },
        data: {
          passwordHash: await bcrypt.hash(data.password, 10),
          fullName: data.fullName.trim(),
          ...(data.phone ? { phone: data.phone } : {}),
        },
      });
      await this.issueEmailOtp(updated.email, updated.fullName, locale);
      return { message: 'auth.register_success' };
    }

    if (
      data.phone &&
      (await this.prismaService.user.findUnique({
        where: { phone: data.phone },
        select: { id: true },
      }))
    ) {
      throw new ConflictException('auth.phone_exists');
    }

    const role = await this.getPatientRole();
    const passwordHash = await bcrypt.hash(data.password, 10);
    const patientCode = await this.generatePatientCode();
    const user = await this.prismaService.user.create({
      data: {
        email,
        passwordHash,
        fullName: data.fullName.trim(),
        phone: data.phone,
        roleId: role.id,
        patientProfile: {
          create: { patientCode },
        },
      },
    });

    await this.issueEmailOtp(user.email, user.fullName, locale);
    return { message: 'auth.register_success' };
  }

  async login(emailInput: string, password: string) {
    const user = await this.userService.findByEmail(
      this.normalizeEmail(emailInput),
    );
    if (!user) {
      // Vẫn chạy bcrypt để thời gian phản hồi giống email có thật (chống dò tài khoản)
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      throw new UnauthorizedException('auth.invalid_credentials');
    }
    if (!user.passwordHash) {
      throw new UnauthorizedException('auth.account_google_only');
    }

    const matches = await bcrypt.compare(password, user.passwordHash);
    if (!matches) {
      throw new UnauthorizedException('auth.invalid_credentials');
    }
    // Chỉ báo trạng thái tài khoản khi đã đúng mật khẩu, để người lạ không dò được
    // email nào đã đăng ký / bị khoá / chưa xác thực.
    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('auth.account_inactive');
    }
    if (!user.emailVerified) {
      throw new UnauthorizedException('auth.email_not_verified');
    }
    return this.createSession(user);
  }

  async me(userId: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      include: {
        role: true,
        patientProfile: {
          include: {
            appointments: {
              orderBy: { scheduledAt: 'desc' },
              take: 1,
              select: {
                id: true,
                scheduledAt: true,
                status: true,
                treatmentMethod: {
                  select: {
                    name: true,
                    service: { select: { name: true } },
                  },
                },
                doctor: {
                  select: {
                    user: { select: { fullName: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user) throw new UnauthorizedException('user.not_found');

    const lastAppointment = user.patientProfile?.appointments[0] ?? null;

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      roles: [user.role.code],
      status: user.status,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      patientProfile: user.patientProfile
        ? {
            id: user.patientProfile.id,
            patientCode: user.patientProfile.patientCode,
            dateOfBirth: user.patientProfile.dateOfBirth,
            gender: user.patientProfile.gender,
            address: user.patientProfile.address,
            emergencyContactName: user.patientProfile.emergencyContactName,
            emergencyContactPhone: user.patientProfile.emergencyContactPhone,
            medicalHistory: user.patientProfile.medicalHistory,
          }
        : null,
      lastAppointment: lastAppointment
        ? {
            id: lastAppointment.id,
            scheduledAt: lastAppointment.scheduledAt,
            status: lastAppointment.status,
            serviceName:
              lastAppointment.treatmentMethod?.service?.name ??
              lastAppointment.treatmentMethod?.name ??
              'Dịch vụ',
            doctorName: lastAppointment.doctor.user.fullName,
          }
        : null,
    };
  }

  async logout(userId: string, sessionId?: string) {
    const tokenKey = sessionId
      ? this.refreshTokenKey(userId, sessionId)
      : `refresh_token:${userId}`;
    await this.redisService.del(tokenKey);
    if (sessionId) {
      await this.redisService.del(`${tokenKey}:prev`);
    }
    return { message: 'auth.logout_success' };
  }

  private refreshTokenKey(userId: string, sessionId: string) {
    return `refresh_token:${userId}:${sessionId}`;
  }

  private signAccessToken(userId: string, email: string, sessionId: string) {
    return this.jwtService.sign(
      { sub: userId, email, sid: sessionId, tokenType: 'access' },
      {
        expiresIn: '15m',
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      },
    );
  }

  private signRefreshToken(userId: string, email: string, sessionId: string) {
    return this.jwtService.sign(
      { sub: userId, email, sid: sessionId, tokenType: 'refresh' },
      {
        expiresIn: '7d',
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      },
    );
  }

  private async createSession(user: { id: string; email: string }) {
    const sessionId = randomBytes(24).toString('hex');
    const accessToken = this.signAccessToken(user.id, user.email, sessionId);
    const refreshToken = this.signRefreshToken(user.id, user.email, sessionId);
    await this.redisService.set(
      this.refreshTokenKey(user.id, sessionId),
      refreshToken,
      REFRESH_TOKEN_TTL_SECONDS,
    );
    const sessionUser = await this.prismaService.user.findUnique({
      where: { id: user.id },
      include: {
        role: true,
        doctorProfile: { select: { id: true } },
      },
    });
    if (!sessionUser) throw new UnauthorizedException('user.not_found');
    return {
      user: this.toUserResponse({
        ...sessionUser,
        roles: [sessionUser.role.code],
        doctorId: sessionUser.doctorProfile?.id ?? null,
      }),
      accessToken,
      refreshToken,
    };
  }

  async refreshToken(
    userId: string,
    presentedToken: string,
    fallbackTokens: string[] = [],
  ) {
    let payload: {
      sub: string;
      email: string;
      sid?: string;
      tokenType: string;
    };
    try {
      payload = this.jwtService.verify<{
        sub: string;
        email: string;
        sid?: string;
        tokenType: string;
      }>(presentedToken, {
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('auth.refresh_expired');
    }

    if (payload.tokenType !== 'refresh' || payload.sub !== userId) {
      throw new UnauthorizedException('auth.refresh_expired');
    }

    const tokenKey = payload.sid
      ? this.refreshTokenKey(userId, payload.sid)
      : `refresh_token:${userId}`;
    const storedToken = await this.redisService.get(tokenKey);
    const previousKey = `${tokenKey}:prev`;
    const candidateTokens = [
      presentedToken,
      ...fallbackTokens.filter((token) => token && token !== presentedToken),
    ];

    if (!storedToken) {
      // Redis mất kết nối tạm thời: trả 503 để frontend giữ phiên và thử lại,
      // không trả 401 gây đăng xuất oan.
      if (this.redisService.isTemporarilyUnavailable?.()) {
        throw new ServiceUnavailableException('auth.session_store_unavailable');
      }
      throw new UnauthorizedException('auth.refresh_expired');
    }

    const exactMatchedToken = candidateTokens.find(
      (token) => token === storedToken,
    );
    const previousToken =
      !exactMatchedToken && payload.sid
        ? await this.redisService.get(previousKey)
        : null;
    // Token vừa được thay thế vẫn hợp lệ thêm ít phút: nhiều tab / nhiều request
    // refresh cùng lúc không làm nhau bị đăng xuất.
    const isRecentlyRotated =
      Boolean(!exactMatchedToken && payload.sid && previousToken) &&
      candidateTokens.includes(previousToken!);

    if (!exactMatchedToken && !isRecentlyRotated) {
      throw new UnauthorizedException('auth.refresh_expired');
    }

    const activePresentedToken = exactMatchedToken ?? presentedToken;

    // Kiểm tra trạng thái tài khoản trước khi xoay token; chỉ trả 401 khi
    // tài khoản thực sự không tồn tại hoặc bị khóa, lỗi DB tạm thời trả 503.
    let user: Awaited<ReturnType<AuthService['me']>>;
    try {
      user = await this.me(payload.sub);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      this.logger.warn(
        `Transient error loading user profile during token refresh for [${userId}]: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableException('auth.refresh_temporarily_failed');
    }

    if (user.status && user.status !== 'ACTIVE') {
      throw new UnauthorizedException('auth.account_inactive');
    }

    // Migrate a legacy single-session token without forcing the user out.
    const sessionId = payload.sid ?? randomBytes(24).toString('hex');
    let refreshToken: string;
    if (!payload.sid) {
      refreshToken = this.signRefreshToken(
        payload.sub,
        payload.email,
        sessionId,
      );
      await this.redisService.set(
        this.refreshTokenKey(userId, sessionId),
        refreshToken,
        REFRESH_TOKEN_TTL_SECONDS,
      );
      await this.redisService.del(tokenKey);
    } else if (isRecentlyRotated) {
      // Request đến sau trong cùng đợt: trả token mới nhất, không xoay thêm vòng nữa
      refreshToken = storedToken;
    } else {
      // Gia hạn trượt: còn dùng app thì phiên còn sống thêm 7 ngày
      refreshToken = this.signRefreshToken(
        payload.sub,
        payload.email,
        sessionId,
      );
      await this.redisService.set(
        previousKey,
        activePresentedToken,
        REFRESH_TOKEN_ROTATION_GRACE_SECONDS,
      );
      await this.redisService.set(
        tokenKey,
        refreshToken,
        REFRESH_TOKEN_TTL_SECONDS,
      );
    }

    const accessToken = this.signAccessToken(
      payload.sub,
      payload.email,
      sessionId,
    );
    return { accessToken, refreshToken, user };
  }

  async verifyOtp({ email: emailInput, otp }: VerifyOtpDto) {
    const email = this.normalizeEmail(emailInput);
    const key = `email_otp:${email}`;
    const attemptsKey = `email_otp_attempts:${email}`;
    const otpHash = await this.redisService.get(key);
    if (!otpHash) throw new BadRequestException('otp.expired_or_invalid');
    if (!(await bcrypt.compare(otp, otpHash))) {
      // Chặn dò OTP 6 số: sai quá MAX_OTP_ATTEMPTS lần thì huỷ mã, phải gửi mã mới
      const attempts = Number(await this.redisService.get(attemptsKey)) || 0;
      if (attempts + 1 >= MAX_OTP_ATTEMPTS) {
        await this.redisService.del(key);
        await this.redisService.del(attemptsKey);
        throw new BadRequestException('otp.too_many_attempts');
      }
      if (attempts === 0) {
        await this.redisService.set(attemptsKey, '1', OTP_TTL_SECONDS);
      } else {
        await this.redisService.incr(attemptsKey);
      }
      throw new BadRequestException('otp.incorrect');
    }

    await this.userService.markVerified(email);
    await this.redisService.del(key);
    await this.redisService.del(attemptsKey);
    const user = await this.userService.findByEmail(email);
    if (!user) throw new BadRequestException('user.not_found');
    await this.ensurePatientProfile(user.id);
    return {
      ...(await this.createSession(user)),
      message: 'otp.verified',
    };
  }

  async resendOtp(emailInput: string, locale: 'en' | 'vi' = 'vi') {
    const email = this.normalizeEmail(emailInput);
    const user = await this.userService.findByEmail(email);
    if (!user) return { message: 'otp.resent' };
    if (user.emailVerified) return { message: 'otp.already_verified' };

    await this.consumeOtpSendQuota(email);
    await this.issueEmailOtp(user.email, user.fullName, locale);
    return { message: 'otp.resent' };
  }

  private async issueEmailOtp(
    email: string,
    name: string,
    locale: 'en' | 'vi',
  ) {
    const otp = this.generateOtp();
    await this.redisService.set(
      `email_otp:${email}`,
      await bcrypt.hash(otp, 10),
      OTP_TTL_SECONDS,
    );
    // Mã mới thì đếm lại số lần nhập sai
    await this.redisService.del(`email_otp_attempts:${email}`);
    await this.mailQueue.add('send-otp', { name, email, otp, locale });
  }

  async forgotPassword(emailInput: string, locale: 'en' | 'vi' = 'vi') {
    const email = this.normalizeEmail(emailInput);
    const user = await this.userService.findByEmail(email);
    // Luôn trả cùng một kết quả để không làm lộ email đã đăng ký.
    if (!user) return { message: 'auth.reset_email_sent' };

    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await this.redisService.set(
      `password_reset:${tokenHash}`,
      user.id,
      RESET_TOKEN_TTL_SECONDS,
    );
    await this.mailQueue.add('send-password-reset', {
      name: user.fullName,
      email: user.email,
      token,
      locale,
    });
    return { message: 'auth.reset_email_sent' };
  }

  async resetPassword({ token, newPassword }: ResetPasswordDto) {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const key = `password_reset:${tokenHash}`;
    const userId = await this.redisService.getDel(key);
    if (!userId) throw new BadRequestException('auth.reset_token_invalid');

    await this.prismaService.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(newPassword, 10) },
    });
    await this.redisService.del(`refresh_token:${userId}`);
    await this.redisService.delByPrefix(`refresh_token:${userId}:`);
    return { message: 'auth.password_reset_success' };
  }

  private getGoogleAudiences(): string[] {
    const rawIds = [
      this.configService.get<string>('GOOGLE_CLIENT_ID'),
      this.configService.get<string>('GOOGLE_WEB_CLIENT_ID'),
      this.configService.get<string>('GOOGLE_ANDROID_CLIENT_ID'),
      this.configService.get<string>('GOOGLE_IOS_CLIENT_ID'),
      this.configService.get<string>('GOOGLE_MOBILE_CLIENT_ID'),
    ];

    const audiences = rawIds
      .map((id) => id?.trim().replace(/^["']|["']$/g, ''))
      .filter((id): id is string => Boolean(id));

    return Array.from(new Set(audiences));
  }

  /**
   * Xác minh OAuth2 access token. `userinfo` chỉ cho biết token còn hợp lệ, KHÔNG cho
   * biết token được cấp cho ứng dụng nào, nên phải kiểm tra `aud`/`azp` qua tokeninfo;
   * nếu không, access token của bất kỳ ứng dụng bên thứ ba nào cũng đăng nhập được.
   */
  private async fetchGoogleUserInfo(accessToken: string): Promise<{
    sub: string;
    email: string;
    email_verified?: boolean;
    name?: string;
  }> {
    const audiences = this.getGoogleAudiences();
    if (audiences.length === 0) {
      throw new Error('GOOGLE_*_CLIENT_ID is not configured');
    }
    const infoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
    );
    if (!infoRes.ok) {
      throw new Error(`Google tokeninfo status: ${infoRes.status}`);
    }
    const info = (await infoRes.json()) as {
      aud?: string;
      azp?: string;
      sub?: string;
      email?: string;
      email_verified?: string | boolean;
    };
    const issuedToUs = [info.aud, info.azp].some(
      (id) => !!id && audiences.includes(id),
    );
    if (!issuedToUs) {
      throw new Error('Google access token was issued to another client');
    }
    if (!info.email || !info.sub) {
      throw new Error('Google tokeninfo response missing email or sub');
    }

    // Tên hiển thị chỉ có ở userinfo; lỗi ở bước này không chặn đăng nhập
    let name: string | undefined;
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (res.ok) name = ((await res.json()) as { name?: string }).name;
    } catch {
      name = undefined;
    }

    return {
      sub: info.sub,
      email: info.email,
      email_verified:
        info.email_verified === true || info.email_verified === 'true',
      name,
    };
  }

  private async verifyGoogleToken(rawToken: string): Promise<{
    sub: string;
    email: string;
    email_verified?: boolean;
    name?: string;
  }> {
    const token = rawToken?.trim();
    if (!token) {
      throw new UnauthorizedException('auth.google_invalid_token');
    }

    // Nếu token là OAuth2 Access Token (bắt đầu bằng ya29.)
    if (token.startsWith('ya29.')) {
      try {
        return await this.fetchGoogleUserInfo(token);
      } catch (err: any) {
        this.logger.warn(
          `Google access_token verification failed: ${err?.message || err}`,
        );
        throw new UnauthorizedException('auth.google_invalid_token');
      }
    }

    // Token dạng JWT ID Token
    const audiences = this.getGoogleAudiences();
    if (audiences.length === 0) {
      // Không có audience thì verifyIdToken chấp nhận ID token của mọi ứng dụng
      this.logger.error('Google login is disabled: no GOOGLE_*_CLIENT_ID set');
      throw new UnauthorizedException('auth.google_invalid_token');
    }
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: token,
        audience: audiences,
      });
      const payload = ticket.getPayload();
      if (payload?.email && payload?.sub) {
        return {
          sub: payload.sub,
          email: payload.email,
          email_verified: payload.email_verified ?? false,
          name: payload.name,
        };
      }
    } catch (err: any) {
      this.logger.warn(
        `Google verifyIdToken failed: ${err?.message || err}. Attempting userinfo fallback...`,
      );
    }

    // Fallback thử endpoint userinfo
    try {
      return await this.fetchGoogleUserInfo(token);
    } catch (err: any) {
      this.logger.warn(
        `Google userinfo fallback failed: ${err?.message || err}`,
      );
      throw new UnauthorizedException('auth.google_invalid_token');
    }
  }

  async loginWithGoogle(rawToken: string) {
    const payload = await this.verifyGoogleToken(rawToken);
    if (!payload?.email) {
      throw new UnauthorizedException('auth.google_invalid_token');
    }
    // Không tạo/liên kết tài khoản theo một email mà Google chưa xác nhận là của người này
    if (payload.email_verified !== true) {
      throw new UnauthorizedException('auth.google_email_not_verified');
    }

    const email = this.normalizeEmail(payload.email);
    let user = await this.prismaService.user.findFirst({
      where: { OR: [{ googleId: payload.sub }, { email }] },
      include: {
        role: true,
      },
    });

    if (!user) {
      const role = await this.getPatientRole();
      user = await this.prismaService.user.create({
        data: {
          email,
          fullName: payload.name ?? email.split('@')[0],
          googleId: payload.sub,
          emailVerified: true,
          roleId: role.id,
        },
        include: {
          role: true,
        },
      });
    } else if (!user.googleId) {
      user = await this.prismaService.user.update({
        where: { id: user.id },
        data: {
          googleId: payload.sub,
          emailVerified: true,
        },
        include: {
          role: true,
        },
      });
    }

    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('auth.account_inactive');
    }

    // Đảm bảo mọi tài khoản bệnh nhân đăng nhập qua Google đều có PatientProfile
    const isPatient = user.role.code === 'PATIENT';
    if (isPatient) {
      await this.ensurePatientProfile(user.id);
    }

    return this.createSession(user);
  }
}
