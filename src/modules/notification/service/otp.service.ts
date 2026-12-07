import {
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt, createHash } from 'crypto';
import {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  NotificationType,
} from '@prisma/client-notification';
import { NotificationService } from './notification.service.js';
import { RedisService } from './redis.service.js';
import {
  OtpPurpose,
  ResendOtpDto,
  SendOtpDto,
  VerifyOtpDto,
} from '../dto/otp.dto.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { resolveOtpSecretSalt } from '../../auth/session/auth-secrets.config.js';

const VERIFY_OTP_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local data = cjson.decode(raw)
if data.otpHash ~= ARGV[1] then
  data.attempts = (data.attempts or 0) + 1
  if data.attempts >= 5 then
    redis.call('DEL', KEYS[1])
    redis.call('SET', KEYS[2], '1', 'EX', tonumber(ARGV[2]))
    return -1
  end
  local ttl = redis.call('TTL', KEYS[1])
  if ttl > 0 then redis.call('SET', KEYS[1], cjson.encode(data), 'EX', ttl) end
  return data.attempts
end
redis.call('DEL', KEYS[1], KEYS[3])
return 5
`;

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly notificationService: NotificationService,
  ) {}

  async sendOtp(dto: SendOtpDto) {
    const identifier = dto.identifier.trim().toLowerCase();
    const purpose = dto.purpose || OtpPurpose.REGISTRATION;
    const lockoutKey = `otp:lockout:${identifier}`;
    if (await this.redis.get(lockoutKey)) {
      const lockoutTtl = await this.redis.ttl(lockoutKey);
      throw new ForbiddenAppException(
        'Terlalu banyak percobaan gagal. Akun dibatasi sementara, silakan coba lagi beberapa saat.',
        ErrorCode.OTP_LOCKED,
        { remainingSeconds: lockoutTtl > 0 ? lockoutTtl : 900 },
      );
    }
    const cooldownTtl = await this.redis.ttl(`otp:cooldown:${identifier}`);
    if (cooldownTtl > 0) {
      throw new BadRequestAppException(
        `Mohon tunggu ${cooldownTtl} detik sebelum meminta kode OTP baru.`,
        ErrorCode.OTP_COOLDOWN_ACTIVE,
        { remainingSeconds: cooldownTtl },
      );
    }
    const hourlyKey = `otp:hourly:${identifier}`;
    const hourlyCount = await this.redis.get(hourlyKey);
    if (hourlyCount && Number(hourlyCount) >= 5) {
      const hourlyTtl = await this.redis.ttl(hourlyKey);
      throw new BadRequestAppException(
        'Batas maksimal permintaan OTP per jam (5 kali) telah tercapai. Silakan coba lagi nanti.',
        ErrorCode.OTP_HOURLY_LIMIT_EXCEEDED,
        { remainingSeconds: hourlyTtl > 0 ? hourlyTtl : 3600 },
      );
    }
    const otp = randomInt(100000, 1000000).toString();
    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const otpHash = createHash('sha256')
      .update(otp + salt)
      .digest('hex');
    const dataKey = `otp:data:${identifier}:${purpose}`;
    await this.redis.set(
      dataKey,
      JSON.stringify({ otpHash, attempts: 0, purpose, createdAt: Date.now() }),
      300,
    );
    await this.redis.set(`otp:cooldown:${identifier}`, '1', 60);
    if (!hourlyCount) await this.redis.set(hourlyKey, '1', 3600);
    else await this.redis.incr(hourlyKey);

    const context = this.getOtpContext(purpose, otp, 5);

    await this.notificationService.createAndDispatch({
      userId: 'unregistered',
      type: NotificationType.USER_EMAIL_VERIFICATION,
      category: NotificationCategory.SECURITY,
      priority: NotificationPriority.CRITICAL,
      channels: [NotificationChannel.EMAIL],
      idempotencyKey: `OTP_DISPATCH:${identifier}:${purpose}:${Date.now()}`,
      title: context.title,
      body: 'Kode verifikasi telah dikirim. Berlaku selama 5 menit.',
      templateData: {
        name: dto.name,
        firstName: dto.name ? dto.name.split(' ')[0] : 'Pengguna',
        email: identifier,
        otp,
        expiresInMinutes: 5,
        purpose,
        badgeLabel: context.badgeLabel,
        badgeClass: context.badgeClass,
        headerTitle: context.headerTitle,
        actionText: context.actionText,
        securityNote: context.securityNote,
        activityLabel: context.activityLabel,
        timestamp: new Date().toISOString(),
      },
      overrideEmail: identifier,
    });
    if (process.env.NODE_ENV !== 'production') {
      this.logger.log(`[DEV/PREVIEW OTP] Sent OTP for ${identifier} (${purpose}): ${otp}`);
    }

    let userMessage = `Kode OTP verifikasi telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    if (purpose === OtpPurpose.WITHDRAWAL) {
      userMessage = `Kode OTP otorisasi penarikan saldo telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    } else if (purpose === OtpPurpose.LOGIN_2FA) {
      userMessage = `Kode OTP verifikasi login (2FA) telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    } else if (purpose === OtpPurpose.PASSWORD_RESET) {
      userMessage = `Kode OTP reset kata sandi telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    } else if (purpose === OtpPurpose.PHONE_CHANGE) {
      userMessage = `Kode OTP perubahan nomor telepon telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    } else if (purpose === OtpPurpose.CRITICAL_OPERATION) {
      userMessage = `Kode OTP otorisasi keamanan telah dikirim ke email ${identifier}. Berlaku selama 5 menit.`;
    }

    return {
      success: true,
      identifier,
      devOtp: process.env.NODE_ENV !== 'production' ? otp : undefined,
      message: userMessage,
    };
  }

  public getOtpContext(purpose: OtpPurpose | string, otp: string, expiresInMinutes = 5) {
    const p = String(purpose || OtpPurpose.REGISTRATION).toUpperCase();
    switch (p) {
      case OtpPurpose.LOGIN_2FA:
        return {
          title: 'Verifikasi Masuk Akun (2FA)',
          body: `Kode OTP verifikasi masuk akun Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Keamanan Akun • 2FA',
          badgeClass: 'badge-warning',
          headerTitle: 'Verifikasi Masuk Akun 🔐',
          actionText: 'kami mendeteksi permintaan masuk (login) ke akun Larisin Anda. Gunakan kode verifikasi (OTP) di bawah ini untuk melanjutkan proses login:',
          securityNote: 'Waspada! Larisin tidak pernah meminta kode OTP. Jika Anda tidak merasa melakukan percobaan masuk akun, segera amankan akun dan ubah kata sandi Anda.',
          activityLabel: 'Verifikasi Masuk Akun (2FA)',
        };
      case OtpPurpose.PASSWORD_RESET:
        return {
          title: 'Verifikasi Reset Kata Sandi',
          body: `Kode OTP reset kata sandi Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Reset Kata Sandi',
          badgeClass: 'badge-danger',
          headerTitle: 'Verifikasi Reset Kata Sandi 🔑',
          actionText: 'kami menerima permintaan untuk mengatur ulang kata sandi akun Larisin Anda. Gunakan kode verifikasi (OTP) di bawah ini untuk membuat kata sandi baru:',
          securityNote: 'PENTING: Jangan berikan kode ini kepada siapa pun! Jika Anda tidak meminta reset kata sandi, akun Anda mungkin dalam bahaya. Segera hubungi Pusat Bantuan.',
          activityLabel: 'Reset Kata Sandi Akun',
        };
      case OtpPurpose.WITHDRAWAL:
        return {
          title: 'Otorisasi Penarikan Saldo Dompet',
          body: `Kode OTP konfirmasi penarikan saldo dompet toko Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Penarikan Saldo Toko',
          badgeClass: 'badge-success',
          headerTitle: 'Konfirmasi Penarikan Saldo Dompet 💰',
          actionText: 'permintaan penarikan saldo dompet toko Anda sedang diproses. Gunakan kode verifikasi (OTP) di bawah ini untuk mengonfirmasi dan melanjutkan transfer dana ke rekening bank Anda:',
          securityNote: 'PERINGATAN FINANSIAL: Pastikan rekening bank tujuan telah sesuai. Jangan pernah memberikan kode OTP ini kepada siapapun demi keamanan saldo toko Anda.',
          activityLabel: 'Otorisasi Penarikan Saldo Toko',
        };
      case OtpPurpose.PHONE_CHANGE:
        return {
          title: 'Verifikasi Perubahan Nomor Telepon',
          body: `Kode OTP verifikasi perubahan nomor telepon Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Perubahan Akun',
          badgeClass: 'badge-warning',
          headerTitle: 'Verifikasi Perubahan Data Akun 📱',
          actionText: 'ada permintaan untuk mengubah nomor telepon pada akun Larisin Anda. Gunakan kode verifikasi (OTP) di bawah ini untuk mengonfirmasi perubahan data tersebut:',
          securityNote: 'Jika Anda tidak melakukan permintaan perubahan nomor telepon ini, segera hubungi Pusat Bantuan Larisin untuk melindungi akun Anda.',
          activityLabel: 'Perubahan Nomor Telepon',
        };
      case OtpPurpose.CRITICAL_OPERATION:
        return {
          title: 'Otorisasi Keamanan Akun (Step-Up OTP)',
          body: `Kode OTP otorisasi keamanan akun Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Keamanan Akun • Step-Up',
          badgeClass: 'badge-danger',
          headerTitle: 'Otorisasi Tindakan Sensitif 🛡️',
          actionText: 'ada permintaan perubahan pengaturan keamanan sensitif pada akun Larisin Anda. Gunakan kode verifikasi (OTP) di bawah ini untuk mengonfirmasi tindakan tersebut:',
          securityNote: 'PENTING: Jangan berikan kode ini kepada siapa pun! Jika Anda tidak melakukan tindakan ini, segera amankan akun Anda.',
          activityLabel: 'Otorisasi Keamanan (Step-Up)',
        };
      case OtpPurpose.REGISTRATION:
      default:
        return {
          title: 'Verifikasi Pendaftaran Akun',
          body: `Kode OTP verifikasi akun baru Anda adalah ${otp}. Berlaku selama ${expiresInMinutes} menit.`,
          badgeLabel: 'Pendaftaran Akun',
          badgeClass: 'badge-info',
          headerTitle: 'Verifikasi Pendaftaran Akun 🛡️',
          actionText: 'terima kasih telah mendaftar di Larisin. Gunakan kode verifikasi (OTP) di bawah ini untuk menyelesaikan pendaftaran dan mengaktifkan akun Anda:',
          securityNote: 'Jika Anda tidak merasa melakukan pendaftaran akun di Larisin, abaikan email ini dengan aman.',
          activityLabel: 'Pendaftaran Akun Baru',
        };
    }
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const identifier = dto.identifier.trim().toLowerCase();
    const purpose = dto.purpose || OtpPurpose.REGISTRATION;
    const lockoutKey = `otp:lockout:${identifier}`;
    if (await this.redis.get(lockoutKey)) {
      const lockoutTtl = await this.redis.ttl(lockoutKey);
      throw new ForbiddenAppException(
        'Percobaan verifikasi terblokir sementara karena terlalu banyak kegagalan. Silakan coba lagi nanti.',
        ErrorCode.OTP_LOCKED,
        { remainingSeconds: lockoutTtl > 0 ? lockoutTtl : 900 },
      );
    }
    const dataKey = `otp:data:${identifier}:${purpose}`;
    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const computedHash = createHash('sha256')
      .update(dto.otp + salt)
      .digest('hex');
    const verifyResult = Number(
      await this.redis.getClient().eval(
        VERIFY_OTP_SCRIPT,
        3,
        dataKey,
        lockoutKey,
        `otp:cooldown:${identifier}`,
        computedHash,
        '900',
      ),
    );
    if (verifyResult === 0) {
      throw new BadRequestAppException(
        'Kode OTP tidak valid atau telah kedaluwarsa. Silakan minta kode baru.',
        ErrorCode.OTP_EXPIRED_OR_NOT_FOUND,
      );
    }
    if (verifyResult !== 5) {
      if (verifyResult === -1) {
        throw new BadRequestAppException(
          'Kode OTP salah. Batas maksimal 5 percobaan terlampaui. Kode OTP dibatalkan demi keamanan.',
          ErrorCode.OTP_MAX_ATTEMPTS_EXCEEDED,
          { remainingAttempts: 0, lockoutSeconds: 900 },
        );
      }
      const remainingAttempts = 5 - verifyResult;
      throw new BadRequestAppException(
        `Kode OTP tidak sesuai. Sisa kesempatan mencoba: ${remainingAttempts} kali.`,
        ErrorCode.OTP_INVALID_CODE,
        { remainingAttempts },
      );
    }
    return {
      success: true,
      isValid: true,
      identifier,
      message: 'Kode OTP berhasil diverifikasi.',
    };
  }

  async resendOtp(dto: ResendOtpDto) {
    const identifier = dto.identifier.trim().toLowerCase();
    const purpose = dto.purpose || OtpPurpose.REGISTRATION;
    // Security Fix (Prevent Self-DoS): sendOtp checks lockout, cooldown (60s), and hourly limit (5/hr)
    // BEFORE overwriting `otp:data:${identifier}:${purpose}` with a new hash and 300s TTL.
    // Do NOT delete `otp:data` before cooldown/rate-limit checks pass!
    return this.sendOtp({ identifier, purpose, channel: dto.channel });
  }
}
