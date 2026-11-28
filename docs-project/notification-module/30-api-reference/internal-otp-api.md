---
title: Referensi API Internal OTP (OtpController)
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/dto/otp.dto.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/notification.module.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Referensi API Internal OTP (`OtpController`)

Dokumen ini mendokumentasikan **3 endpoint HTTP internal** pada `OtpController` (`@Controller('notifications/otp')`) yang menyediakan operasi pengiriman, verifikasi, dan pengiriman ulang kode OTP 6 digit berbasis Redis.

> [!IMPORTANT] Pola Integrasi di Larisin Monolith
> Di dalam arsitektur Larisin Monolith, modul internal seperti `AuthModule` (`AuthService`, `OtpAuthService`, `PasswordAuthService`, `RegisterService`) dan `VendorModule` (`BankAccountService`, `WithdrawalService`) **tidak memanggil endpoint HTTP ini** — seluruhnya memanggil `OtpService` secara langsung melalui **NestJS Dependency Injection** (*in-process*). Endpoint HTTP `/api/v1/notifications/otp/*` dipertahankan terutama untuk kompatibilitas migrasi, pengujian QA terisolasi, atau klien layanan internal tepercaya. Lihat [Internal DI & Domain Events](./internal-di-and-events.md).

---

## Autentikasi, Guard & Rate Limiting

Seluruh endpoint `OtpController` dilindungi dua guard di level controller (`otp.controller.ts:15`) ditambah guard rate-limit global:

1. **`ApiRateLimitGuard` (Global `APP_GUARD`)**:
   - Karena `classifyApiRateLimitTier()` (`src/core/security/api-rate-limit.guard.ts:66-78`) hanya mencocokkan `/auth/send-otp`, `/auth/verify-otp`, dan `/auth/resend-otp`, rute `/api/v1/notifications/otp/*` masuk ke tier **`mutation` (90 req / 60 detik)** — **bukan** `auth_sensitive` (25 req / 60 detik).
2. **`InternalAuthGuard` (`src/modules/auth/internal-auth.guard.ts`)**:
   - Memeriksa header `x-internal-key` atau `x-internal-service-key` (prioritas: `x-internal-key` terlebih dahulu).
   - Melakukan perbandingan *constant-time* menggunakan `SHA-256` + `crypto.timingSafeEqual` terhadap `ConfigService.get('INTERNAL_SERVICE_KEY')`.
   - Jika tidak cocok atau tidak ada, melempar `401 Unauthorized` (`ErrorCode.UNAUTHORIZED`).
3. **`ThrottlerGuard` (`@nestjs/throttler`)**:
   - Dikonfigurasi di `NotificationModule` (`notification.module.ts:18`) dengan batas **5 request per 60 detik** (`{ ttl: 60_000, limit: 5 }`) menggunakan penyimpanan **in-memory per proses**.
4. **Proteksi Redis Domain-Level (`OtpService`)**:
   - **Cooldown per email**: 60 detik (`otp:cooldown:{email}`).
   - **Batas per jam per email**: maksimal 5 pengiriman per 3600 detik (`otp:hourly:{email}`).
   - **Batas percobaan salah**: 5 kali salah → OTP dihapus & email dikunci 15 menit / 900 detik (`otp:lockout:{email}`).
   - **Masa berlaku OTP**: 5 menit / 300 detik (`otp:data:{email}:{purpose}`).

> [!WARNING] Implementation Note
>
> 1. **Hardcoded Fallback Secret**: Jika env `INTERNAL_SERVICE_KEY` tidak disetel, `InternalAuthGuard` (`internal-auth.guard.ts:20-22`) menggunakan nilai bawaan `'larisin-internal-secret-2026'`. Di produksi, `INTERNAL_SERVICE_KEY` **wajib** disetel dengan nilai acak kuat minimal 32 karakter (demikian pula `OTP_SECRET_SALT`, yang fallback-nya `'larisin-security-otp-salt-2026'` di `otp.service.ts:69`).
> 2. **Kebocoran `devOtp` Non-Production**: Field `devOtp` dikembalikan dalam JSON response whenever `process.env.NODE_ENV !== 'production'` (`otp.service.ts:129`). Pastikan lingkungan **staging** maupun **production** selalu menyetel `NODE_ENV=production` jika tidak ingin OTP terbaca langsung oleh klien.
> 3. **Field `channel` Diabaikan**: Meskipun `SendOtpDto` dan `ResendOtpDto` menerima `channel?: 'EMAIL' | 'WHATSAPP'`, `OtpService.sendOtp()` selalu mengirim melalui `[NotificationChannel.EMAIL]` (`otp.service.ts:90`). Parameter `channel` saat ini tidak memengaruhi rute pengiriman.

---

## Enum `OtpPurpose`

Definisi pada `src/modules/notification/dto/otp.dto.ts:10-17`:

| Nilai Enum | Default | Konteks Penggunaan |
| :--- | :--- | :--- |
| `REGISTRATION` | Ya | Verifikasi pendaftaran akun baru. |
| `PASSWORD_RESET` | Tidak | Reset kata sandi (*forgot password*). |
| `LOGIN_2FA` | Tidak | Verifikasi masuk akun dua faktor / *privileged 2FA*. |
| `PHONE_CHANGE` | Tidak | Konfirmasi perubahan nomor telepon akun. |
| `WITHDRAWAL` | Tidak | Otorisasi penarikan saldo dompet seller & perubahan rekening bank. |
| `CRITICAL_OPERATION` | Tidak | Otorisasi tindakan keamanan sensitif (*Step-Up OTP*). |

---

## 1. Kirim Kode OTP

`POST /api/v1/notifications/otp/send`

Menghasilkan OTP 6 digit acak secara kriptografis (`crypto.randomInt(100000, 1000000)`), menyimpan hash `SHA-256(otp + salt)` di Redis dengan TTL 300 detik, lalu mengirimkan email melalui `NotificationService.createAndDispatch()`.

### Headers Wajib

```http
Content-Type: application/json
x-internal-key: <INTERNAL_SERVICE_KEY>
```

### Request Body (`SendOtpDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Default |
| :--- | :--- | :--- | :--- | :--- |
| `identifier` | `string` | Ya | `@IsEmail()` — dinormalisasi `trim().toLowerCase()`. | — |
| `purpose` | `OtpPurpose` | Tidak | `@IsOptional()`, `@IsEnum(OtpPurpose)`. | `REGISTRATION` |
| `name` | `string` | Tidak | `@IsOptional()`, `@IsString()`. Digunakan untuk sapaan email (`firstName`). | `'Pengguna'` |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | `@IsOptional()`, `@IsString()`. **Saat ini diabaikan (selalu EMAIL).** | `EMAIL` |

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/notifications/otp/send" \
  -H "Content-Type: application/json" \
  -H "x-internal-key: larisin-internal-svc-secret-key-32chars-2026" \
  -d '{
    "identifier": "budi@example.com",
    "purpose": "WITHDRAWAL",
    "name": "Budi Santoso",
    "channel": "EMAIL"
  }'
```

### Contoh Response (`200 OK`)

`OtpController` menetapkan `@HttpCode(HttpStatus.OK)` (200, bukan 201). Karena objek return `OtpService` tidak mengandung properti `data` maupun `meta`, `ResponseInterceptor` membungkusnya di dalam field `data`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "success": true,
    "identifier": "budi@example.com",
    "devOtp": "482910",
    "message": "Kode OTP otorisasi penarikan saldo telah dikirim ke email budi@example.com. Berlaku selama 5 menit."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:10:00.120Z",
    "path": "/api/v1/notifications/otp/send",
    "requestId": "req-otp-001",
    "durationMs": 22
  }
}
```

> [!NOTE] Field `devOtp` di Production
> Saat `NODE_ENV=production`, properti `devOtp` bernilai `undefined` sehingga otomatis dihilangkan saat serialisasi JSON.

### Error Kemungkinan

- `400 VALIDATION_ERROR`: format email salah atau `purpose` di luar enum.
- `400 OTP_COOLDOWN_ACTIVE`: permintaan ulang sebelum 60 detik (`details: { remainingSeconds }`).
- `400 OTP_HOURLY_LIMIT_EXCEEDED`: melebihi 5 permintaan dalam 1 jam (`details: { remainingSeconds }`).
- `401 UNAUTHORIZED`: header `x-internal-key` / `x-internal-service-key` hilang atau tidak cocok.
- `403 OTP_LOCKED`: email sedang dalam masa lockout 15 menit (`details: { remainingSeconds }`).
- `429 RATE_LIMIT_EXCEEDED` / `THROTTLEREXCEPTION`: melampaui kuota `ThrottlerGuard` (5 req/60s) atau `ApiRateLimitGuard`.

---

## 2. Verifikasi Kode OTP

`POST /api/v1/notifications/otp/verify`

Memvalidasi kode 6 digit terhadap hash `SHA-256(otp + salt)` di Redis menggunakan perbandingan *constant-time* (`timingSafeEqual`). Jika cocok, `otp:data:{identifier}:{purpose}` dan `otp:cooldown:{identifier}` langsung dihapus (*single-use*).

### Request Body (`VerifyOtpDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Default |
| :--- | :--- | :--- | :--- | :--- |
| `identifier` | `string` | Ya | `@IsEmail()` — dinormalisasi `trim().toLowerCase()`. | — |
| `otp` | `string` | Ya | `@IsString()`, `@Length(6, 6)`, `@Matches(/^[0-9]{6}$/)`. | — |
| `purpose` | `OtpPurpose` | Tidak | `@IsOptional()`, `@IsEnum(OtpPurpose)`. | `REGISTRATION` |

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/notifications/otp/verify" \
  -H "Content-Type: application/json" \
  -H "x-internal-key: larisin-internal-svc-secret-key-32chars-2026" \
  -d '{
    "identifier": "budi@example.com",
    "otp": "482910",
    "purpose": "WITHDRAWAL"
  }'
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "success": true,
    "isValid": true,
    "identifier": "budi@example.com",
    "message": "Kode OTP berhasil diverifikasi."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:11:05.220Z",
    "path": "/api/v1/notifications/otp/verify",
    "requestId": "req-otp-002",
    "durationMs": 9
  }
}
```

### Error Kemungkinan

- `400 VALIDATION_ERROR`: `otp` bukan 6 digit angka atau `identifier` bukan email valid.
- `400 OTP_EXPIRED_OR_NOT_FOUND`: OTP sudah kedaluwarsa (> 5 menit), sudah digunakan, atau belum pernah diminta (`details: null`).
- `400 OTP_INVALID_CODE`: kode salah pada percobaan ke-1 sampai ke-4 (`details: { remainingAttempts: 1..4 }`).
- `400 OTP_MAX_ATTEMPTS_EXCEEDED`: salah pada percobaan ke-5; OTP dibatalkan dan lockout 900 detik dipasang (`details: { remainingAttempts: 0, lockoutSeconds: 900 }`).
- `403 OTP_LOCKED`: email sudah dalam status lockout (`details: { remainingSeconds }`).

---

## 3. Kirim Ulang Kode OTP

`POST /api/v1/notifications/otp/resend`

Mendelegasikan langsung ke `OtpService.sendOtp()` **tanpa** menghapus `otp:data:{identifier}:{purpose}` terlebih dahulu. Desain ini secara khusus mencegah serangan *Self-DoS* (di mana pihak tak berwenang memanggil `resend` saat masa cooldown aktif untuk menghancurkan kode OTP sah milik korban). Kode lama hanya ditimpa setelah seluruh pengecekan `lockout`, `cooldown` (60s), dan `hourly limit` (5/jam) lolos.

### Request Body (`ResendOtpDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Default |
| :--- | :--- | :--- | :--- | :--- |
| `identifier` | `string` | Ya | `@IsEmail()` — dinormalisasi `trim().toLowerCase()`. | — |
| `purpose` | `OtpPurpose` | Tidak | `@IsOptional()`, `@IsEnum(OtpPurpose)`. | `REGISTRATION` |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | `@IsOptional()`, `@IsString()`. **Saat ini diabaikan (selalu EMAIL).** | `EMAIL` |

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/notifications/otp/resend" \
  -H "Content-Type: application/json" \
  -H "x-internal-key: larisin-internal-svc-secret-key-32chars-2026" \
  -d '{
    "identifier": "budi@example.com",
    "purpose": "REGISTRATION"
  }'
```

### Contoh Response (`200 OK`)

Struktur respons identik dengan `POST /api/v1/notifications/otp/send`.

---

## Dokumen Terkait

- [Siklus Hidup OTP & Rate Limiting](../20-business-flows/otp-lifecycle-and-rate-limiting.md)
- [Katalog Kode Error](./error-codes.md)
- [Internal DI & Domain Events](./internal-di-and-events.md)
- [Panduan Integrasi OTP & Channel](../50-guides/integrating-otp-and-channels.md)
