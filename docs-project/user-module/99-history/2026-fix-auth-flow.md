---
title: "Record Histori: Perbaikan Alur Autentikasi, Isolasi Sesi B2C/B2B, dan Hardening Rate Limiting"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-04-15
owner: "@tech-lead"
last_reviewed: 2026-11-23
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
