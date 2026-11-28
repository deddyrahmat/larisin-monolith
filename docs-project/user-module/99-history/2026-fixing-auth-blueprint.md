---
title: "Record Histori: Blueprint Perbaikan Autentikasi Terpadu (Fixing Auth Blueprint)"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-05-02
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/session/trusted-device.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
supersedes:
  - docs/fix-plans/fixing-auth/fixing-auth.md
  - docs/fix-plans/fixing-auth/01-b2c-dual-login-uiux.md
  - docs/fix-plans/fixing-auth/02-vendor-b2c-to-b2b-sso-flow.md
  - docs/fix-plans/fixing-auth/03-backend-clean-architecture.md
  - docs/fix-plans/fixing-auth/04-critical-operations-step-up-otp.md
  - docs/fix-plans/fixing-auth/05-b2c-optimistic-auth-and-cart-sync.md
---

# Record Histori: Blueprint Perbaikan Autentikasi Terpadu (Fixing Auth Blueprint)

## 1. Ringkasan Eksekutif dan Akar Masalah (RCA)

Audit pengalaman pengguna dan keamanan autentikasi menjelang rilis produksi 2026 mengidentifikasi empat celah utama:

1. **Friksi Login Pembeli B2C**: Halaman login hanya mendukung email + password tanpa opsi *passwordless* OTP 6 digit, sementara akun privileged (`VENDOR_OWNER`, `VENDOR_STAFF`, `ADMIN`, `SUPER_ADMIN`) belum memiliki mekanisme *Adaptive 2FA + Trusted Device*.
2. **Transisi B2C ke B2B Terputus**: Penjual yang mengklik *"Toko Saya"* dari Storefront terpaksa mengetikkan ulang kredensial di Seller Center karena isolasi domain dan cookie.
3. **Operasi Sensitif Belum Terlindungi Step-Up OTP Penuh**: Ganti kata sandi tidak mewajibkan verifikasi OTP terpisah, dan verifikasi rekening bank di `BankAccountService` sebelumnya masih memakai kode hardcoded `'123456'` alih-alih `OtpService` riil + *48-hour cooling-off*.
4. **Post-Login Lag & FOUM di Storefront**: `authStore` Zustand hanya mem-persist `{ user }` tanpa `status`/`isAuthenticated`, sedangkan halaman login memanggil `getMe()` redundan dan `await fetchCart()` secara *blocking* sebelum redirect.

---

## 2. Solusi dan Remediasi yang Diterapkan

- **Dual-Option Login & Adaptive 2FA (`PasswordAuthService`, `OtpAuthService`, `TrustedDeviceService`)**:
  - Mendukung login Kata Sandi (`POST /api/v1/auth/login`) dan login OTP (`POST /api/v1/auth/login-otp/request` → `verify` → `resend`) dengan preservasi email lintas tab.
  - Menerapkan *timing-safe* dummy bcrypt comparison, lockout brute-force 5x gagal (15 menit, `403 ACCOUNT_LOCKED_OUT`), kebijakan `PRIVILEGED_2FA_REQUIRED`, serta cookie HttpOnly `trusted_device` 30 hari.
- **One-Time SSO Ticket Handoff (`AuthService.ssoHandoff` & `ssoExchange`)**:
  - Tiket 32-byte CSPRNG berumur 60 detik di Redis dikirim melalui URL Hash Fragment `/sso#token=...&next=...` dan ditukar via `POST /api/v1/auth/sso-verify` (`{ ssoToken }`).
- **Step-Up OTP untuk Operasi Kritis**:
  - Ganti kata sandi via `POST /api/v1/auth/change-password` mewajibkan OTP (`400 STEP_UP_OTP_REQUIRED` → `POST /api/v1/auth/step-up/request-otp`) dan mencabut seluruh sesi Redis (`revokeAllSessions`).
  - Penarikan saldo (`WithdrawalService`) dan penambahan rekening bank (`BankAccountService`) terhubung ke `OtpService` riil (`OtpPurpose.WITHDRAWAL`) dengan *cooling-off* 48 jam di produksi.
- **Optimistic Auth State & Non-Blocking Cart Sync**:
  - `authStore` mem-persist `{ user, status, isAuthenticated }` dengan `onRehydrateStorage`; halaman login menggunakan `data.user` langsung dari respons login dan menyinkronkan keranjang secara *fire-and-forget*.

---

## 3. Verifikasi Hasil

- Seluruh 5 jalur autentikasi (Password, Passwordless OTP, Privileged 2FA + Trusted Device, SSO B2C → B2B, dan Step-Up OTP) terverifikasi terhadap kode backend dan kontrak error terstandarisasi di `error-codes.ts`.
- Waktu transisi pasca-login Storefront turun dari > 800 ms menjadi < 100 ms tanpa *Flash of Unauthenticated Markup (FOUM)*.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- [Alur Bisnis Login Password dan OTP](../20-business-flows/login-password-and-otp.md)
- [Alur Bisnis SSO Handoff B2C ke B2B](../20-business-flows/sso-b2c-to-b2b.md)
- [Alur Bisnis Step-Up Authentication](../20-business-flows/step-up-authentication.md)
- [Kontrak UI/UX Dual-Option Login B2C](../60-frontend-integration/b2c-login-experience.md)
- [Kontrak Optimistic Auth, Cart Sync, Wishlist, dan Avatar](../60-frontend-integration/optimistic-auth-and-cart-sync.md)
- [ADR-0006: Step-Up OTP](../90-decisions/ADR-0006-step-up-otp-for-critical-operations.md)
- [ADR-0007: SSO Ticket Handoff](../90-decisions/ADR-0007-sso-ticket-handoff.md)
