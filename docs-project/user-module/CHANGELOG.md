---
title: Changelog User Module & IAM
module: user-module
doc_type: reference
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-09
source_of_truth:
  - docs-project/user-module/README.md
  - docs-project/user-module/MIGRATION-MAP.md
---

# Changelog: User Module & IAM

Semua perubahan signifikan pada spesifikasi dokumentasi dan arsitektur `user-module` dicatat dalam berkas ini. Format mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.2.1-LTS] - 2026-12-09

### Changed

- **Clean Architecture Auth Refactor (`AUTH-13`)**: Pecah `AuthService` (1.034 baris) menjadi thin facade (198 baris) yang mendelegasikan sub-domain ke `PasswordManagementService`, `SsoAuthService`, dan `SessionLogoutService` tanpa perubahan kontrak HTTP/API.
- **Single-Source Password Policy**: Ekstrak aturan kompleksitas dan batas 72 byte UTF-8 bcrypt ke `src/modules/auth/utils/password-policy.util.ts`, dipakai bersama oleh `RegisterDto`, `ChangePasswordDto`/`ResetPasswordDto`, `RegisterService`, dan `PasswordManagementService` (disertai 6 unit test baru).
- **Transport Helper & Zero-`any`**: Ekstrak helper request metadata, cookie writer, dan redaksi token web ke `src/modules/auth/session/auth-http.helper.ts`; perbarui `ProfileController` agar memakai `@CurrentUser() user: AuthUser` dengan 0 `any`.
- **Sinkronisasi Klien Frontend**: Selaraskan B2B Profile API ke `GET/PATCH /api/v1/profile/me` + `POST /api/v1/media/upload/profile-avatar`, ekstrak komponen auth B2B reusable (`B2BAuthLayout`, `B2BOtpInput`, `useB2BChangePassword`), serta pusatkan validator password B2C & B2B.

---

## [2026.2-LTS] - 2026-12-07

### Added

- Vendor Single Logout B2B → B2C berbasis indeks sesi per aplikasi, pencabutan sesi web B2C yang terhubung, dan event `auth.sessions_revoked` ke klien Socket.IO.
- Auto-login untuk registrasi Seamless maupun setelah verifikasi OTP; dokumentasi cookie web, redaksi token, serta dukungan `trustDevice` dan `deviceName`.
- Sinkronisasi frontend Security Center B2C/B2B, label audit, konfirmasi dialog aksesibel, dan penyimpanan token reset sementara.

### Changed

- Dokumentasikan arsitektur dual password-change: endpoint `/auth/change-password` mewajibkan OTP, sedangkan `/auth/password` menerapkan kebijakan langsung yang dibatasi untuk akun customer berisiko rendah.
- Terapkan semantik HTTP RFC 9110 untuk kegagalan `currentPassword` pada `/auth/change-password` dan `/auth/password`: percobaan 1–4 mengembalikan `400 BAD_REQUEST` (`details.remainingAttempts`) tanpa memicu Axios refresh-retry ganda, sedangkan percobaan ke-5 mengembalikan `403 ACCOUNT_LOCKED_OUT` dengan audit lockout.
- Tingkatkan pra-validasi reset password menjadi `POST /api/v1/auth/reset-password/verify` dengan body `VerifyResetTokenDto` (64 karakter hex) dan selaraskan penuh di klien web B2C serta B2B untuk mencegah kebocoran token pada URL/log.
- Perbarui kontrak SSO ke konsumsi tiket Lua atomik, pengikatan sesi sumber, pemaksaan konteks aplikasi B2C/B2B, dan kode `SSO_TOKEN_INVALID`.
- Perbarui alur OTP privileged untuk memeriksa `preAuth`, account lockout, dan `isPrivilegedAccount()`; perbarui isolasi custom tenant role serta event lifecycle akun.

### Security

- Perkuat validasi password hingga 72 karakter dan 72 byte UTF-8; reset password juga mencabut sesi dan trusted device lalu memancarkan `auth.sessions_revoked`.
- Redaksi token sesi dan trusted-device dari respons web, fail-fast untuk secret autentikasi produksi yang diwajibkan, defensive null-server guard pada `ChatGateway.handleAuthSessionsRevoked()`, dan penyelarasan payload event `security.alert`.

### Fixed

- Hilangkan klaim dokumentasi usang tentang tidak adanya auto-login, konsumsi tiket SSO non-atomik, lockout tanpa event, dan fallback izin lintas tenant.
- Samakan pesan dan rate-limit reset password untuk akun terdaftar/tidak terdaftar agar tidak membocorkan keberadaan akun.
- Selaraskan seluruh dokumentasi lintas repositori (`larisin-monolith` & `microfrontend-gadgeton`) ke arsitektur Modular Monolith dan kontrak Auth 2026 tanpa sisa referensi gateway/microservice lama.

---

## [2026.1-LTS] - 2026-11-23

### Added

- Dokumen baru `40-security/data-privacy-and-operations.md` yang mencakup matriks klasifikasi PII & kepatuhan **UU PDP (UU No. 27/2022)**, kebijakan redaksi log, target **SLI/SLO & Observability**, serta **Production Runbooks** (rotasi secret, mass revocation, VIP lockout override, Redis outage playbook).
- Dokumen baru `60-frontend-integration/token-lifecycle-and-refresh-queue.md` (Single-Flight Silent Refresh Mutex, 3-Cookie Model + `GET /auth/session`, Next.js 16 Edge Middleware anti-cache-poisoning, Service Worker bypass, `BroadcastChannel('larisin-auth')`).
- Dokumen baru `60-frontend-integration/step-up-and-rbac-ui-patterns.md` (Step-Up OTP modal interceptor + auto-retry, B2B `x-shop-id` context switcher, helper UI `hasPermission()`, & aturan Strict Portal Segregation).
- Dokumentasi lengkap 2 endpoint Auth yang sebelumnya hilang (`GET /api/v1/auth/session` dan `POST /api/v1/auth/password`), endpoint kanonik avatar (`POST /api/v1/media/upload/profile-avatar`), seluruh 5 method `IAuthContract`, 15 method `IUserContract` yang sebelumnya belum tercatat, 8 key Redis aktif, 31 permission aktual dari `seed-user.ts`, serta 18 `SecurityAuditAction`.
- Pemetaan 10 kelompok dokumen legacy tambahan pada `MIGRATION-MAP.md` (`SECURITY_RATE_LIMITING_2026.md`, `SEEDING_AND_MASTER_DATA_GUIDE.md`, `MIGRASI_MEDIA_UPLOAD_FRONTEND.md`, `fix-vendor-flow/*`, dll.).

### Changed

- **Rekonsiliasi Penuh terhadap Codebase Aktual (`src/` & `scripts/`)**:
  - Menyelaraskan amplop respons sukses & error di seluruh dokumen agar 100% identik dengan `ResponseInterceptor.ts` dan `GlobalExceptionFilter.ts`.
  - Meluruskan dokumentasi algoritma JWT ke implementasi aktual **HS256 (`JWT_SECRET`)** + **Refresh Token Rotation (RTR)** berbasis `jti` dengan *30-second multi-tab grace window*, serta memperbarui `ADR-0001`.
  - Memperbaiki urutan evaluasi `PermissionsGuard` agar mencerminkan **Strict Portal Segregation** sebelum bypass `SUPER_ADMIN`.
  - Menyelaraskan spesifikasi cookie (`__Host-lrs_*_at`, `__Secure-lrs_*_rt`, `__Host-lrs_*_sid`, `trusted_device`, semua `SameSite=Lax`), URL SSO (`/sso#token=...&next=...`), seluruh kode error terhadap `src/core/exceptions/error-codes.ts`, dan tipe kolom PostgreSQL terhadap `src/prisma/user/schema.prisma`.
  - Memperbarui stack runtime (`NestJS 12`, `Prisma 7`, `TypeScript 6`, `pnpm`, `node:test`, `USER_DATABASE_URL`, `PORT=8010`).
- Memperkaya seluruh 12 dokumen `20-business-flows/`, 9 dokumen `30-api-reference/`, 5 panduan `50-guides/` (dengan contoh Windows PowerShell & Bash yang siap dijalankan), dan melengkapi format **MADR 4.0** penuh pada `ADR-0001` s/d `ADR-0008`.
- Menambahkan blok `> [!WARNING] Implementation Note` secara transparan untuk perilaku kode aktual yang memiliki *known limitation* atau *technical debt*.

### Fixed

- Menghilangkan 12+ kontradiksi silang antar-dokumen (error code `AUTH_*` fiktif, `rememberDevice` vs `trustDevice`, `newPassword` vs `password`, `createdAt` vs `wishlistedAt`, `?token=` vs `#token=`, `SameSite=Strict` vs `Lax`, `/auth/me` `shop` fiktif, dll.).
- Memperbaiki perintah dan kode yang rusak di `50-guides/` (`scripts/seed/seed-user.ts`, variabel `newPermission`, `node:test`, contoh `@CurrentActor()`).
- Menghilangkan seluruh pelanggaran `.markdownlint.json`, emoji pada heading H1–H3, dan sintaks LaTeX di heading/teks.
