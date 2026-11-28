---
title: "Record Histori Migrasi, Benchmark & Audit — Product Catalog Module"
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
---

# Record Histori Migrasi, Benchmark & Audit — Product Catalog Module

Direktori ini mengarsipkan catatan historis (*point-in-time records*) mengenai migrasi arsitektur dari layanan terpisah ke Modular Monolith, hasil pengujian beban (*benchmark*) dan perbaikan paginasi promosi vendor, serta status baseline RFC `promo-banner-ordering-2026` dan audit keamanan P0–P3 per 2026-11-24.

> [!NOTE]
> Seluruh berkas di direktori `99-history/` bersifat **rekaman historis**. Untuk spesifikasi aktif yang berlaku saat ini, selalu rujuk *Living Documentation* pada kolom tautan di tabel berikut.

---

## Indeks Catatan Histori (3 Rekaman)

| Dokumen Histori | Periode / Tanggal | Ruang Lingkup & Arsip Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
| --- | --- | --- | :---: | --- |
| [2026-monolith-migration-product-catalog.md](./2026-monolith-migration-product-catalog.md) | 2026-Q1 | Konsolidasi layanan katalog ke `larisin-monolith`: pembersihan Kafka → `EventEmitter2` di `category.service.ts`, penggantian gRPC → `PRODUCT_CONTRACT`, dan pemisahan `ProductMediaController` (`migration-plans/plan-product.md`) | `resolved` | [Arsitektur](../00-overview/architecture.md), [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md), [ADR-0001](../90-decisions/ADR-0001-product-contract-and-presenter-boundary.md) |
| [2026-catalog-performance-benchmark-and-banner-pagination.md](./2026-catalog-performance-benchmark-and-banner-pagination.md) | 2026-Q2 | Optimasi performa Autocannon (`121 → 446 req/s`, latensi `-73%`) via 13 indeks komposit + in-memory cache (`BENCHMARK_DAN_AUDIT_API_PROBLEM.md`) & peningkatan paginasi/sort `GET /banners` untuk `/promotions` vendor (`vendor-module/fix-filter-promo-vendor.md`) | `resolved` | [Caching & Redis Keys](../10-data-model/caching-and-redis-keys.md), [B2B Vendor Catalog & Promo UI](../60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md), [ADR-0002](../90-decisions/ADR-0002-in-memory-catalog-cache-and-composite-indexes.md) |
| [2026-promo-banner-ordering-rfc-and-security-audit.md](./2026-promo-banner-ordering-rfc-and-security-audit.md) | 2026-11-24 | Status perencanaan RFC `promo-banner-ordering-2026` v1.0 (termasuk roadmap 3 hari & kriteria QA) sekaligus baseline audit forensik keamanan & inventori (P0–P3) | `open` | [Banner Management & Ordering](../20-business-flows/banner-management-and-ordering.md), [Security Controls](../40-security/security-controls.md), [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) |

---

## Tautan Terkait

- Peta Migrasi Dokumentasi Legacy: [MIGRATION-MAP.md](../MIGRATION-MAP.md)
- Indeks Keputusan Arsitektur (ADR): [90-decisions/README.md](../90-decisions/README.md)
- Landing Page Modul: [README.md](../README.md)
