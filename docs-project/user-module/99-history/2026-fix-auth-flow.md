---
title: "Record Histori: Perbaikan Alur Autentikasi, Isolasi Sesi B2C/B2B, dan Hardening Rate Limiting"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-04-15
owner: "@tech-lead"
last_reviewed: 2026-12-06
source_of_truth:
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/auth/portal-policy.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
supersedes:
  - docs/fix-plans/fix-auth-flow/00-root-cause-analysis.md
  - docs/fix-plans/fix-auth-flow/01-backend-fix-plan.md
  - docs/fix-plans/fix-auth-flow/02-frontend-fix-plan.md
  - docs/fix-plans/fix-vendor-flow/00-root-cause-analysis.md
  - docs/fix-plans/fix-vendor-flow/02-backend-fix-plan.md
  - docs/fix-plans/fix-vendor-flow/03-frontend-b2c-fix-plan.md
  - docs/fix-plans/fix-vendor-flow/04-b2b-seller-center-handoff.md
  - docs/SECURITY_RATE_LIMITING_2026.md
---

# Record Histori: Perbaikan Alur Autentikasi, Isolasi Sesi B2C/B2B, dan Hardening Rate Limiting

## 1. Ringkasan Eksekutif dan Akar Masalah (RCA)

Pada beberapa gelombang audit pasca-migrasi monolith (gelombang `fix-auth-flow`, `fix-vendor-flow`, dan `SECURITY_RATE_LIMITING_2026`), ditemukan lima kelas masalah kritis yang saling berkaitan:

1. **Infinite Redirect Loop di Middleware Storefront B2C**: Edge Middleware Next.js sebelumnya hanya memeriksa nama cookie legacy `access_token`, bukan `lrs_b2c_at` / `lrs_b2c_sid`, dan mengembalikan `307 Redirect` pada request RSC prefetch yang meracuni router cache.
2. **Cookie Collision & Cross-Context Session Bleed (B2C ↔ B2B)**: Storefront dan Portal B2B sempat berbagi nama cookie atau menimpa identitas satu sama lain; WebSocket chat juga gagal membedakan sesi pembeli vs penjual karena tidak membaca prefix cookie sesuai `x-client-app`.
3. **Inkonsistensi Properti Peran dan Kebocoran Portal Admin/Vendor**: Sebagian komponen masih membaca `.role` alih-alih `primaryRole`, dan belum ada pemisahan keras (*Strict Portal Segregation*) antara akun Admin/Staf Platform dengan akun Seller.
4. **Refresh Storm & Desync Service Worker**: Request `401` paralel memicu refresh token ganda, sementara Service Worker PWA sempat men-cache rute `/api/` dan `/account`.
5. **Celah Rate Limiting & IP Spoofing**: Endpoint sensitif autentikasi dan transaksi sebelumnya belum memiliki rate limiter terdistribusi berbasis Redis dengan validasi header proxy tepercaya (`CF-Connecting-IP` / hop `X-Forwarded-For`).

---

## 2. Solusi dan Remediasi yang Diterapkan

### A. Isolasi Cookie 3-Lapis dan Client App (`fix-auth-flow` & `fix-vendor-flow`)

- Menetapkan pemetaan deterministik di `src/modules/auth/session/client-app.ts`: `b2c-storefront` (`aud: larisin:storefront`, prefix `lrs_b2c`) dan `b2b-portal` (`aud: larisin:portal`, prefix `lrs_b2b`).
- Menerapkan **3-Cookie Model** di `AuthCookieService`: `_at` (15m, `Path=/`), `_rt` (30d, `Path=/api/v1/auth`), dan `_sid` (30d, `Path=/`, penanda sesi untuk Edge Middleware), menggunakan prefix `__Host-` / `__Secure-` di produksi.
- Menyelaraskan `SocketAuthService` agar membaca cookie terisolasi per aplikasi saat handshake WebSocket.
- Menambahkan Zero-401 session probe (`GET /api/v1/auth/session`) dan single-flight refresh mutex di klien B2C/B2B, serta bypass strict network-only pada Service Worker.

### B. Penyelarasan `primaryRole` dan Strict Portal Segregation (`fix-vendor-flow`)

- Menjadikan `primaryRole` (dihitung deterministik berdasarkan prioritas di `AuthClaimsService`) sebagai satu-satunya sumber peran utama di seluruh frontend B2B (`host-app`, `remote-admin`, `remote-vendor`).
- Memusatkan aturan isolasi portal pada `src/core/auth/portal-policy.ts` (`isPlatformAdminOrStaff`, `isSuperAdminRole`) dan menegakkannya di `RolesService`, `AuthClaimsService`, `PermissionsGuard`, `AuthService.ssoHandoff` (`403 SELLER_CENTER_NOT_ELIGIBLE`), dan `MediaController`.

### C. Hardening Rate Limiting 3 Lapis (`SECURITY_RATE_LIMITING_2026`)

- Mendaftarkan `ApiRateLimitGuard` secara global (`APP_GUARD`) berbasis Redis dengan *bounded FIFO in-memory fallback* (anti *fail-open* dan anti *Map.clear state-wipe*): `auth_sensitive` (25 req/menit), `transactional_write` (30 req/menit), `mutation` (90 req/menit), `public_read` (240 req/menit), serta `MediaUploadRateLimiter` (15 req/menit/user).
- Menerapkan `resolveTrustedClientIp()` (`src/core/http/client-ip.util.ts`) yang memprioritaskan `CF-Connecting-IP`, menolak `True-Client-IP` secara default, dan mengambil hop kanan terpercaya pada `X-Forwarded-For`.
- Mengembalikan header RFC 9110 `Retry-After` bersama `429 RATE_LIMIT_EXCEEDED`, dengan `retryable = false` di API client frontend.

---

## 3. Verifikasi Hasil

- Pengguna dapat login di B2C dan B2B secara simultan di browser yang sama tanpa saling menimpa sesi maupun memicu *infinite redirect*.
- Pengunjung anonim menghasilkan **0 error 401** di console browser karena boot menggunakan `GET /api/v1/auth/session`.
- Akun Admin/Staf Platform ditolak `403 SELLER_CENTER_NOT_ELIGIBLE` saat mencoba memicu SSO Seller Center dan `403 INSUFFICIENT_PERMISSION` pada endpoint tenant-specific toko.
- Uji beban rate limit mengonfirmasi respons `429` menyertakan header `Retry-After` dan tidak memicu *retry storm* di frontend.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- [Alur Manajemen Sesi, Refresh Token Rotation, dan Logout](../20-business-flows/session-token-refresh-logout.md)
- [Siklus Hidup Token, Refresh Queue, Edge Middleware, dan Cross-Tab Sync](../60-frontend-integration/token-lifecycle-and-refresh-queue.md)
- [Kontrak Integrasi SSO Handoff B2C ke B2B](../60-frontend-integration/b2b-sso-handoff.md)
- [Step-Up OTP dan Strict Portal Segregation UI](../60-frontend-integration/step-up-and-rbac-ui-patterns.md)
- [Kontrol Keamanan dan Rate Limiting](../40-security/security-controls.md)

## 5. Sinkronisasi Splash dan Auth Lintas Klien (2026)

Follow-up pada rancangan `mobile-splash-auth-2026-sync` menyelaraskan implementasi klien dengan kontrak backend:

- Registrasi membatasi password pada 8–72 karakter dan 72 byte UTF-8; validasi server tetap menjadi otoritas. Alur OTP registrasi mengarahkan pengguna ke verifikasi dengan purpose yang tepat.
- Alur reset password memvalidasi token sebelum submit, tidak mengirim email yang diasosiasikan sebagai sumber otorisasi, dan menjaga email/token OTP hanya di memori klien mobile.
- Login mobile mendukung password, OTP, serta challenge 2FA adaptif; trusted-device dikirim melalui header perangkat dan pilihan tepercaya hanya ditawarkan pada purpose yang didukung backend.
- Logout klien B2B meminta scope `current` secara eksplisit, sementara autentikasi browser tetap memakai cookie refresh `HttpOnly`.
- Pemulihan sesi mobile menormalisasi respons `/auth/me` flat dan menolak payload yang tidak memiliki identitas. Detail kontrak endpoint dan batas password tercatat pada [Referensi API Autentikasi](../30-api-reference/auth.md).

Verifikasi follow-up: mobile typecheck dan lint lulus; seluruh 30 suite mobile lulus (140 tes); backend typecheck dan suite hardening auth lulus (12 tes); storefront typecheck dan lint file auth lulus; typecheck seluruh workspace B2B lulus.

## 6. Re-Audit Logout Scoped dan Proteksi Cache (2026-12-06)

- `scope: 'all'` tanpa Access Token hanya diterima jika refresh token terverifikasi cocok dengan identitas dan `jti` sesi masih aktif di Redis. Pemeriksaan Redis bersifat fail-closed; refresh token milik user lain tidak dipakai untuk mencabut sesi.
- Mobile mengecualikan logout dari auto-refresh, membuang cache Query dan state auth sementara saat sesi berakhir/logout, serta menghapus query reset-token saat reset berhasil atau dibatalkan.
- UI mobile mengonfirmasi logout perangkat saat ini, mengunci multi-submit selama request, dan memberi peringatan bila server tidak mengonfirmasi logout meskipun state lokal dibersihkan.
- Verifikasi akhir lintas 4 repositori (2026-12-06): backend auth unit tests **20/20 PASS** & `tsc --noEmit` 0 error; Web B2C storefront & Web B2B (`remote-admin`, `remote-vendor`) `tsc --noEmit` 0 error; Mobile **31/31 suite (151 tes) PASS**, `typecheck` & `eslint` 0 error, serta folder sementara `mobile-splash-auth-2026-sync` & `mobile-splash-auth-2026-reaudit-hardening` dibersihkan.
