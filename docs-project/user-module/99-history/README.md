---
title: Record Histori Audit, Insiden, dan Perbaikan — User Module
module: user-module
doc_type: history-index
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/user/controller/roles.controller.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Record Histori Audit, Insiden, dan Perbaikan — User Module

Direktori ini mengarsipkan ringkasan *Root Cause Analysis (RCA)*, keputusan remediasi, dan hasil verifikasi historis pada sub-sistem User, Autentikasi, dan RBAC di Larisin Monolith. Seluruh dokumen di sini bersifat **catatan historis (*point-in-time archive*)** — untuk kontrak API dan panduan implementasi yang berlaku saat ini, selalu rujuk tautan *Living Documentation* pada tabel di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Insiden / Inisiatif | Ruang Lingkup & Sumber Lama yang Dikonsolidasikan | Status | Living Documentation Terkait |
|---|---|---|:---:|---|
| [2026-fix-auth-flow.md](./2026-fix-auth-flow.md) | 2026-04 | Isolasi cookie B2C vs B2B (`fix-auth-flow`), isolasi sesi & handoff Seller Center (`fix-vendor-flow`), serta hardening rate limiting 3 lapis (`SECURITY_RATE_LIMITING_2026`) | Resolved | [Token Lifecycle & Refresh Queue](../60-frontend-integration/token-lifecycle-and-refresh-queue.md), [Security Controls](../40-security/security-controls.md) |
| [2026-fixing-auth-blueprint.md](./2026-fixing-auth-blueprint.md) | 2026-05 | Blueprint autentikasi terpadu: Dual-Option Login B2C, SSO Ticket Handoff, Step-Up OTP, dan Optimistic Auth State (`fixing-auth/01..05`) | Resolved | [B2C Login Experience](../60-frontend-integration/b2c-login-experience.md), [B2B SSO Handoff](../60-frontend-integration/b2b-sso-handoff.md), [Step-Up & RBAC UI](../60-frontend-integration/step-up-and-rbac-ui-patterns.md) |
| [2026-rbac-redesign.md](./2026-rbac-redesign.md) | 2026-03 | Audit inkonsistensi 27 permission lama, redesain taksonomi RBAC multi-segmen, dan refaktor `PermissionsGuard` (`rbac-redesign/00..06`) | Resolved | [Katalog Permission](../40-security/permission-catalog.md), [ADR-0008](../90-decisions/ADR-0008-permission-taxonomy-redesign.md) |
| [2026-fix-filter-permissions.md](./2026-fix-filter-permissions.md) | 2026-03 | Perbaikan filter `?category=`, pencarian, pengurutan, dan paginasi server-side pada `GET /api/v1/permissions` (`fix-filter-permissions.md`) | Resolved | [Roles & Permissions API](../30-api-reference/roles-and-permissions.md) |
| [2026-monolith-migration-user-service.md](./2026-monolith-migration-user-service.md) | 2026-02 | Konsolidasi polyrepo `user-service` ke `larisin-monolith`, penggantian gRPC dengan `IUserContract`, dan migrasi upload media ke File Gateway | Resolved | [Arsitektur User Module](../00-overview/architecture.md), [ADR-0003](../90-decisions/ADR-0003-in-process-contract-replaces-grpc.md) |

---

## Ringkasan Konsolidasi Arsip Legacy (`docs/`)

Sebagai referensi auditor teknis, dua paket dokumentasi besar lain yang memengaruhi modul User & Auth telah dikonsolidasikan langsung ke living docs dan dirangkum dalam [2026-fix-auth-flow.md](./2026-fix-auth-flow.md):

1. **`docs/fix-plans/fix-vendor-flow/` (00–07)**: Menuntaskan tabrakan cookie B2C ↔ B2B, peran `primaryRole` deterministik, *Strict Portal Segregation* (`portal-policy.ts`), alur SSO Hash Fragment `/sso#token=...&next=...`, dan *Unified Stateless Media Engine* (`POST /api/v1/media/upload/:context`).
2. **`docs/SECURITY_RATE_LIMITING_2026.md`**: Menuntaskan proteksi *defense-in-depth* 3 lapis (Cloudflare WAF → Next.js Edge Middleware → `ApiRateLimitGuard` Redis + bounded FIFO fallback), anti-IP-spoofing (`resolveTrustedClientIp`), dan penanganan `429 RATE_LIMIT_EXCEEDED` dengan `Retry-After` serta `retryable = false`.
