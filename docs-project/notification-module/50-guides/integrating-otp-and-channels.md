---
title: Panduan Integrasi OTP, Refactor NOTIFICATION_CONTRACT & Aktivasi Channel
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/dto/otp.dto.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/auth/auth.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
---

# Panduan Integrasi OTP, Refactor `NOTIFICATION_CONTRACT` & Aktivasi Channel

Panduan ini mencakup tiga kebutuhan integrasi paling umum bagi backend engineer:

1. Cara modul lain mengintegrasikan **`OtpService` secara aman hari ini** (tanpa menelan `ErrorCode`).
2. Blueprint refactor memperkenalkan **`NOTIFICATION_CONTRACT` / `INotificationContract`** untuk memutus siklus `forwardRef` dengan `AuthModule`.
3. Resep konkret **mengaktifkan `firebase-admin` di `PushService`** dan **menambahkan retry worker (`@Cron` / Redis lock)** untuk delivery `FAILED`.

---

## 1. Mengintegrasikan `OtpService` dari Modul Lain (Pola Aktif Saat Ini)

Saat ini `NotificationModule` mengekspor `OtpService` secara langsung (`notification.module.ts:32`). Pola yang sudah berjalan di produksi digunakan oleh `AuthModule` (`AuthService`, `OtpAuthService`, `PasswordAuthService`, `RegisterService`) dan `VendorModule` (`BankAccountService`, `WithdrawalService`).

### Langkah A — Import `NotificationModule` di Modul Pemanggil

```ts
// Contoh: src/modules/vendor/vendor.module.ts
import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module.js';

@Module({
  imports: [NotificationModule],
  // ...
})
export class VendorModule {}
```

> [!WARNING] Jangan Import `NotificationModule` Hanya untuk `RedisService`
> `RedisService` sudah bersifat `@Global()` melalui `RedisModule` (`src/core/infrastructure/redis/redis.module.ts`). Mengimpor `NotificationModule` hanya untuk Redis adalah anti-pattern dan tidak perlu dilakukan.

### Langkah B — Suntikkan `OtpService` & Biarkan `AppException` Mengalir Utuh

```ts
import { Injectable } from '@nestjs/common';
import { OtpService } from '../../notification/service/otp.service.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';

@Injectable()
export class SensitiveActionService {
  constructor(private readonly otpService: OtpService) {}

  async requestOtp(userEmail: string, userName?: string) {
    // JANGAN tangkap dan bungkus ulang dengan BadRequestException generik!
    // Biarkan OTP_LOCKED (403), OTP_COOLDOWN_ACTIVE (400), OTP_HOURLY_LIMIT_EXCEEDED (400)
    // mengalir utuh ke GlobalExceptionFilter beserta error.details (remainingSeconds).
    return this.otpService.sendOtp({
      identifier: userEmail,
      purpose: OtpPurpose.CRITICAL_OPERATION,
      name: userName,
    });
  }

  async confirmWithOtp(userEmail: string, otpCode: string) {
    // Jika kode salah/expired/locked, verifyOtp() langsung melempar AppException ber-ErrorCode spesifik.
    await this.otpService.verifyOtp({
      identifier: userEmail,
      otp: otpCode,
      purpose: OtpPurpose.CRITICAL_OPERATION,
    });

    // Lanjutkan eksekusi bisnis hanya setelah verifyOtp() sukses (single-use)
    return { confirmed: true };
  }
}
```

### Aturan Wajib Saat Memanggil `OtpService`

- **Pilih `OtpPurpose` yang tepat**: Jangan mencampur `REGISTRATION` dengan `WITHDRAWAL` atau `CRITICAL_OPERATION`, karena key Redis `otp:data:{email}:{purpose}` dipisah per `purpose` agar OTP pendaftaran tidak bisa disalahgunakan untuk otorisasi penarikan dana.
- **Jangan menelan `ErrorCode`**: Frontend bergantung pada `error.code` (`OTP_COOLDOWN_ACTIVE`, `OTP_INVALID_CODE`, `OTP_MAX_ATTEMPTS_EXCEEDED`, `OTP_LOCKED`) dan `error.details` (`remainingSeconds`, `remainingAttempts`, `lockoutSeconds`) untuk merender hitung mundur dan sisa percobaan.

---

## 2. Blueprint Refactor: Memperkenalkan `NOTIFICATION_CONTRACT`

Untuk menyelaraskan Notification Module dengan standar modul lain (`USER_CONTRACT`, `VENDOR_CONTRACT`, `ORDER_CONTRACT`) sekaligus memutus siklus `forwardRef(() => AuthModule)`:

```mermaid
flowchart LR
    AUTH["AuthModule"] -->|"Inject NOTIFICATION_CONTRACT"| CONTRACT["core/contracts/notification.contract.ts"]
    VENDOR["VendorModule"] -->|"Inject NOTIFICATION_CONTRACT"| CONTRACT
    NOTIF["NotificationModule"] -.->|"Provides NotificationContractImpl"| CONTRACT
    CORE_AUTH["SharedCoreAuthModule<br/>(JwtAuthGuard + InternalAuthGuard)"] --> AUTH
    CORE_AUTH --> NOTIF
```

### Langkah 1 — Definisikan Kontrak di `src/core/contracts/notification.contract.ts`

```ts
import type { OtpPurpose } from '../../modules/notification/dto/otp.dto.js';

export const NOTIFICATION_CONTRACT = Symbol('NOTIFICATION_CONTRACT');

export interface SendOtpInput {
  identifier: string;
  purpose?: OtpPurpose;
  name?: string;
}

export interface VerifyOtpInput {
  identifier: string;
  otp: string;
  purpose?: OtpPurpose;
}

export interface INotificationContract {
  sendOtp(input: SendOtpInput): Promise<{
    success: boolean;
    identifier: string;
    devOtp?: string;
    message: string;
  }>;
  verifyOtp(input: VerifyOtpInput): Promise<{
    success: boolean;
    isValid: boolean;
    identifier: string;
    message: string;
  }>;
  resendOtp(input: SendOtpInput): Promise<{
    success: boolean;
    identifier: string;
    devOtp?: string;
    message: string;
  }>;
}
```

### Langkah 2 — Implementasikan Adapter & Ekspor Token di `NotificationModule`

```ts
// src/modules/notification/contract/notification-contract.impl.ts
import { Injectable } from '@nestjs/common';
import type { INotificationContract, SendOtpInput, VerifyOtpInput } from '../../../core/contracts/notification.contract.js';
import { OtpService } from '../service/otp.service.js';

@Injectable()
export class NotificationContractImpl implements INotificationContract {
  constructor(private readonly otpService: OtpService) {}

  sendOtp(input: SendOtpInput) {
    return this.otpService.sendOtp(input);
  }
  verifyOtp(input: VerifyOtpInput) {
    return this.otpService.verifyOtp(input);
  }
  resendOtp(input: SendOtpInput) {
    return this.otpService.resendOtp(input);
  }
}
```

### Langkah 3 — Putus `forwardRef` dengan Memisahkan Guard Auth

Ekstrak `JwtAuthGuard` dan `InternalAuthGuard` ke modul infrastruktur bersama (misalnya `CoreAuthGuardModule`) yang tidak bergantung pada `OtpService`. Setelah itu:

- `NotificationModule` mengimpor `CoreAuthGuardModule` (menghapus `forwardRef(() => AuthModule)`).
- `AuthModule` dan `VendorModule` menyuntikkan `@Inject(NOTIFICATION_CONTRACT) private readonly notificationContract: INotificationContract`.

Lihat keputusan arsitektur terkait di [ADR-0001](../90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md).

---

## 3. Resep Mengaktifkan `firebase-admin` di `PushService`

Pada kode aktual (`src/modules/notification/service/channels/push/push.service.ts:9-10,30-31`), `firebase-admin` tidak pernah memanggil `initializeApp()`, dan saat `this.messaging === null`, method `send()` mengembalikan `{ sent: tokens.length, failed: 0 }` (false positive!).

### Variabel Lingkungan Baru (Tambahkan ke `.env` & Secret Manager)

```bash
FIREBASE_PROJECT_ID="larisin-prod-xxxxx"
FIREBASE_CLIENT_EMAIL="firebase-adminsdk-xxx@larisin-prod-xxxxx.iam.gserviceaccount.com"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEv...\n-----END PRIVATE KEY-----\n"
```

### Implementasi `PushService` dengan `OnModuleInit`

```ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, Messaging } from 'firebase-admin/messaging';
import { DeviceService } from '../../device.service.js';

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private messaging: Messaging | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly deviceService: DeviceService,
  ) {}

  onModuleInit(): void {
    const projectId = this.config.get<string>('FIREBASE_PROJECT_ID');
    const clientEmail = this.config.get<string>('FIREBASE_CLIENT_EMAIL');
    const rawPrivateKey = this.config.get<string>('FIREBASE_PRIVATE_KEY');

    if (!projectId || !clientEmail || !rawPrivateKey) {
      this.logger.warn(
        'Firebase credentials incomplete; Push notifications disabled (will return SKIPPED).',
      );
      return;
    }

    if (getApps().length === 0) {
      initializeApp({
        credential: cert({
          projectId,
          clientEmail,
          privateKey: rawPrivateKey.replace(/\\n/g, '\n'),
        }),
      });
    }

    this.messaging = getMessaging();
    this.logger.log('Firebase Admin Messaging initialized successfully.');
  }

  async send(options: {
    userId: string;
    title: string;
    body: string;
    imageUrl?: string;
    data?: Record<string, string>;
  }) {
    const tokens = await this.deviceService.getActiveTokens(options.userId);
    if (tokens.length === 0 || !this.messaging) {
      // PERBAIKAN PENTING: Jangan kembalikan sent: tokens.length ketika messaging === null!
      return { sent: 0, failed: 0, invalidTokens: [] as string[] };
    }

    // Pastikan seluruh nilai data FCM bertipe string (syarat wajib FCM SDK)
    const stringData: Record<string, string> = {
      clickAction: 'FLUTTER_NOTIFICATION_CLICK',
    };
    if (options.data) {
      for (const [k, v] of Object.entries(options.data)) {
        if (v !== undefined && v !== null) {
          stringData[k] = typeof v === 'string' ? v : JSON.stringify(v);
        }
      }
    }

    const response = await this.messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: options.title,
        body: options.body,
        imageUrl: options.imageUrl,
      },
      data: stringData,
    });

    const invalidTokens: string[] = [];
    let sent = 0;
    response.responses.forEach((result, index) => {
      if (result.success) sent++;
      else if (
        result.error?.code === 'messaging/registration-token-not-registered' ||
        result.error?.code === 'messaging/invalid-registration-token'
      ) {
        invalidTokens.push(tokens[index]);
      }
    });

    if (invalidTokens.length > 0) {
      await this.deviceService.removeInvalidTokens(invalidTokens);
    }
    return { sent, failed: response.responses.length - sent, invalidTokens };
  }
}
```

---

## 4. Resep Menambahkan Retry Worker (`@Cron` + Redis Distributed Lock)

Paket `@nestjs/schedule` (`^6.1.3`) sudah terpasang di `package.json`, dan `ChannelDispatcherService.retryDelivery()` (`channel-dispatcher.service.ts:146-161`) sudah tersedia namun belum dipanggil oleh worker mana pun.

Untuk mencegah pemrosesan ganda saat berjalan di banyak replica, gunakan kunci Redis atomik `SET key value EX 55 NX`:

```ts
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DeliveryStatus } from '@prisma/client-notification';
import { NotificationPrismaService } from '../repository/notification-prisma.service.js';
import { ChannelDispatcherService } from './channel-dispatcher.service.js';
import { RedisService } from './redis.service.js';

@Injectable()
export class NotificationRetryScheduler {
  private readonly logger = new Logger(NotificationRetryScheduler.name);

  constructor(
    private readonly prisma: NotificationPrismaService,
    private readonly dispatcher: ChannelDispatcherService,
    private readonly redis: RedisService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async sweepFailedDeliveries(): Promise<void> {
    const lockKey = 'lock:notif:retry-sweep';
    const acquired = await this.redis
      .getClient()
      .set(lockKey, '1', 'EX', 55, 'NX');
    if (acquired !== 'OK') return;

    try {
      const dueDeliveries = await this.prisma.notificationDelivery.findMany({
        where: {
          status: DeliveryStatus.FAILED,
          nextRetryAt: { lte: new Date() },
        },
        take: 50,
        orderBy: { nextRetryAt: 'asc' },
      });

      for (const delivery of dueDeliveries) {
        await this.dispatcher.retryDelivery(delivery);
      }
    } catch (error) {
      this.logger.error(
        `Retry sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
```

> [!NOTE] Pertimbangan Skala Besar (BullMQ)
> Untuk volume email tinggi (> 10.000 pengiriman/jam) atau kebutuhan *graceful restart* tanpa kehilangan job `setImmediate()`, pertimbangkan memigrasikan `ChannelDispatcherService.dispatch()` ke antrean durable **BullMQ** di atas Redis (lihat [ADR-0005](../90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md)).

---

## Dokumen Terkait

- [Internal DI & Domain Events](../30-api-reference/internal-di-and-events.md)
- [ADR-0001 Direct OtpService DI & Missing Notification Contract](../90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md)
- [ADR-0005 In-Process setImmediate Dispatch & DLQ Readiness](../90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md)
- [Integrasi Mobile & Push Notification](../60-frontend-integration/mobile-notification-and-push-integration.md)
