---
title: "ADR-0001: Injeksi Langsung OtpService (forwardRef) dan Belum Adanya NOTIFICATION_CONTRACT"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/auth/auth.module.ts
  - src/modules/vendor/vendor.module.ts
---

# ADR-0001: Injeksi Langsung `OtpService` (`forwardRef`) dan Belum Adanya `NOTIFICATION_CONTRACT`

## Context and Problem Statement

Saat migrasi ke **Larisin Modular Monolith**, sebagian besar modul domain (`UserModule`, `OrderModule`, `VendorModule`, `PaymentModule`) menerapkan pola **In-Process Contract Interface** di `src/core/contracts/` (misalnya `USER_CONTRACT`, `ORDER_CONTRACT`, `VENDOR_CONTRACT`) agar ketergantungan lintas modul tetap longgar (*loose coupling*) dan terisolasi dari detail implementasi internal.

Untuk **Notification Module**, mayoritas komunikasi lintas modul bersifat satu arah dan asinkron melalui `EventEmitter2` (`NotificationListener`). Namun, fitur **OTP** (`sendOtp`, `verifyOtp`, `resendOtp`) membutuhkan pemanggilan sinkron yang mengembalikan hasil validasi atau error rate-limit secara langsung ke `AuthModule` (registrasi, login 2FA, reset kata sandi, step-up operasi kritis) dan `VendorModule` (verifikasi perubahan rekening bank & penarikan dana).

Di sisi lain, `NotificationModule` sendiri mengimpor `AuthModule` untuk mengakses `JwtAuthGuard` dan `InternalAuthGuard`. Tim harus memutuskan apakah akan membungkus `OtpService` di balik token kontrak `NOTIFICATION_CONTRACT` atau mengekspor kelas konkret `OtpService` secara langsung dengan `forwardRef(() => AuthModule)`.

---

## Decision Drivers

- **Kecepatan Migrasi & Pragmatisme**: Hanya 1 service (`OtpService`) yang perlu dipanggil secara sinkron oleh modul lain; seluruh notifikasi bisnis lainnya sudah menggunakan event `EventEmitter2`.
- **Satu Sumber Kebenaran Keamanan OTP**: `AuthModule` dan `VendorModule` tidak boleh menduplikasi logika hash SHA-256, cooldown, lockout, maupun template email OTP (lihat [User ADR-0005](../../user-module/90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md) dan [Vendor ADR-0004](../../vendor-module/90-decisions/ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md)).
- **Feedback Sinkron Tanpa Network Hop**: Menghindari panggilan HTTP lokal ke `OtpController` (`POST /api/v1/notifications/otp/*`) yang menambah overhead serialisasi dan latensi.
- **Minimalisasi Boilerplate di Tahap Awal**: Menghindari penambahan interface + implementasi adapter tambahan ketika pemanggil sinkron hanya membutuhkan 3 method OTP.

---

## Considered Options

- **Opsi 1 — Panggilan HTTP Internal ke `OtpController` (`InternalAuthGuard`)**: `AuthModule` dan `VendorModule` memanggil `http://localhost:8010/api/v1/notifications/otp/*` menggunakan `X-Internal-API-Key`.
- **Opsi 2 — Memperkenalkan `NOTIFICATION_CONTRACT` (`INotificationContract`) di `src/core/contracts/`**: Mengekspor simbol DI abstrak yang mengimplementasikan operasi OTP & pengiriman notifikasi terkelola, serta memindahkan guard autentikasi ke modul shared agar bebas siklus.
- **Opsi 3 — Mengekspor Kelas Konkret `OtpService` Secara Langsung + `forwardRef(() => AuthModule)`**: `NotificationModule` hanya mencantumkan `exports: [OtpService]`, dan `AuthModule` mengimpor `forwardRef(() => NotificationModule)` sementara `VendorModule` mengimpor `NotificationModule`.

---

## Decision Outcome

Opsi yang saat ini berlaku di codebase produksi: **Opsi 3 — Mengekspor `OtpService` secara langsung dari `NotificationModule` dengan `forwardRef(() => AuthModule)`** (`src/modules/notification/notification.module.ts:18,32`).

### Detail Implementasi Aktual

1. `NotificationModule` (`notification.module.ts:18,32`) mengimpor `forwardRef(() => AuthModule)` dan hanya mengekspor `[OtpService]` (tidak mengekspor `NotificationService`, `DeviceService`, maupun token `NOTIFICATION_CONTRACT`).
2. `AuthModule` mengimpor `forwardRef(() => NotificationModule)` dan menginjeksi `OtpService` langsung pada `OtpAuthService`, `PasswordAuthService`, `RegisterService`, dan `StepUpService`.
3. `VendorModule` mengimpor `NotificationModule` dan menginjeksi `OtpService` untuk alur *step-up OTP* rekening bank & penarikan saldo.
4. `OtpController` tetap dipertahankan sebagai jalur HTTP internal (dilindungi `InternalAuthGuard` + `ThrottlerGuard`) untuk kebutuhan pengujian integrasi atau pemanggil eksternal tepercaya di masa depan.

> [!WARNING] Implementation Note
> Dokumen perencanaan awal di `docs/` sempat menyebut `NOTIFICATION_CONTRACT`, tetapi **token tersebut tidak pernah dibuat** di `src/core/contracts/`. Seluruh integrasi sinkron saat ini terikat langsung pada kelas konkret `OtpService` (dicatat sebagai utang teknis `TD-20` di [Security Controls](../40-security/security-controls.md)).

### Positive Consequences

- **Zero Network Overhead**: Pemanggilan OTP lintas modul berjalan di memori yang sama dengan *type-safety* penuh TypeScript.
- **Permukaan Ekspor Minimal**: `NotificationService` dan detail kanal (`EmailService`, `PushService`, `InAppService`) tetap terenkapsulasi di dalam `NotificationModule` sehingga modul lain tidak bisa membypass pola event-driven.
- **Konsistensi Kebijakan OTP**: Seluruh pemanggil otomatis memakai kebijakan lockout 900 detik, cooldown 60 detik, dan kuota 5/jam yang identik.

### Negative Consequences

- **Circular Dependency (`AuthModule ↔ NotificationModule`)**: Penggunaan `forwardRef` di kedua arah membuat graf dependensi lebih rapuh terhadap *refactor* dan menyulitkan penulisan unit test terisolasi.
- **Coupling ke Kelas Konkret**: `AuthModule` dan `VendorModule` bergantung langsung pada DTO internal `src/modules/notification/dto/otp.dto.ts` dan kelas `OtpService` alih-alih interface di `src/core/contracts/`.
- **Tidak Ada Kontrak Sinkron untuk Notifikasi Kritis Non-OTP**: Modul lain belum memiliki kontrak resmi bila suatu saat membutuhkan konfirmasi sinkron atas pembuatan notifikasi atau pengecekan status pengiriman.

### Revisit Triggers (Kapan Harus Beralih ke `NOTIFICATION_CONTRACT`?)

Keputusan ini wajib ditinjau ulang dan diganti (*superseded*) oleh ADR baru yang memperkenalkan `NOTIFICATION_CONTRACT` apabila salah satu kondisi berikut tercapai:

1. `JwtAuthGuard` dan `InternalAuthGuard` dipindahkan ke `CoreAuthModule` (memutus siklus `AuthModule ↔ NotificationModule`).
2. Modul ke-3 atau ke-4 (misalnya `PaymentModule` atau `OrderModule`) mulai memerlukan pemanggilan sinkron ke `NotificationModule`.
3. Tim mengekstrak `NotificationModule` kembali menjadi service terpisah sehingga pemanggil membutuhkan batas interface (*port & adapter*) yang stabil.

---

## Pros and Cons of the Options

### Opsi 1: Panggilan HTTP Internal ke `OtpController`

- **Good**, karena menghilangkan `forwardRef` antar-modul NestJS.
- **Bad**, karena menimbulkan anti-pattern *distributed monolith* (HTTP loopback pada proses yang sama), menambah latensi, dan mempersulit propagasi `AppException` / `ErrorCode`.

### Opsi 2: Kontrak Abstrak `NOTIFICATION_CONTRACT` di `src/core/contracts/`

- **Good**, karena konsisten dengan `USER_CONTRACT`/`ORDER_CONTRACT`/`VENDOR_CONTRACT`, mudah di-mock saat unit testing, dan siap diekstrak kembali menjadi microservice.
- **Bad**, karena memerlukan refaktor pemisahan guard `AuthModule` terlebih dahulu untuk benar-benar menghapus `forwardRef`.

### Opsi 3: Ekspor Langsung `OtpService` + `forwardRef(() => AuthModule)` (Dipilih)

- **Good**, karena cepat diimplementasikan, menjaga enkapsulasi `NotificationService`, dan langsung menuntaskan kebutuhan OTP di `AuthModule` serta `VendorModule`.
- **Bad**, karena mempertahankan siklus `forwardRef` dan menyimpang dari konvensi `*_CONTRACT` yang diterapkan pada modul saudara.

---

## Referensi Silang

- [User Module ADR-0005 — Pendelegasian OTP ke Notification Module](../../user-module/90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
- [Vendor Module ADR-0004 — Step-Up OTP Rekening Bank & 48h Cooling-Off](../../vendor-module/90-decisions/ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md)
- [Internal DI & Events Reference](../30-api-reference/internal-di-and-events.md)
