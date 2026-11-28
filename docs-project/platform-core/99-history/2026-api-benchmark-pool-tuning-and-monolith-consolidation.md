---
title: "Record Histori: Benchmark API 2026, Asymmetric Pool Tuning, dan Penutupan Arsip Polyrepo Microservices"
module: platform-core
doc_type: history
status: resolved
incident_date: 2026-04-01
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/database/database-pool.helper.ts
  - src/modules/regions/regions.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - scripts/seed/fixtures/indonesia-regions.json
  - docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md
  - docs/update_docs.py
  - .env.example
---

# Record Histori: Benchmark API 2026, Asymmetric Pool Tuning, dan Penutupan Arsip Polyrepo Microservices

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Inisiatif / Audit**: `2026-04` (dikonsolidasikan & diverifikasi ulang terhadap kode aktual pada `2026-11-28`)
- **Status**: Selesai (*Resolved & Archived*)
- **Ringkasan**: Setelah konsolidasi 9 domain layanan dari arsitektur polyrepo microservices menjadi **Larisin Modular Monolith**, tim engineering melakukan audit performa menggunakan **Autocannon** (`20 concurrent connections` selama `10 detik` per endpoint) serta menyetel ulang konfigurasi `pg.Pool` asimetris. Dokumen ini mengarsipkan bukti benchmark tersebut sekaligus menutup secara formal paket dokumentasi legacy era microservices yang kini telah digantikan oleh `docs-project/platform-core/`.

---

## 2. Hasil Benchmark Autocannon (4 Endpoint — Before vs After)

Pengujian beban lokal dijalankan pada `larisin-monolith` untuk memetakan bottleneck kritis pada jalur baca utama (*critical read path* & *checkout*):

| Endpoint API | Kondisi | Throughput (RPS) | Avg Latency | Max / p97.5 Latency | Error Rate | Ringkasan Temuan |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `/api/v1/regions/provinces` | **Sebelum** | `107 req/s` | `95.5 ms` | `1.327 ms` (max) | **4.6% (48 gagal)** | Mode `PROXY` ke `wilayah.id` ditolak SSL (`SSL alert number 80`) di bawah 20 koneksi konkuren. |
| `/api/v1/regions/provinces` | **Sesudah** | **`1.337 req/s`** | **`14.4 ms`** | **`67 ms` (max)** | **0% (15.000 sukses)** | **12.5× lebih cepat, 0% error** setelah beralih ke `REGION_DATA_SOURCE=DATABASE` + in-memory cache. |
| `/api/v1/products?limit=10` | **Sebelum** | `121 req/s` | `163.7 ms` | `405 ms` (max) | `0%` | *Sequential scan* pada `COUNT(*)` dan 4 query relasional beruntun tanpa cache. |
| `/api/v1/products?limit=10` | **Sesudah** | **`446 req/s`** | **`44.2 ms`** | **`101 ms` (p97.5)** | **0% (4.000+ sukses)** | **3.7× lebih cepat, latensi rata-rata turun 73%** lewat composite index + in-memory catalog cache (TTL 30 detik). |
| `/api/v1/banners` | **Baseline** | **`470 req/s`** | **`41.9 ms`** | `136 ms` (max) | `0%` | Sehat & responsif pada baseline. |
| `/api/v1/categories` | **Baseline** | **`207 req/s`** | **`95.6 ms`** | `234 ms` (max) | `0%` | Stabil pada baseline. |

---

## 3. Analisis Akar Masalah & Solusi yang Diterapkan

### A. Bottleneck `/api/v1/regions/provinces` (Potensi Kegagalan Checkout)

- **Akar Masalah**: Default `REGION_DATA_SOURCE` sebelumnya memanggil API eksternal `https://wilayah.id/api/provinces.json` (mode `PROXY`). Di bawah 20 koneksi simultan, server pihak ketiga menolak handshake SSL sehingga 4.6% permintaan gagal.
- **Solusi**:
  1. Mengubah default `dataSource` di `src/modules/regions/regions.service.ts:27-30` menjadi `'DATABASE'`.
  2. Menambahkan *in-memory memoization* (`provincesCache`, `regenciesCache`, `districtsCache`, `villagesCache`) sehingga bacaan berulang dilayani langsung dari RAM tanpa membebani PostgreSQL.

> [!WARNING] Implementation Note
> **Verifikasi Aktual Jumlah Baris Fixture `indonesia-regions.json`**
>
> Dokumen benchmark lama (`docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md:28`) mengklaim database memuat `38` provinsi, `514` kabupaten/kota, dan `7.285` kecamatan. Hasil verifikasi langsung terhadap berkas fixture aktual di repositori (`scripts/seed/fixtures/indonesia-regions.json`) menunjukkan bahwa fixture lokal saat ini hanya memuat:
>
> - **`provinces`**: `38` baris
> - **`regencies`**: `38` baris (bukan `514`)
> - **`districts`**: `49` baris (bukan `7.285`)
> - **`villages`**: `31` baris
>
> Fixture tersebut adalah sampel representatif untuk pengembangan lokal dan pengujian cepat, bukan data penuh Kemendagri seluruh Indonesia. Untuk produksi, pastikan impor dataset administratif lengkap dilakukan ke tabel `regions_*` di `larisin_users`.

### B. Bottleneck `/api/v1/products?limit=10` (Relational Waterfall)

- **Akar Masalah**: Query paginasi `COUNT(*)` memicu *sequential scan* dan Prisma menjalankan 4 query relasional (`products`, `variants`, `images`, `categories`) berulang setiap detik.
- **Solusi**:
  1. Menambahkan composite index pada `products` (`("deletedAt", "isActive", "createdAt" DESC)` dan `("shopId", "deletedAt", "isActive")`).
  2. Menambahkan *Public Catalog In-Memory Cache* (`catalogCache` ber-TTL `30 detik`, kapasitas `200` key) di `src/modules/product-catalog/service/product-catalog.service.ts:31-56` dengan invalidasi otomatis (`invalidateCatalogCache()`) setiap kali produk dibuat, diperbarui, atau dihapus.

### C. Pembuktian 25.000 Request Zero Pool Exhaustion

- Sepanjang seluruh rangkaian load test bertubi-tubi (`> 25.000` total request), PostgreSQL **tidak pernah mengalami *connection pool exhaustion*** atau kebocoran memori.
- Pada saat benchmark April 2026 dijalankan, `ProductCatalog` diuji dengan `max: 4` dan modul lain `max: 2–3`. Pada kode aktual saat ini (`.env.example:27-38` dan `src/modules/product-catalog/repository/product-prisma.service.ts:22`), kapasitas `ProductCatalog` telah ditingkatkan ke **`max: 6`** dengan **`DB_POOL_IDLE_TIMEOUT_MS=30000`** untuk memberi headroom lebih besar pada trafik baca katalog. *(Catatan: lihat temuan P1 #7 di [Security Controls](../40-security/security-controls.md) mengenai duplikasi 5× `UserPrismaService` yang perlu dikonsolidasikan menjadi singleton).*

---

## 4. Penutupan Formal Arsip Legacy Polyrepo & Microservices

Seiring rampungnya konsolidasi dokumentasi ke `docs-project/platform-core/`, seluruh paket dokumen legacy berikut dinyatakan **ditutup / diarsipkan secara formal (*superseded*)** dan tidak lagi menjadi rujukan operasional maupun onboarding:

| Direktori / Berkas Legacy (`docs/`) | Jumlah Berkas | Alasan Penutupan | Pengganti Resmi (*Living Documentation*) |
| :--- | :---: | :--- | :--- |
| `docs/polyrepo-guide/` | 8 | Menjelaskan arsitektur polyrepo, private npm registry (Verdaccio), dan setup multi-repo yang sudah dipensiunkan. | [Arsitektur Platform Core](../00-overview/architecture.md), [Fresh Bootstrap & Docker Seeding](../20-business-flows/fresh-bootstrap-and-docker-seeding.md), [ADR-0001](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) |
| `docs/perbaikan-microservice/` | 10 | Catatan fase remediasi historis untuk cluster microservices (Kong, Konga, gRPC, Kafka, registry privat). | [ADR-0001](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md), [Security Controls & Tech Debt Backlog](../40-security/security-controls.md) |
| `docs/new-service-guide/` | 7 | Panduan scaffolding microservice terpisah yang tidak relevan untuk penambahan modul di monolith. | [Adding a New Monolith Module](../50-guides/adding-a-new-monolith-module.md) |
| `docs/onboarding/` (bab microservice `01–13`) | 40 | Berisi kurikulum NestJS 11, Kong Gateway (`05-*`), gRPC (`06-*`), Apache Kafka (`07-*`), dan RS256 (`10-*`). Seluruh prinsip abadi (*Clean Architecture*, *Readiness Gate*, *Golden Rules*, *Incident Response*) telah dimodernisasi. | [Junior Developer Onboarding](../50-guides/junior-developer-onboarding.md), [Incident Response & Operations](../40-security/incident-response-and-operations.md), [Common Pitfalls](../50-guides/common-pitfalls.md) |
| `docs/update_docs.py` | 1 | Skrip Python sekali pakai untuk mem-patch blok ERD di `docs/vendor-module/01-database-schema.md` menggunakan path absolut Windows lokal. Tidak dibutuhkan lagi. | [Vendor Module ERD & Data Dictionary](../../vendor-module/10-data-model/erd-and-data-dictionary.md) |
| `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md` | 1 | Snapshot benchmark April 2026 (telah dikonsolidasikan utuh ke dokumen histori ini dengan koreksi fakta kode). | Dokumen ini & [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md) |

---

## 5. Tautan Dokumen Spesifikasi yang Berlaku

- Arsitektur & Glosarium: [Arsitektur Platform Core](../00-overview/architecture.md)
- Data Model & Pooling: [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md) dan [Seeding & Master Data](../10-data-model/seeding-and-master-data.md)
- Keputusan Arsitektur: [ADR-0001](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) dan [ADR-0002](../90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md)
- Peta Migrasi Lengkap: [MIGRATION-MAP.md](../MIGRATION-MAP.md)
