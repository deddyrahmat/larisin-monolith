---
title: Panduan Pengujian Otomatis (Unit Testing & QA Matrix) Notification Module
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - package.json
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
---

# Panduan Pengujian Otomatis (Unit Testing & QA Matrix) Notification Module

Dokumen ini menjelaskan kondisi pengujian saat ini, menyediakan **2 template unit test siap jalan** berbasis `node:test` (`npx tsx --test`), serta menyajikan **16-case QA Verification Matrix** menyeluruh untuk seluruh fitur **Notification Module**.

> [!WARNING] Implementation Note
> **Status Test Coverage Saat Ini = 0 File `*.spec.ts`**:
> Berdasarkan verifikasi langsung di `src/modules/notification/`, saat ini terdapat **0 file unit/integration test** untuk Notification Module. Larisin Monolith **tidak menggunakan Jest** — seluruh test dijalankan dengan Node.js native test runner (`node:test` + `node:assert/strict`) melalui `tsx`.

---

## 1. Perintah Menjalankan Test & Static Checks

Jalankan dari direktori root `larisin-monolith/`:

### Windows PowerShell

```powershell
# Jalankan unit test Notification Module (setelah file .spec.ts dibuat)
npx.cmd tsx --test `
  src/modules/notification/service/otp.service.spec.ts `
  src/modules/notification/service/notification.service.spec.ts

# Verifikasi TypeScript & Oxlint
pnpm run typecheck
pnpm run lint
```

### Bash / macOS / Linux

```bash
# Jalankan unit test Notification Module
npx tsx --test \
  src/modules/notification/service/otp.service.spec.ts \
  src/modules/notification/service/notification.service.spec.ts

# Verifikasi TypeScript & Oxlint
pnpm run typecheck
pnpm run lint
```

---

## 2. Template Unit Test 1 — `OtpService` Security Engine

Simpan sebagai `src/modules/notification/service/otp.service.spec.ts`. Pola ini menyuntikkan mock in-memory untuk `RedisService`, `ConfigService`, dan `NotificationService` tanpa mem-boot NestJS container sehingga berjalan dalam milidetik.

Cakupan pengujian:

- CSPRNG 6 digit + penyimpanan `SHA-256(otp + salt)` (bukan plaintext di Redis) + `timingSafeEqual`.
- Cooldown 60 detik (`400 OTP_COOLDOWN_ACTIVE`).
- Batas 5 permintaan per jam (`400 OTP_HOURLY_LIMIT_EXCEEDED`).
- 5 percobaan salah → `400 OTP_MAX_ATTEMPTS_EXCEEDED` + lockout 900 detik → `403 OTP_LOCKED`.
- Proteksi anti Self-DoS pada `resendOtp()` (OTP aktif tidak terhapus bila masih cooldown).

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { OtpService } from './otp.service.js';
import { OtpPurpose } from '../dto/otp.dto.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

function createFakeRedis() {
  const store = new Map<string, { value: string; ttl: number }>();
  return {
    store,
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async set(key: string, value: string, ttlSeconds = 0) {
      store.set(key, { value, ttl: ttlSeconds });
    },
    async del(key: string) {
      store.delete(key);
    },
    async ttl(key: string) {
      return store.get(key)?.ttl ?? -2;
    },
    async incr(key: string) {
      const current = Number(store.get(key)?.value ?? '0') + 1;
      const ttl = store.get(key)?.ttl ?? 3600;
      store.set(key, { value: String(current), ttl });
      return current;
    },
  };
}

function createHarness() {
  const redis = createFakeRedis();
  const dispatched: any[] = [];
  const config = {
    get: (key: string) =>
      key === 'OTP_SECRET_SALT' ? 'unit-test-otp-salt-32-characters-ok' : undefined,
  } as any;
  const notificationService = {
    createAndDispatch: async (payload: any) => {
      dispatched.push(payload);
    },
  } as any;

  const service = new OtpService(redis as any, config, notificationService);
  return { service, redis, dispatched };
}

void describe('OtpService Security Engine', () => {
  void it('menyimpan SHA-256(otp + salt) di Redis & berhasil verifikasi single-use', async () => {
    const { service, redis, dispatched } = createHarness();

    const sendRes = await service.sendOtp({
      identifier: 'User@Example.COM ',
      purpose: OtpPurpose.REGISTRATION,
      name: 'Budi Santoso',
    });

    assert.equal(sendRes.success, true);
    assert.equal(sendRes.identifier, 'user@example.com');
    assert.equal(dispatched.length, 1);

    const sentOtp: string = dispatched[0].templateData.otp;
    assert.match(sentOtp, /^[0-9]{6}$/);

    // Pastikan Redis menyimpan hash, bukan plaintext OTP
    const rawStored = await redis.get('otp:data:user@example.com:REGISTRATION');
    assert.ok(rawStored);
    assert.equal(rawStored.includes(sentOtp), false);

    const expectedHash = createHash('sha256')
      .update(sentOtp + 'unit-test-otp-salt-32-characters-ok')
      .digest('hex');
    assert.equal(JSON.parse(rawStored).otpHash, expectedHash);

    // Verifikasi sukses dan menghapus key (single-use)
    const verifyRes = await service.verifyOtp({
      identifier: 'user@example.com',
      otp: sentOtp,
      purpose: OtpPurpose.REGISTRATION,
    });
    assert.equal(verifyRes.isValid, true);
    assert.equal(await redis.get('otp:data:user@example.com:REGISTRATION'), null);
  });

  void it('menolak sendOtp kedua dalam masa cooldown 60 detik (OTP_COOLDOWN_ACTIVE)', async () => {
    const { service } = createHarness();
    await service.sendOtp({ identifier: 'cooldown@example.com', purpose: OtpPurpose.LOGIN_2FA });

    await assert.rejects(
      () => service.sendOtp({ identifier: 'cooldown@example.com', purpose: OtpPurpose.LOGIN_2FA }),
      (err: any) => {
        const res = err.getResponse?.();
        assert.equal(err.getStatus?.(), 400);
        assert.equal(res?.error ?? res?.code, ErrorCode.OTP_COOLDOWN_ACTIVE);
        assert.equal(res?.details?.remainingSeconds, 60);
        return true;
      },
    );
  });

  void it('menolak permintaan ke-6 dalam 1 jam (OTP_HOURLY_LIMIT_EXCEEDED)', async () => {
    const { service, redis } = createHarness();
    await redis.set('otp:hourly:limit@example.com', '5', 1800);

    await assert.rejects(
      () => service.sendOtp({ identifier: 'limit@example.com', purpose: OtpPurpose.WITHDRAWAL }),
      (err: any) => {
        const res = err.getResponse?.();
        assert.equal(err.getStatus?.(), 400);
        assert.equal(res?.error ?? res?.code, ErrorCode.OTP_HOURLY_LIMIT_EXCEEDED);
        assert.equal(res?.details?.remainingSeconds, 1800);
        return true;
      },
    );
  });

  void it('memasang lockout 900s setelah 5 kali salah (400 lalu 403 OTP_LOCKED)', async () => {
    const { service, dispatched } = createHarness();
    await service.sendOtp({ identifier: 'brute@example.com', purpose: OtpPurpose.PASSWORD_RESET });
    const realOtp = dispatched[0].templateData.otp;
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';

    // Percobaan salah ke-1 s.d. ke-4 → OTP_INVALID_CODE
    for (let i = 1; i <= 4; i++) {
      await assert.rejects(
        () =>
          service.verifyOtp({
            identifier: 'brute@example.com',
            otp: wrongOtp,
            purpose: OtpPurpose.PASSWORD_RESET,
          }),
        (err: any) => {
          const res = err.getResponse?.();
          assert.equal(err.getStatus?.(), 400);
          assert.equal(res?.error ?? res?.code, ErrorCode.OTP_INVALID_CODE);
          assert.equal(res?.details?.remainingAttempts, 5 - i);
          return true;
        },
      );
    }

    // Percobaan salah ke-5 → OTP_MAX_ATTEMPTS_EXCEEDED (400) + lockout 900s
    await assert.rejects(
      () =>
        service.verifyOtp({
          identifier: 'brute@example.com',
          otp: wrongOtp,
          purpose: OtpPurpose.PASSWORD_RESET,
        }),
      (err: any) => {
        const res = err.getResponse?.();
        assert.equal(err.getStatus?.(), 400);
        assert.equal(res?.error ?? res?.code, ErrorCode.OTP_MAX_ATTEMPTS_EXCEEDED);
        assert.equal(res?.details?.lockoutSeconds, 900);
        return true;
      },
    );

    // Percobaan berikutnya → 403 OTP_LOCKED
    await assert.rejects(
      () =>
        service.verifyOtp({
          identifier: 'brute@example.com',
          otp: realOtp,
          purpose: OtpPurpose.PASSWORD_RESET,
        }),
      (err: any) => {
        const res = err.getResponse?.();
        assert.equal(err.getStatus?.(), 403);
        assert.equal(res?.error ?? res?.code, ErrorCode.OTP_LOCKED);
        return true;
      },
    );
  });

  void it('mencegah Self-DoS pada resendOtp saat cooldown aktif (OTP lama tetap valid)', async () => {
    const { service, dispatched } = createHarness();
    await service.sendOtp({ identifier: 'selfdos@example.com', purpose: OtpPurpose.REGISTRATION });
    const originalOtp = dispatched[0].templateData.otp;

    // Resend saat cooldown aktif harus ditolak
    await assert.rejects(() =>
      service.resendOtp({ identifier: 'selfdos@example.com', purpose: OtpPurpose.REGISTRATION }),
    );

    // OTP lama tetap harus bisa diverifikasi!
    const verified = await service.verifyOtp({
      identifier: 'selfdos@example.com',
      otp: originalOtp,
      purpose: OtpPurpose.REGISTRATION,
    });
    assert.equal(verified.isValid, true);
  });
});
```

---

## 3. Template Unit Test 2 — `NotificationService` & `NotificationListener`

Simpan sebagai `src/modules/notification/service/notification.service.spec.ts`. Menguji deduplikasi idempotency, filter preferensi (`SECURITY` menembus `isMuted`, `MARKETING` terblokir), serta validasi keamanan email pada listener.

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NotificationCategory,
  NotificationChannel,
  NotificationType,
} from '@prisma/client-notification';
import { NotificationService } from './notification.service.js';
import { NotificationListener } from './notification.listener.js';

void describe('NotificationService & NotificationListener', () => {
  void it('mencegah pengiriman duplikat bila idempotencyKey sudah ada di Redis', async () => {
    const redisStore = new Map<string, string>([
      ['notif:idempotency:ORDER_CREATED:ord_001', 'processing'],
    ]);
    let dbCreateCount = 0;

    const prisma = {
      notification: {
        create: async () => {
          dbCreateCount += 1;
          return { id: 'notif_1' };
        },
      },
    } as any;
    const dispatcher = { dispatch: async () => undefined } as any;
    const redis = {
      get: async (k: string) => redisStore.get(k) ?? null,
      set: async (k: string, v: string) => {
        redisStore.set(k, v);
      },
    } as any;

    const service = new NotificationService(prisma, dispatcher, redis);
    await service.createAndDispatch({
      userId: 'usr_1',
      type: NotificationType.ORDER_CREATED,
      category: NotificationCategory.TRANSACTIONAL,
      channels: [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      idempotencyKey: 'ORDER_CREATED:ord_001',
      title: 'Pesanan Dibuat',
      body: 'Pesanan #ord_001 berhasil dibuat',
    });

    assert.equal(dbCreateCount, 0);
  });

  void it('memblokir MARKETING saat isMuted=true tetapi tetap meloloskan SECURITY', async () => {
    const dispatchedCalls: any[] = [];
    const redisStore = new Map<string, string>();
    const prisma = {
      userNotificationPreference: {
        upsert: async () => ({
          userId: 'usr_muted',
          isMuted: true,
          mutedUntil: new Date(Date.now() + 3600_000),
          emailMarketing: true,
          emailSecurity: true,
        }),
      },
      notification: {
        create: async ({ data }: any) => ({ id: `n_${dispatchedCalls.length + 1}`, ...data }),
      },
    } as any;
    const dispatcher = {
      dispatch: async (...args: any[]) => {
        dispatchedCalls.push(args);
      },
    } as any;
    const redis = {
      get: async (k: string) => redisStore.get(k) ?? null,
      set: async (k: string, v: string) => {
        redisStore.set(k, v);
      },
    } as any;

    const service = new NotificationService(prisma, dispatcher, redis);

    // 1. MARKETING saat muted → tidak boleh terkirim
    await service.createAndDispatch({
      userId: 'usr_muted',
      type: NotificationType.SYSTEM_ANNOUNCEMENT,
      category: NotificationCategory.MARKETING,
      channels: [NotificationChannel.EMAIL],
      idempotencyKey: 'MKT:1',
      title: 'Promo',
      body: 'Diskon 50%',
    });
    assert.equal(dispatchedCalls.length, 0);

    // 2. SECURITY saat muted → tetap wajib terkirim
    await service.createAndDispatch({
      userId: 'usr_muted',
      type: NotificationType.USER_SECURITY_ALERT,
      category: NotificationCategory.SECURITY,
      channels: [NotificationChannel.EMAIL],
      idempotencyKey: 'SEC:1',
      title: 'Alert',
      body: 'Login baru terdeteksi',
    });
    assert.equal(dispatchedCalls.length, 1);
  });

  void it('NotificationListener meneruskan user.registered ke NotificationService dengan email benar', async () => {
    const captured: any[] = [];
    const mockNotifService = {
      createAndDispatch: async (payload: any) => {
        captured.push(payload);
      },
    } as any;

    const listener = new NotificationListener(mockNotifService);
    await listener.handleUserRegistered({
      userId: 'usr_new_1',
      email: 'ani@example.com',
      firstName: 'Ani',
      timestamp: '2026-11-27T00:00:00.000Z',
    });

    assert.equal(captured.length, 1);
    assert.equal(captured[0].userId, 'usr_new_1');
    assert.equal(captured[0].overrideEmail, 'ani@example.com');
    assert.equal(captured[0].idempotencyKey, 'USER_WELCOME:usr_new_1');
  });
});
```

---

## 4. Matriks Verifikasi QA (16 Test Case)

| No | Area | Skenario Pengujian | Input / Kondisi | Ekspektasi Hasil |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Inbox** | Listing paginasi default | `GET /api/v1/notifications` dengan JWT valid | `200 OK`, `data.items` (max 20), `data.unreadCount`, `meta.total/page/limit/totalPages` tanpa double-nesting. |
| 2 | **Inbox** | Clamp `limit > 100` & `page < 1` | `GET /api/v1/notifications?page=0&limit=500` | `200 OK`, `meta.page === 1`, `meta.limit === 100`. |
| 3 | **Inbox** | Unread count akurat | `GET /api/v1/notifications/unread-count` sebelum & sesudah `PATCH /:id/read` | `unreadCount` berkurang tepat 1. |
| 4 | **Inbox** | Proteksi IDOR `markAsRead` | User A memanggil `PATCH /api/v1/notifications/<id_milik_B>/read` | `404 NOT_FOUND`, status notifikasi User B tidak berubah. |
| 5 | **Inbox** | Tandai semua dibaca | `PATCH /api/v1/notifications/read-all` | `200 OK`, `unreadCount` menjadi `0`. |
| 6 | **Preferensi** | Auto-create default preferensi | User baru memanggil `GET /api/v1/notifications/preferences` | `200 OK`, `emailMarketing: false`, `pushMarketing: false`, `isMuted: false`. |
| 7 | **Preferensi** | Update mute & bypass `SECURITY` | `PUT /preferences` `{ isMuted: true }`, lalu kirim `MARKETING` vs `SECURITY` | `MARKETING` tidak dikirim; `SECURITY` tetap dikirim. |
| 8 | **Device** | Upsert device token lintas login | `POST /devices` dengan `token` sama oleh User A lalu User B | `201 Created`, 1 baris di `device_tokens` kini terikat pada `userId = User B`. |
| 9 | **OTP** | Proteksi `InternalAuthGuard` | `POST /notifications/otp/send` tanpa header `x-internal-key` atau kunci salah | `401 UNAUTHORIZED`. |
| 10 | **OTP** | Siklus happy-path + single-use | `send` → `verify` (kode benar) → `verify` ulang kode sama | Verify #1 `200 OK` (`isValid: true`), Verify #2 `400 OTP_EXPIRED_OR_NOT_FOUND`. |
| 11 | **OTP** | Cooldown 60s & anti Self-DoS | `send` → langsung `resend` dalam 10s → `verify` kode lama | `resend` `400 OTP_COOLDOWN_ACTIVE`, kode lama tetap lolos `verify`. |
| 12 | **OTP** | Brute-force lockout 5x gagal | 5x `verify` kode salah → percobaan ke-6 kode benar | Ke-1..4 `400 OTP_INVALID_CODE`, ke-5 `400 OTP_MAX_ATTEMPTS_EXCEEDED`, ke-6 `403 OTP_LOCKED`. |
| 13 | **Email Drivers** | Verifikasi 5 nilai `MAIL_DRIVER` | Uji `console`, `smtp` (Mailtrap), `resend`, `brevo`, `sendgrid` | `console` log `[CONSOLE EMAIL]`; driver SMTP/provider menyimpan `providerMessageId` & `status: SENT`. |
| 14 | **Email Template** | Render Handlebars & helper | Uji `USER_EMAIL_VERIFICATION` (`WITHDRAWAL`) & `ORDER_CREATED` | Helper `formatRupiah` & `formatDate` (WIB) tampil rapi; variabel HTML di-escape di body. |
| 15 | **Push** | Perilaku tanpa Firebase init vs dengan init | Trigger `suborder.shipped` untuk user ber-token FCM | Verifikasi perilaku aktual (catat bug false-positive `SENT` sebelum `initializeApp()` ditambahkan). |
| 16 | **Cross-Module** | Event end-to-end (`user.registered`, `parent_order.created`, `vendor.created`) | Lakukan aksi bisnis di modul terkait | Baris `notifications` & `notification_deliveries` tercipta dengan `idempotencyKey` unik dan penerima benar. |

---

## Dokumen Terkait

- [Setup Lokal & Konfigurasi](./local-setup-and-configuration.md)
- [Kontrol Keamanan & Backlog 26 Item](../40-security/security-controls.md)
- [Kesalahan Umum (Common Pitfalls)](./common-pitfalls.md)
- [Katalog Kode Error](../30-api-reference/error-codes.md)
