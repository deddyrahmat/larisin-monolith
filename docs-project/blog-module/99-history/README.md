---
title: "Indeks Record Histori & Audit — Blog Module"
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/repository/blog-prisma.service.ts
---

# Indeks Record Histori & Audit — Blog Module

Direktori ini menyimpan catatan kronologi migrasi arsitektur dari standalone microservice ke Modular Monolith serta laporan audit keamanan dan query forensik (*point-in-time records*) untuk `blog-module`. Untuk spesifikasi operasional dan kontrak API yang berlaku saat ini, selalu rujuk dokumen hidup pada direktori `00-overview/` hingga `60-frontend-integration/`.

---

## Daftar Record Histori

| Dokumen | Tanggal | Status | Ringkasan |
| --- | --- | --- | --- |
| [2026-monolith-migration-blog-service.md](./2026-monolith-migration-blog-service.md) | 2026-02-26 | `resolved` | Konsolidasi migrasi standalone `blog-service` ke Larisin Modular Monolith: penghapusan `ClientKafka` menuju `EventEmitter2`, pemisahan upload biner ke `BlogMediaController`, transisi ke `BlogPrismaService` + `JwtAuthGuard`, serta akar masalah hilangnya guard pada controller media. |
| [2026-blog-security-and-query-audit-baseline.md](./2026-blog-security-and-query-audit-baseline.md) | 2026-11-24 | `open` | Baseline audit forensik keamanan dan query `blog-module` (P0–P3): unguarded `BlogMediaController`, Stored XSS, Path Traversal `:blogId`, bug `OR` pada `findAllPublic`, kebocoran email admin pada `authorName`, serta backlog remediasi terukur. |

---

## Tautan ke Dokumen Hidup

- Gambaran & Arsitektur: [Overview Modul](../README.md) · [Arsitektur](../00-overview/architecture.md)
- Kontrak API Terkini: [Indeks API Reference](../30-api-reference/README.md)
- Keamanan & RBAC: [Permission Catalog](../40-security/permission-catalog.md) · [Security Controls](../40-security/security-controls.md)
- Integrasi Frontend: [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) · [B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
- Keputusan Arsitektur: [Indeks ADR](../90-decisions/README.md)
