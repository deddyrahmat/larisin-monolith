---
title: "Architectural Decision Records (ADR) — Product Catalog Module"
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# Architectural Decision Records (ADR) — Product Catalog Module

Direktori ini mendokumentasikan seluruh keputusan arsitektur signifikan (*Architectural Decision Records*) pada `product-catalog-module` di **Larisin Monolith**. Setiap dokumen mengikuti format standar **MADR 4.0** (*Markdown Any Decision Records*) dengan pemisahan jelas antara keputusan aktif (`accepted`) dan rancangan siap-promosi (`proposed`).

---

## Siklus Hidup ADR (*Lifecycle Workflow*)

```mermaid
flowchart LR
    Proposed["proposed (Draft RFC / Siap Promosi)"] --> Accepted["accepted (Berlaku di Produksi)"]
    Proposed --> Rejected["rejected (Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated (Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded (Digantikan ADR Baru)"]
```

### Aturan Pemeliharaan ADR

1. **Jangan menghapus file ADR lama**: Bila keputusan berubah secara fundamental (misalnya migrasi dari in-memory cache ke Redis terdistribusi atau pengaktifan penuh FTS `tsvector`), buat ADR baru dengan nomor urut berikutnya (`ADR-0008-...`) lalu ubah status ADR lama menjadi `superseded` disertai tautan penggantinya.
2. **Promosi ADR `proposed` → `accepted`**: Untuk [ADR-0007](./ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) (`promo-banner-ordering-2026`), begitu implementasi `PATCH /api/v1/admin/banners/:id/sequence` dan `pg_advisory_xact_lock(735202601)` digabungkan ke codebase, cukup ubah front-matter `status: proposed` menjadi `status: accepted` dan perbarui `source_of_truth`.
3. **100% Terverifikasi Kode**: Setiap ADR mencantumkan *Context*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (positif & negatif), *Pros and Cons*, serta catatan implementasi jujur terhadap kode aktual.

---

## Indeks Keputusan Arsitektur (7 ADR)

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
| --- | --- | :---: | --- | --- |
| [ADR-0001](./ADR-0001-product-contract-and-presenter-boundary.md) | Batas Kontrak `PRODUCT_CONTRACT` dan Pemetaan Murni `ProductPresenter` | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0002](./ADR-0002-in-memory-catalog-cache-and-composite-indexes.md) | In-Memory Catalog & Banner Cache dengan 13 Indeks Komposit PostgreSQL | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0003](./ADR-0003-ilike-search-and-tsvector-schema-placeholder.md) | Pencarian `ILIKE` Aktif dan Kolom `search_vector` sebagai Placeholder FTS | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0004](./ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md) | Kebijakan Eksklusivitas Kanal *Mobile-Only Flash Sale* vs Web `/promo` | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0005](./ADR-0005-soft-delete-and-staff-attribution-denormalization.md) | Soft Delete Produk, Atribusi 8 Kolom Staf, dan Denormalisasi `shopName` | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0006](./ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md) | Unggah Media Terpisah ke File Gateway dan Smart Aspect-Aware Hero Rendering | `accepted` | 2026-11-24 | `@team-catalog` |
| [ADR-0007](./ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) | Pengurutan Banner Promo `▲/▼` dengan `pg_advisory_xact_lock(735202601)` | `proposed` | 2026-11-24 | `@team-catalog` |

---

## Tautan Terkait

- Landing Page Modul: [README.md](../README.md)
- Arsitektur Modul: [architecture.md](../00-overview/architecture.md)
- Histori Migrasi, Benchmark & Audit: [99-history/README.md](../99-history/README.md)
