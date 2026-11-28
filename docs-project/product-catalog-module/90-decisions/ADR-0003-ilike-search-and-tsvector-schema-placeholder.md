---
title: "ADR-0003: Pencarian ILIKE Aktif dan Kolom search_vector sebagai Placeholder FTS"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/prisma/product-catalog/schema.prisma
---

# ADR-0003: Pencarian `ILIKE` Aktif dan Kolom `search_vector` sebagai Placeholder FTS

## Context and Problem Statement

Skema Prisma `src/prisma/product-catalog/schema.prisma` mencantumkan kolom `searchVector Unsupported("tsvector")? @map("search_vector")` yang dahulu dirancang untuk PostgreSQL Full-Text Search (FTS) berbasis raw SQL dan database trigger. Namun, repositori `larisin-monolith` saat ini **tidak menyimpan folder `migrations/`** dan menyinkronkan skema dengan `prisma db push` — di mana trigger SQL kustom dan indeks `GIN(search_vector)` tidak otomatis dibuat oleh Prisma.

Jika `ProductCatalogService.findAll()` dan `ProductCatalogService.search()` dipaksa memanggil raw SQL `ts_rank(search_vector, to_tsquery(...))` pada database yang tidak memiliki trigger pengisi `search_vector`, pencarian akan mengembalikan hasil kosong atau gagal dengan error runtime.

---

## Decision Drivers

- **Keandalan Pencarian Out-of-the-Box**: Pencarian wajib langsung bekerja setelah `prisma db push` dan `pnpm run seed -- --only=product` di seluruh mesin developer tanpa setup trigger manual.
- **Kesederhanaan Prisma Type-Safe Query**: Menggabungkan filter pencarian dengan seluruh predikat lain (`isActive`, `deletedAt`, `categoryId`, `shopId`, `minPrice`, `maxPrice`, `hasDiscount`) dalam satu query Prisma standar tanpa raw SQL rawan bug.
- **Kesiapan Evolusi Skema**: Mempertahankan kolom `search_vector` di skema agar transisi ke PostgreSQL FTS (`GIN` index + `pg_trgm`) di masa depan tidak merusak definisi tabel.

---

## Considered Options

- **Opsi 1**: Menggunakan **Prisma `contains` (`mode: 'insensitive'` → PostgreSQL `ILIKE`)** pada kolom `name` dan `description` sebagai mesin pencarian aktif, sambil mempertahankan `search_vector` sebagai *schema placeholder* yang tidak dikueri.
- **Opsi 2**: Menggunakan Raw SQL PostgreSQL FTS (`to_tsvector` / `to_tsquery` / `ts_rank`) dengan trigger SQL manual dan fallback `ILIKE`.
- **Opsi 3**: Memperkenalkan mesin pencarian eksternal khusus (Meilisearch / Elasticsearch) yang disinkronkan via event `product.*`.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena memberikan keandalan 100% di seluruh lingkungan lokal dan produksi pada skala katalog ratusan hingga beberapa ribu SKU tanpa menambah dependensi infrastruktur baru atau raw SQL yang rapuh terhadap `prisma db push`.

### Positive Consequences

- Pencarian autocomplete (`GET /api/v1/products/search?q=`) dan filter katalog (`GET /api/v1/products?search=`) selalu berjalan deterministik, mendukung pencocokan *substring* bebas (*partial match* di tengah kata seperti `"phone"` mencocokkan `"iPhone"`), dan aman dari SQL injection via query Prisma terparameterisasi.
- Tidak memerlukan pemeliharaan trigger PostgreSQL manual maupun sinkronisasi indeks eksternal.

### Negative Consequences

- **Batas Skalabilitas `ILIKE`**: Query `ILIKE '%keyword%'` tanpa indeks `pg_trgm` melakukan pemindaian baris (*sequential/index filter scan*) yang akan melambat saat jumlah produk aktif melewati ~20.000–50.000 SKU.
- **Tanpa Peringkat Relevansi & Toleransi Typo**: Tidak mendukung *relevance ranking* (`ts_rank`), pembobotan judul vs deskripsi, maupun toleransi salah ketik (*fuzzy search*).
- **Potensi Kebingungan Developer**: Keberadaan kolom `search_vector` di `schema.prisma` tanpa trigger dapat mengecoh engineer baru agar mengira FTS sudah aktif (termasuk klaim lama di dokumentasi legacy yang kini sudah diluruskan).
- **Revisit Trigger**: Ketika jumlah produk aktif melampaui **10.000 SKU**, atau p95 latensi `/products/search` melebihi **200 ms**, atau tim bisnis meminta *typo tolerance* & ranking relevansi, aktifkan migrasi SQL terkendali dengan `pg_trgm` + `GIN(search_vector)` atau adopsi Meilisearch (memanfaatkan event `product.created`/`updated`/`deleted` yang sudah dipancarkan).

---

## Pros and Cons of the Options

### Opsi 1: Prisma `ILIKE` Aktif + `search_vector` Placeholder (Terpilih)

- **Good**, karena 100% kompatibel dengan alur `prisma db push`, aman dari SQL injection, mendukung substring match alami untuk nama produk gadget/SKU, dan nol overhead operasional.
- **Bad**, karena tidak memiliki *relevance score* dan tidak efisien di skala puluhan ribu hingga jutaan SKU tanpa `pg_trgm`.

### Opsi 2: Raw SQL PostgreSQL FTS + Trigger Manual

- **Good**, karena mendukung ranking relevansi `ts_rank` dan sangat cepat dengan indeks `GIN`.
- **Bad**, karena mudah rusak pada alur `prisma db push` tanpa pipeline migrasi SQL, tidak cocok untuk *substring* tengah kata tanpa `pg_trgm`, dan memaksa *hydration* relasi (`images`, `variants`, `category`) secara manual terpisah.

### Opsi 3: Mesin Pencarian Eksternal (Meilisearch / Elasticsearch)

- **Good**, karena menghadirkan pencarian *typo-tolerant*, *faceting*, dan *instant search* kelas enterprise.
- **Bad**, karena menambah komponen infrastruktur berbayar, kompleksitas konsistensi eventual, dan berlebihan (*over-engineering*) untuk ukuran katalog saat ini (~480 produk seed).

---

## Tautan Terkait

- Alur Discovery & Pencarian: [catalog-discovery-search-and-sovereignty.md](../20-business-flows/catalog-discovery-search-and-sovereignty.md)
- Referensi API Produk & Search: [products-and-search.md](../30-api-reference/products-and-search.md)
- ERD & Kamus Data (`search_vector`): [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
