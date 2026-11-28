---
title: "ADR-0005: Pendelegasian Pengiriman OTP ke Notification Module (OtpService -> NotificationService)"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/auth/auth.module.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/password-auth.service.ts
---

# ADR-0005: Pendelegasian Pengiriman OTP ke Notification Module (`OtpService` → `NotificationService`)

## Context and Problem Statement

Kode OTP 6 digit dibutuhkan oleh berbagai alur bisnis lintas modul: registrasi akun, login passwordless/2FA (`LOGIN_2FA`), reset kata sandi (`PASSWORD_RESET`), Step-Up operasi sensitif (`CRITICAL_OPERATION`), perubahan nomor telepon (`PHONE_CHANGE`), dan penarikan saldo/rekening bank toko (`WITHDRAWAL`).

Sesuai prinsip *Separation of Concerns (SoC)*, modul Auth dan Vendor tidak boleh mengetahui detail teknis penyedia pengiriman email (SMTP/Resend), template HTML, maupun gateway pesan WhatsApp/SMS. Jika setiap modul mengelola pengiriman dan penyimpanan OTP sendiri, aturan keamanan (hash SHA-256 + salt, perbandingan `timingSafeEqual`, cooldown 60 detik, kuota 5x/jam, dan lockout 15 menit) akan terduplikasi dan rawan tidak konsisten.

---

## Decision Drivers

- **Separation of Concerns (SoC)**: Memisahkan orkestrasi keamanan OTP dan pengiriman kanal notifikasi dari logika bisnis autentikasi & finansial.
- **Satu sumber kebenaran proteksi anti-abuse OTP**: Cooldown 60 detik (`otp:cooldown`), batas 5/jam (`otp:hourly`), maksimal 5 percobaan (`otp:data`), dan lockout 15 menit (`otp:lockout`) harus seragam untuk semua `OtpPurpose`.
- **Feedback sinkron atas kegagalan pengiriman**: Saat pengiriman OTP gagal pada provider atau terkena cooldown/lockout, pemanggil harus segera mengetahui agar UI dapat menampilkan error yang akurat.
- **Kemudahan mengganti provider email/WhatsApp**: Perubahan vendor SMTP/Resend cukup dilakukan di dalam `NotificationModule`.

---

## Considered Options

- **Opsi 1**: Setiap modul (`AuthModule`, `VendorModule`) menghasilkan OTP dan memanggil SMTP/mailer secara langsung.
- **Opsi 2**: `AuthModule` menghasilkan OTP dan memancarkan event asinkron `auth.otp_requested` ke `NotificationListener`.
- **Opsi 3**: Memusatkan seluruh siklus hidup OTP (`sendOtp`, `verifyOtp`, `resendOtp`) di `OtpService` milik `NotificationModule`, yang memanggil `NotificationService.createAndDispatch()` secara langsung.

---

## Decision Outcome

Opsi terpilih yang berjalan di codebase saat ini: **Opsi 3 (`OtpService` di `NotificationModule` memanggil `NotificationService.createAndDispatch()` secara langsung)**.

### Detail Implementasi Berjalan (`src/modules/notification/service/otp.service.ts`)

1. `AuthModule` (serta `VendorModule`) menginjeksi `OtpService` dari `NotificationModule`.
2. `OtpService.sendOtp()` menangani seluruh logika terpusat:
   - Memeriksa lockout (`otp:lockout:{identifier}`), cooldown 60 detik (`otp:cooldown:{identifier}`), dan batas 5/jam (`otp:hourly:{identifier}`).
   - Menghasilkan 6 digit CSPRNG via `crypto.randomInt(100000, 1000000)` dan menyimpan hash `SHA-256(otp + OTP_SECRET_SALT)` pada `otp:data:{identifier}:{purpose}` (TTL 300 detik).
   - Memilih copywriting kontekstual per `OtpPurpose` via `getOtpContext()` lalu memanggil `await this.notificationService.createAndDispatch(...)` dengan `idempotencyKey`, `NotificationCategory.SECURITY`, dan `NotificationPriority.CRITICAL`.
3. `OtpService.verifyOtp()` membandingkan hash menggunakan `crypto.timingSafeEqual` untuk mencegah *timing attack*.

> [!WARNING] Implementation Note
> Pada `src/modules/notification/service/notification.listener.ts` (baris 332), masih terdapat handler `@OnEvent('auth.otp_requested')` warisan rancangan awal (Opsi 2). Di kode produksi saat ini, **tidak ada satu pun service yang memancarkan event `auth.otp_requested`** sehingga listener tersebut berstatus **dormant** (tidak pernah terpanggil). Pengiriman OTP berjalan 100% melalui pemanggilan langsung `OtpService` → `NotificationService.createAndDispatch()`. Listener dormant ini perlu dibersihkan atau dijadikan jalur resmi hanya jika arsitektur beralih ke antrean asinkron terkelola.

### Positive Consequences

- **Kebijakan keamanan OTP seragam di seluruh platform**: Registrasi, Login 2FA, Reset Password, Step-Up, Withdrawal, dan Bank Verification seluruhnya mematuhi aturan cooldown, kuota jam, dan lockout yang identik.
- **Error delivery langsung terdeteksi**: Karena `createAndDispatch()` di-`await`, kegagalan pengiriman email tidak hilang diam-diam seperti pada *fire-and-forget* `EventEmitter2`.
- **Template dan provider terisolasi penuh**: Penggantian provider email atau penambahan kanal WhatsApp hanya mengubah kode di `NotificationModule`.

### Negative Consequences

- **Ketergantungan modul sirkular (`forwardRef`)**: Karena `AuthModule` mengimpor `NotificationModule` untuk `OtpService` sementara `NotificationModule` membutuhkan guard autentikasi dari `AuthModule`, `auth.module.ts` harus menggunakan `forwardRef(() => NotificationModule)`.
- **Latensi HTTP endpoint OTP terpengaruh provider email**: Karena `createAndDispatch()` dijalankan dalam siklus request HTTP, lonjakan latensi SMTP/Resend dapat memperlambat waktu respons `POST /api/v1/auth/login-otp/request` atau `POST /api/v1/auth/step-up/request-otp`.
- **Kode mati (*dormant listener*)**: Keberadaan `@OnEvent('auth.otp_requested')` yang tidak terpakai di `notification.listener.ts` dapat membingungkan developer baru jika tidak didokumentasikan secara eksplisit.

---

## Pros and Cons of the Options

### Opsi 1: Pengiriman OTP Tersebar di Masing-Masing Modul

- **Baik, karena** menghindari ketergantungan lintas modul.
- **Buruk, karena** menduplikasi logika kriptografi, rate-limiting Redis, dan template email; sangat rawan celah keamanan (seperti contoh kode OTP hardcoded di masa lalu).

### Opsi 2: Event Asinkron `auth.otp_requested` via `EventEmitter2`

- **Baik, karena** menghilangkan ketergantungan langsung antar-modul dan membuat respons HTTP terasa lebih cepat.
- **Buruk, karena** `EventEmitter2` bersifat *non-durable* (lihat [ADR-0004](./ADR-0004-eventemitter2-replaces-kafka.md)) dan *fire-and-forget*: jika SMTP gagal, pengguna tetap menerima pesan "OTP berhasil dikirim" padahal email tidak pernah masuk.

### Opsi 3: `OtpService` Terpusat di `NotificationModule` Memanggil `NotificationService` (Dipilih)

- **Baik, karena** satu titik kontrol untuk kriptografi OTP, proteksi brute-force, audit template, dan propagasi error pengiriman.
- **Buruk, karena** memerlukan `forwardRef(() => NotificationModule)` dan mengikat latensi request OTP ke waktu dispatch notifikasi hingga antrean persisten (BullMQ) diterapkan.

---

## Dokumen Terkait

- [Siklus Hidup OTP & Rate Limiting (`NotificationModule`)](../../notification-module/20-business-flows/otp-lifecycle-and-rate-limiting.md)
- [ADR-0001: Direct `OtpService` DI & Ketiadaan `NOTIFICATION_CONTRACT`](../../notification-module/90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md)
