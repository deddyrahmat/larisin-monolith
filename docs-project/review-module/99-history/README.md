---
title: "Indeks Record Histori & Audit — Review Module"
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
---

# Indeks Record Histori & Audit — Review Module

Direktori ini mencatat kronologi migrasi arsitektur, RFC perbaikan alur ulasan, evolusi sinkronisasi frontend dan upload media, serta laporan audit keamanan forensik untuk `review-module`. Dokumen di sini bersifat **catatan historis (*point-in-time record*)** — untuk spesifikasi operasional terkini, selalu rujuk dokumen hidup di direktori `00-overview/` hingga `60-frontend-integration/`.

---

## Daftar Record Histori

| Dokumen | Tanggal | Status | Ringkasan |
| --- | --- | --- | --- |
| [2026-monolith-migration-review-service.md](./2026-monolith-migration-review-service.md) | 2026-02-25 | `resolved` | Migrasi standalone `review-service` ke Larisin Modular Monolith, insiden kontrak event `order.completed` → `suborder.completed`, migrasi ke `FileUploaderService` & `EventEmitter2`, serta penghapusan `RedisService`. |
| [2026-fix-flow-review-product-rfc-and-status.md](./2026-fix-flow-review-product-rfc-and-status.md) | 2026-10-07 | `in-progress` | Ringkasan 9 isu audit dari RFC *Fix Flow Review Produk* beserta matriks jujur **Sudah Diimplementasikan vs Masih Tertunda** per 2026-11-24. |
| [2026-four-tier-zero-polling-eligibility-sync.md](./2026-four-tier-zero-polling-eligibility-sync.md) | 2026-10-24 | `resolved` | Eliminasi tombol Refresh manual dan *polling* pada `/account/orders` melalui *Synchronous Event Barrier* (`emitAsync`), *optimistic patching*, `BroadcastChannel`, dan WebSocket push. |
| [2026-review-media-multipart-and-proxy-evolution.md](./2026-review-media-multipart-and-proxy-evolution.md) | 2026-10-25 | `resolved` | Evolusi upload media ulasan menuju *Decoupled Upload* + penambahan proxy `/video/part` dan *deterministic part fallback* untuk mengatasi kendala CORS `ETag` MinIO. |
| [2026-review-security-and-rbac-gap-audit.md](./2026-review-security-and-rbac-gap-audit.md) | 2026-11-24 | `open` | Baseline audit forensik keamanan & RBAC `review-module` (P0–P3) lengkap dengan bukti file/baris kode dan rencana remediasi terukur. |

---

## Tautan ke Dokumen Hidup

- Gambaran & Arsitektur: [Overview Modul](../README.md) · [Arsitektur](../00-overview/architecture.md)
- Kontrak API Terkini: [Indeks API Reference](../30-api-reference/README.md)
- Panduan Integrasi Frontend: [B2C Order-Review Sync](../60-frontend-integration/b2c-order-review-sync-and-wizard.md) · [B2B Vendor & Admin UI](../60-frontend-integration/b2b-vendor-and-admin-review-ui.md)
- Keputusan Arsitektur: [Indeks ADR](../90-decisions/README.md)
