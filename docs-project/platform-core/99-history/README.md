---
title: Record Histori Benchmark, Audit, dan Konsolidasi — Platform Core
module: platform-core
doc_type: history-index
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/database/database-pool.helper.ts
  - src/modules/regions/regions.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md
---

# Record Histori Benchmark, Audit, dan Konsolidasi — Platform Core

Direktori ini mengarsipkan catatan historis (*point-in-time records*) hasil pengujian beban (*load test*), audit performa, dan penutupan formal dokumentasi era polyrepo/microservice pada lapisan **Platform Core** di **Larisin Modular Monolith**. Untuk konfigurasi, kontrak API, dan panduan operasional yang berlaku hari ini, selalu rujuk dokumen hidup (*living documentation*) pada tautan terkait.

---

## Indeks Catatan Histori Platform Core

| Dokumen Histori | Tanggal Inisiatif | Ruang Lingkup & Arsip yang Dikonsolidasikan | Status | Living Documentation Terkait |
| :--- | :---: | :--- | :---: | :--- |
| [2026-api-benchmark-pool-tuning-and-monolith-consolidation.md](./2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) | 2026-04 | Benchmark Autocannon 4 endpoint (`/regions/provinces`, `/products?limit=10`, `/banners`, `/categories`), bukti 25.000 request tanpa *pool exhaustion*, serta penutupan arsip `polyrepo-guide/`, `perbaikan-microservice/`, `new-service-guide/`, bab microservice `onboarding/`, dan `update_docs.py` | Resolved | [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md), [Junior Developer Onboarding](../50-guides/junior-developer-onboarding.md), [Adding a New Monolith Module](../50-guides/adding-a-new-monolith-module.md), [ADR-0001](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) |

---

## Dokumen Terkait

- [Platform Core Index](../README.md)
- [Migration Map](../MIGRATION-MAP.md)
- [ADR Platform Core](../90-decisions/README.md)
