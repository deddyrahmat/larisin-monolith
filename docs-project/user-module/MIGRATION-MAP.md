---
title: Peta Migrasi & Verifikasi Dokumen User Module
module: user-module
doc_type: reference
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - docs-project/user-module/README.md
  - src/modules/auth/auth.controller.ts
  - src/modules/user/user.module.ts
  - scripts/seed/seed-user.ts
---

# Peta Migrasi & Verifikasi Dokumen: `user-module`

> **Tujuan**: Memetakan seluruh dokumen legacy di `larisin-monolith/docs/` yang berkaitan dengan **User & Identity Access Management (IAM)** ke dalam struktur baru `docs-project/user-module/`.
> Lembar audit hidup (*living audit sheet*) ini memastikan **tidak ada informasi teknis valid yang terlewat**, sekaligus mengeliminasi duplikasi, kontradiksi, dan informasi usang yang sudah tidak sesuai dengan kode aktual di `src/`.

---

## Matriks Status Pemindahan & Verifikasi Dokumen

| # | Dokumen Legacy (`docs/`) | Dokumen Target (`docs-project/user-module/`) | Status | Keterangan & Hasil Verifikasi Kode |
|---|---|---|:---:|---|
| 1 | `user-module/README.md` | `README.md` | ✅ Verified | Diselaraskan dengan arsitektur monolith aktual (NestJS 12, Prisma 7, HS256, dedicated DB `larisin_users`) |
| 2 | `user-module/00-overview.md` | `00-overview/architecture.md`<br>`00-overview/glossary.md` | ✅ Verified | Ditambah C4 Component diagram, request pipeline, mental model junior dev, dan 22+ istilah glosarium |
| 3 | `user-module/01-database-schema.md` | `10-data-model/erd-and-data-dictionary.md`<br>`10-data-model/redis-keys.md` | ✅ Verified | Diverifikasi 100% terhadap `schema.prisma` (TEXT/TIMESTAMP, tanpa FK palsu di regions) & ditambah 8 key Redis aktif |
| 4 | `user-module/02-business-flows.md` | `20-business-flows/*` (12 file modular) | ✅ Verified | Dipecah per alur, ditambah Strict Portal Segregation, 3-Cookie + Silent Probe, RTR 30s grace, & edge cases |
| 5 | `user-module/03-api-reference.md` | `30-api-reference/*` (9 file modular) | ✅ Verified | Seluruh 25 handler Auth (+ `/auth/session` & `/auth/password`), amplop aktual `ResponseInterceptor`, cURL, & Mobile hybrid auth |
| 6 | `user-module/04-implementation-guide.md` | `50-guides/*` (5 file) | ✅ Verified | Diperbaiki agar 100% copy-pasteable (Windows PowerShell & Bash, `USER_DATABASE_URL`, `node:test`, `@CurrentActor`) |
| 7 | `user-module/fix-filter-permissions.md` | `99-history/2026-fix-filter-permissions.md` | ✅ Verified | Diringkas menjadi record histori akurat (`GET /api/v1/permissions?category=...`) |
| 8 | `PERMISSION_REFERENCE.md` | `40-security/permission-catalog.md` | ✅ Verified | Disinkronkan 100% dengan 56 permissions & 8 system roles di `scripts/seed/seed-user.ts` |
| 9 | `rbac-redesign/00-INDEX.md` s/d `06-guard-architecture.md` (7 file) | `20-business-flows/rbac-authorization.md`<br>`90-decisions/ADR-0002-*.md`<br>`90-decisions/ADR-0008-*.md`<br>`99-history/2026-rbac-redesign.md` | ✅ Verified | Urutan evaluasi `PermissionsGuard` (Strict Portal Segregation dulu!) & aturan taksonomi 2/3-segmen diverifikasi ke kode |
| 10 | `fix-plans/fixing-auth/01-b2c-dual-login-uiux.md` | `60-frontend-integration/b2c-login-experience.md` | ✅ Verified | Seluruh error code disinkronkan ke `error-codes.ts`, ditambah state `PRIVILEGED_2FA_REQUIRED` & UX OTP |
| 11 | `fix-plans/fixing-auth/02-vendor-b2c-to-b2b-sso-flow.md` | `20-business-flows/sso-b2c-to-b2b.md`<br>`60-frontend-integration/b2b-sso-handoff.md` | ✅ Verified | Diselaraskan ke URL fragment `/sso#token=...&next=...`, StrictMode guard, & `SELLER_CENTER_NOT_ELIGIBLE` |
| 12 | `fix-plans/fixing-auth/03-backend-clean-architecture.md` | `00-overview/architecture.md`<br>`30-api-reference/README.md` | ✅ Verified | Envelope `ResponseInterceptor` & `GlobalExceptionFilter` diverifikasi langsung terhadap `src/core/` |
| 13 | `fix-plans/fixing-auth/04-critical-operations-step-up-otp.md` | `20-business-flows/step-up-authentication.md`<br>`60-frontend-integration/step-up-and-rbac-ui-patterns.md`<br>`90-decisions/ADR-0006-*.md` | ✅ Verified | Diselaraskan ke `400 STEP_UP_OTP_REQUIRED`, `otp:data:{email}:CRITICAL_OPERATION`, & 48h cooling-off |
| 14 | `fix-plans/fixing-auth/05-b2c-optimistic-auth-and-cart-sync.md` | `60-frontend-integration/optimistic-auth-and-cart-sync.md`<br>`60-frontend-integration/token-lifecycle-and-refresh-queue.md` | ✅ Verified | Dipulihkan pola Zustand `partialize`, anti-FOUM, non-blocking cart sync, & `BroadcastChannel('larisin-auth')` |
| 15 | `fix-plans/fixing-auth/fixing-auth.md` | `99-history/2026-fixing-auth-blueprint.md` | ✅ Verified | Arsip blueprint historis perbaikan auth |
| 16 | `fix-plans/fix-auth-flow/00-02` & `README.md` (4 file) | `99-history/2026-fix-auth-flow.md`<br>`60-frontend-integration/token-lifecycle-and-refresh-queue.md` | ✅ Verified | RCA + aturan bypass 401 Axios pada `/auth/(login|register|verify-otp)` & path `/api/v1/auth/*` |
| 17 | `migration-plans/plan2-user.md` & `user-service/01-04` (5 file) | `99-history/2026-monolith-migration-user-service.md`<br>`90-decisions/ADR-0003-*.md` | ✅ Verified | Mencakup migrasi ke `USER_CONTRACT` (20 methods) & `AUTH_CONTRACT` (5 methods) |
| 18 | `onboarding/10-security-and-zero-trust/*` (3 file) | *Tetap di `docs/onboarding/` (Link Only dengan catatan monolith)* | ⚠️ Link Only (Legacy Caveat) | Materi konsep dasar era microservice (`user-service:50051`, RS256); acuan implementasi aktif tetap di `docs-project/user-module/` |
| 19 | `SECURITY_RATE_LIMITING_2026.md` | `40-security/security-controls.md`<br>`10-data-model/redis-keys.md` | ✅ Verified | 3-Layer Defense-in-Depth, 4 tier `ApiRateLimitGuard`, Anti-IP-Spoofing, & RFC 9110 `Retry-After` |
| 20 | `SEEDING_AND_MASTER_DATA_GUIDE.md` | `50-guides/local-setup-and-configuration.md`<br>`50-guides/adding-a-new-permission.md` | ✅ Verified | `scripts/seed/seed-user.ts`, `seed-user-regions.ts`, `--only=user,regions`, & akun QA siap pakai |
| 21 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§2) & `api-reference-file-gateway.md` | `20-business-flows/profile-and-avatar.md`<br>`30-api-reference/profile-and-media.md`<br>`60-frontend-integration/optimistic-auth-and-cart-sync.md` | ✅ Verified | Endpoint kanonik `POST /api/v1/media/upload/profile-avatar` (5 MB, 4096×4096, `@IsSafeStorageUrl()`), Crop-First 1:1 & orphan-safe retry |
| 22 | `fix-plans/fix-vendor-flow/*` (9 file — bagian Session/SSO/Claims) | `20-business-flows/session-token-refresh-logout.md`<br>`20-business-flows/sso-b2c-to-b2b.md`<br>`60-frontend-integration/token-lifecycle-and-refresh-queue.md` | ✅ Verified | Isolasi sesi B2C/B2B, `AuthClaimsService`, SSO fragment `#token=`, Next.js 16 Edge Middleware, & Service Worker bypass |
| 23 | `vendor-module/06-vendor-staff-and-audit-flow.md` (bagian RBAC/Staff Invite) | `40-security/permission-catalog.md`<br>`20-business-flows/rbac-authorization.md`<br>`30-api-reference/internal-contract-and-events.md` | ✅ Verified | 5 Preset Vendor Roles, Custom Role Namespace Governance, Reserved Roles, & event `user.staff_invited` |
| 24 | `BENCHMARK_DAN_AUDIT_API_PROBLEM.md` (bagian Regions) | `20-business-flows/address-book-and-regions.md`<br>`30-api-reference/address-and-regions.md` | ✅ Verified | `REGION_DATA_SOURCE=DATABASE` (38 prov / 514 kab-kota / 7.285 kec) + In-Memory Master Cache |
| 25 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` (bagian User DB & Response Timing) | `00-overview/architecture.md`<br>`10-data-model/erd-and-data-dictionary.md`<br>`40-security/data-privacy-and-operations.md` | ✅ Verified | `USER_DATABASE_URL`, `DB_POOL_MAX_USER=3`, `DB_SLOW_QUERY_THRESHOLD_MS=150`, & `x-response-time` |
| 26 | `notification-module/02-04` & `migration-plans/notification-service/04-otp-module.md` (bagian integrasi Auth/OTP) | `30-api-reference/internal-contract-and-events.md`<br>`90-decisions/ADR-0005-*.md` | ✅ Verified | Klarifikasi panggilan langsung `OtpService -> NotificationService` + payload event `user.registered` & `security.alert` |
| 27 | `polyrepo-guide/06-standardized-api-response.md` | `docs-project/CONTRIBUTING-DOCS.md`<br>`30-api-reference/README.md` | ✅ Verified | Amplop respons 100% seragam dengan `ResponseInterceptor.ts` & `GlobalExceptionFilter.ts` |
| 28 | `chat-fixes/01-troubleshooting-resolution-2026.md` (bagian HS256 JWT Monolith) | `00-overview/architecture.md`<br>`90-decisions/ADR-0001-*.md` | ✅ Verified | Konfirmasi penggunaan HS256 (`JWT_SECRET`) di monolith & `SocketAuthService` |

---

## Status Legenda

- ⚪ **Pending**: Belum diproses.
- 🟡 **In-Progress**: Sedang ditulis dan diselaraskan dengan kode.
- 🟢 **Migrated**: Sudah dipindahkan namun belum lolos verifikasi menyeluruh.
- ✅ **Verified**: Telah diverifikasi 100% terhadap kode sumber aktual (`src/` & `scripts/`), bebas kontradiksi, dan lolos validasi format.
- ⚠️ **Link Only (Legacy Caveat)**: Tetap di lokasi lama sebagai bacaan tambahan dengan peringatan perbedaan era arsitektur.
