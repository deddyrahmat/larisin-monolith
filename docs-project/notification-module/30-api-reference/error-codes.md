---
title: Katalog Kode Error Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.service.ts
---

# Katalog Kode Error Notification Module

Dokumen ini merangkum seluruh HTTP status code, nilai `error.code`, struktur `error.details`, serta rekomendasi aksi klien untuk semua endpoint pada **Notification Module**.

Seluruh respons error diformat secara konsisten oleh `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`):

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Pesan error yang ramah pengguna",
  "data": null,
  "error": {
    "code": "ERROR_CODE",
    "details": {}
  },
  "meta": {
    "timestamp": "2026-11-27T08:15:00.000Z",
    "path": "/api/v1/notifications/...",
    "requestId": "req-abc123"
  }
}
```

---

## Tabel Master Kode Error

| HTTP Status | `error.code` | Sumber di Kode | Skema `error.details` | Kondisi Pemicu & Rekomendasi UI/Klien |
| :--- | :--- | :--- | :--- | :--- |
| `400` | `OTP_COOLDOWN_ACTIVE` | `otp.service.ts:50-54` | `{ "remainingSeconds": number }` | Permintaan `sendOtp` / `resendOtp` sebelum masa tunggu 60 detik selesai. Tampilkan hitung mundur `remainingSeconds` pada tombol "Kirim Ulang". |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | `otp.service.ts:60-64` | `{ "remainingSeconds": number }` | Email sudah meminta OTP 5 kali dalam 1 jam terakhir. Nonaktifkan tombol kirim ulang dan tampilkan estimasi waktu tunggu. |
| `400` | `OTP_EXPIRED_OR_NOT_FOUND` | `otp.service.ts:222-225` | `null` | Key `otp:data:{identifier}:{purpose}` tidak ditemukan (kedaluwarsa > 5 menit, sudah terpakai, atau belum diminta). Arahkan user meminta kode baru. |
| `400` | `OTP_INVALID_CODE` | `otp.service.ts:256-260` | `{ "remainingAttempts": number }` (`1..4`) | Kode OTP 6 digit salah pada percobaan ke-1 sampai ke-4. Tampilkan sisa kesempatan dan kosongkan input OTP. |
| `400` | `OTP_MAX_ATTEMPTS_EXCEEDED` | `otp.service.ts:246-250` | `{ "remainingAttempts": 0, "lockoutSeconds": 900 }` | Percobaan salah ke-5; OTP langsung dihapus dan lockout 15 menit dipasang. Kunci form OTP selama 15 menit. |
| `400` | `VALIDATION_ERROR` | `ValidationPipe` / `ParseIntPipe` | `null` | `page`/`limit` bukan angka di `NotificationController`, atau pelanggaran DTO `SendOtpDto`/`VerifyOtpDto`/`ResendOtpDto` (`identifier` bukan email, `otp` bukan 6 digit angka, `purpose` invalid). |
| `401` | `UNAUTHORIZED` | `jwt-auth.guard.ts:33`, `internal-auth.guard.ts:24,33` | `null` | Token JWT tidak ditemukan, atau header `x-internal-key` / `x-internal-service-key` hilang/tidak valid pada `OtpController`. |
| `401` | `INVALID_TOKEN` | `jwt-auth.guard.ts:54,69` | `null` | Token JWT rusak, kedaluwarsa, atau `typ !== 'access'`. Picu silent refresh atau arahkan ke halaman login. |
| `401` | `SESSION_AUDIENCE_MISMATCH` | `jwt-auth.guard.ts:57` | `null` | Token JWT milik portal lain (misal token B2C dikirim ke origin/header B2B). Bersihkan sesi lokal portal aktif. |
| `403` | `OTP_LOCKED` | `otp.service.ts:42-46,213-217` | `{ "remainingSeconds": number }` (`1..900`) | Email sedang diblokir sementara (15 menit) akibat 5 kali salah verifikasi sebelumnya. Berlaku baik pada `sendOtp`, `resendOtp`, maupun `verifyOtp`. |
| `404` | `NOT_FOUND` | `notification.service.ts:144-148` | `{ "notificationId": string, "userId": string }` | `PATCH /api/v1/notifications/:id/read` dipanggil dengan `id` yang tidak ada atau bukan milik `req.user.userId`. |
| `429` | `RATE_LIMIT_EXCEEDED` | `api-rate-limit.guard.ts:200-207` | `{ "retryAfterSeconds": number, "tier": "public_read" \| "mutation" }` | Kuota `ApiRateLimitGuard` terlampaui. Selalu disertai header RFC 9110 `Retry-After`. Tunda retry minimal sebesar `retryAfterSeconds`. |
| `429` | `RATE_LIMIT_EXCEEDED` *(dari `ThrottlerGuard`)* | `otp.controller.ts:15` (`@nestjs/throttler`) | `null` | Melampaui 5 req / 60 detik pada `OtpController` (`ThrottlerException` mengembalikan status `429` dengan message `"ThrottlerException: Too Many Requests"`; `GlobalExceptionFilter` memetakan status `429` ke code `RATE_LIMIT_EXCEEDED` dan otomatis melampirkan `Retry-After: 60`). |
| `500` | `INTERNAL_SERVER_ERROR` | `GlobalExceptionFilter` (Prisma / Runtime error) | Dev: `{ "name", "stack" }`; Prod: `{ "name" }` | Terjadi saat: (1) query `?category=` di luar enum `NotificationCategory` (`PrismaClientValidationError`), (2) payload ilegal pada `PUT /preferences` atau `POST /devices`, (3) race condition `P2002` pada `idempotencyKey` / `userId`, atau (4) Redis terputus. |

> [!WARNING] Implementation Note
>
> 1. **Unused `ErrorCode.NOTIFICATION_NOT_FOUND` & `ErrorCode.OTP_INVALID`**: Walaupun `src/core/exceptions/error-codes.ts:31-32` mendefinisikan `NOTIFICATION_NOT_FOUND` dan `OTP_INVALID`, kode aktual di `NotificationService.markAsRead()` menggunakan **`ErrorCode.NOT_FOUND`**, sedangkan `OtpService` menggunakan 6 kode spesifik (`OTP_LOCKED`, `OTP_COOLDOWN_ACTIVE`, `OTP_HOURLY_LIMIT_EXCEEDED`, `OTP_EXPIRED_OR_NOT_FOUND`, `OTP_INVALID_CODE`, `OTP_MAX_ATTEMPTS_EXCEEDED`). Klien sebaiknya melakukan percabangan berdasarkan kode yang benar-benar dipancarkan di tabel di atas.
> 2. **Perbedaan Status HTTP `OTP_MAX_ATTEMPTS_EXCEEDED` vs `OTP_LOCKED`**: Percobaan salah ke-5 mengembalikan **`400 Bad Request`** (`OTP_MAX_ATTEMPTS_EXCEEDED` dengan `{ remainingAttempts: 0, lockoutSeconds: 900 }`), sedangkan percobaan ke-6 dan permintaan OTP baru selama masa lockout mengembalikan **`403 Forbidden`** (`OTP_LOCKED` dengan `{ remainingSeconds }`).

---

## Contoh Payload Error Detail

### 1. OTP Cooldown Aktif (`400 OTP_COOLDOWN_ACTIVE`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Mohon tunggu 48 detik sebelum meminta kode OTP baru.",
  "data": null,
  "error": {
    "code": "OTP_COOLDOWN_ACTIVE",
    "details": {
      "remainingSeconds": 48
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:20:00.000Z",
    "path": "/api/v1/notifications/otp/resend",
    "requestId": "req-err-001"
  }
}
```

### 2. OTP Salah pada Percobaan ke-3 (`400 OTP_INVALID_CODE`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Kode OTP tidak sesuai. Sisa kesempatan mencoba: 2 kali.",
  "data": null,
  "error": {
    "code": "OTP_INVALID_CODE",
    "details": {
      "remainingAttempts": 2
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:20:15.000Z",
    "path": "/api/v1/notifications/otp/verify",
    "requestId": "req-err-002"
  }
}
```

### 3. OTP Batas Percobaan Terlampaui (`400 OTP_MAX_ATTEMPTS_EXCEEDED`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Kode OTP salah. Batas maksimal 5 percobaan terlampaui. Kode OTP dibatalkan demi keamanan.",
  "data": null,
  "error": {
    "code": "OTP_MAX_ATTEMPTS_EXCEEDED",
    "details": {
      "remainingAttempts": 0,
      "lockoutSeconds": 900
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:20:45.000Z",
    "path": "/api/v1/notifications/otp/verify",
    "requestId": "req-err-003"
  }
}
```

### 4. Akun Terkunci Sementara (`403 OTP_LOCKED`)

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Terlalu banyak percobaan gagal. Akun dibatasi sementara, silakan coba lagi beberapa saat.",
  "data": null,
  "error": {
    "code": "OTP_LOCKED",
    "details": {
      "remainingSeconds": 842
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:21:43.000Z",
    "path": "/api/v1/notifications/otp/send",
    "requestId": "req-err-004"
  }
}
```

### 5. Rate Limit Terlampaui (`429 RATE_LIMIT_EXCEEDED`)

```http
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 90
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1795681320
Retry-After: 35
x-trace-id: req-err-005
Content-Type: application/json
```

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 35 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 35,
      "tier": "mutation"
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:21:25.000Z",
    "path": "/api/v1/notifications/read-all",
    "requestId": "req-err-005"
  }
}
```

---

## Dokumen Terkait

- [Indeks API Reference](./README.md)
- [Internal OTP API](./internal-otp-api.md)
- [Kontrol Keamanan & Backlog](../40-security/security-controls.md)
- [Kesalahan Umum (Common Pitfalls)](../50-guides/common-pitfalls.md)
