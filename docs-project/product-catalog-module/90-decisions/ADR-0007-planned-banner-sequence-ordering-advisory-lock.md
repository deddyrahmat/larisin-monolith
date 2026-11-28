---
title: "ADR-0007: Pengurutan Banner Promo ▲/▼ dengan pg_advisory_xact_lock(735202601)"
module: product-catalog-module
doc_type: adr
status: proposed
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/prisma/product-catalog/schema.prisma
  - src/core/exceptions/error-codes.ts
---

# ADR-0007: Pengurutan Banner Promo `▲/▼` dengan `pg_advisory_xact_lock(735202601)`

> [!NOTE] Status: Planned / RFC v1.0 (`promo-banner-ordering-2026`)
> ADR ini berstatus **`proposed`** karena fitur `promo-banner-ordering-2026` belum diimplementasikan di codebase `larisin-monolith` maupun `b2b-workspace` per 2026-11-24. Ketika implementasi selesai dan lolos QA, cukup ubah front-matter `status: proposed` menjadi `status: accepted`, hapus kotak catatan ini, dan tambahkan `domain/banner-sequence.policy.ts` ke `source_of_truth`.

## Context and Problem Statement

Pada implementasi `BannersService` saat ini, mengubah urutan tampil dua Hero Banner aktif di Admin Portal (`/promotions/promos`) mengharuskan langkah manual berbelit: Admin harus membuka modal edit banner A, mengubah `sequence` ke angka sementara agar tidak ditolak *Active Sequence Collision Guard*, menyimpan, mengedit banner B, lalu mengedit kembali banner A.

Selain lambat secara UX, terdapat 4 celah teknis pada alur urutan saat ini:

1. **Race Condition Multi-Admin**: Pemeriksaan konflik urutan aktif (`findFirst`) dan mutasi (`create`/`update`) tidak dibungkus transaksi maupun lock, sehingga dua admin yang menyimpan bersamaan dapat menghasilkan duplikasi `sequence` pada banner `ACTIVE`.
2. **Celah Urutan (*Gap*) Pasca-Hapus**: Menghapus banner di urutan `#2` menyisakan urutan `1, 3, 4, 5` tanpa normalisasi otomatis.
3. **Urutan Non-Deterministik**: Query hanya memakai `orderBy: { sequence: 'asc' }` tanpa *tie-breaker* `createdAt ASC, id ASC`.
4. **Dampak Keterbatasan Aksesibilitas & Paginasi**: Pengurutan lintas halaman (baris #10 di Halaman 1 ↔ baris #11 di Halaman 2) tidak dapat dilakukan dengan *drag-and-drop* biasa di satu halaman tabel.

---

## Decision Drivers

- **Konkurensi Deterministik & Bebas Deadlock**: Menjamin dua atau lebih admin yang menggeser banner bersamaan selalu menghasilkan urutan rapat `1..N` tanpa *lost update* dan tanpa *deadlock*.
- **Zero Schema Migration untuk Lock**: Tidak menambah tabel lock baru atau dependensi Redis lock tambahan di `larisin_products`.
- **Aksesibilitas & Lintas Halaman Paginasi**: Mendukung navigasi keyboard (WCAG 2.1 AA), bekerja mulus lintas halaman paginasi (`page 1 ↔ page 2`), dan nol dependensi NPM baru di `remote-admin`.
- **Clean Architecture & Pure Domain Policy**: Memisahkan kalkulasi swap & *auto-healing* `1..N` ke pure function (`domain/banner-sequence.policy.ts`) tanpa import NestJS/Prisma agar mudah di-unit-test.

---

## Considered Options

- **Opsi 1**: **Tombol Shortcut `▲/▼`** (`<BannerSequenceCell />`) memanggil **`PATCH /api/v1/admin/banners/:id/sequence`** (`{ direction: 'UP' | 'DOWN' }`), diserialisasi di PostgreSQL menggunakan **`SELECT pg_advisory_xact_lock(735202601)`** di dalam `prisma.$transaction`, dengan pure domain policy `computeBannerSequenceSwap()` + `normalizeContiguousBannerSequences()`, urutan deterministik 3 tingkat (`sequence ASC, createdAt ASC, id ASC`), dan 3 kode error baru (`BANNER_NOT_FOUND`, `BANNER_SEQUENCE_OUT_OF_BOUNDS`, `BANNER_SEQUENCE_CONFLICT`).
- **Opsi 2**: **Drag-and-Drop (`@dnd-kit`)** yang mengirim array penuh urutan ID (`PUT /api/v1/admin/banners/reorder { orderedIds: string[] }`) dengan *optimistic locking* kolom `version`.
- **Opsi 3**: Mempertahankan edit angka `sequence` manual di modal dengan menambahkan *partial unique index* saja di database.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena secara serentak menyelesaikan UX 1-klik, dukungan lintas halaman paginasi, aksesibilitas keyboard WCAG 2.1 AA, nol dependensi frontend baru, serta konkurensi atomik 100% bebas deadlock di PostgreSQL menggunakan `pg_advisory_xact_lock(735202601)`.

### Positive Consequences

- **Atomik & Bebas Deadlock**: `SELECT pg_advisory_xact_lock(735202601)` otomatis dilepaskan PostgreSQL saat transaksi `COMMIT` atau `ROLLBACK`, mensinkronkan seluruh mutasi urutan (`reorderSequence`, `remove`, serta `create`/`update`) secara deterministik.
- **Auto-Healing Rapat `1..N` Minimal Write**: Setiap swap atau penghapusan otomatis merapatkan celah (`1, 3, 5` → `1, 2, 3`) dan hanya mengirim `UPDATE` untuk baris yang nilainya berubah.
- **UX Instan & Aman Lintas Halaman**: `useReorderBannerSequence` melakukan *Optimistic UI* `0 ms` pada halaman yang sama (termasuk sinkronisasi langsung `HeroSliderPreview.tsx`) dan *defer + refetch* bersih saat menukar lintas halaman paginasi, dengan 5 lapis pengaman (*Global Boundary*, *Sort/Filter Guard*, *Platform-Only RBAC `promotion:manage`*, *Single-Flight Lock*, *Advisory Lock*).
- **Extensible Direction Contract**: Enum `direction` (`UP` | `DOWN`) mudah diperluas ke `TOP` | `BOTTOM` di v1.1 tanpa *breaking change*.

### Negative Consequences

- **Serialisasi Penuh di Level Tabel Banner**: Seluruh mutasi urutan banner dieksekusi antre satu per satu di dalam transaksi; namun karena volume tabel `banners` sangat kecil (puluhan baris) dan durasi transaksi `< 10 ms`, antrean ini tidak berdampak pada throughput publik (`GET /api/v1/banners` tidak mengambil advisory lock).
- **Memindahkan 5 Posisi Butuh 5 Klik**: Untuk perpindahan jauh (mis. `#8` → `#1`), tombol `▲` membutuhkan beberapa klik; mitigasi tersedia melalui ekstensi `TOP`/`BOTTOM` atau input angka di modal edit.
- **Keterlambatan Propagasi B2C Maks 60 Detik (v1.0)**: Meskipun `BannersService.invalidateCache()` langsung mengosongkan RAM backend dalam `0 ms`, beranda B2C menggunakan Next.js ISR `revalidate = 60` sehingga publik melihat urutan baru paling lama 60 detik kemudian.
- **Revisit Trigger**: Bila bisnis mewajibkan propagasi `0 detik` ke beranda B2C publik, tambahkan webhook *On-Demand Revalidation* (`revalidateTag`) pada fase v1.1; bila jumlah banner aktif melebihi 30 slide, tambahkan aksi `TOP` / `BOTTOM` atau mode *jump-to-position*.

---

## Pros and Cons of the Options

### Opsi 1: Shortcut `▲/▼` + `pg_advisory_xact_lock(735202601)` (Terpilih)

- **Good**, karena bekerja lintas halaman paginasi, ramah keyboard/screen reader, bebas dependensi frontend baru, tahan *race condition* multi-admin, dan otomatis merapikan urutan `1..N`.
- **Bad**, karena kurang cepat dibanding *drag-and-drop* bila ingin memindahkan baris melompati banyak posisi sekaligus.

### Opsi 2: Drag-and-Drop (`@dnd-kit`) + Bulk `orderedIds[]`

- **Good**, karena memindahkan baris jauh dalam satu gestur visual di desktop.
- **Bad**, karena tidak bisa menggeser lintas halaman paginasi, membutuhkan paket NPM baru, lebih sulit diakses lewat keyboard/layar sentuh, dan rawan menolak seluruh payload saat 2 admin mengedit bersamaan (*version conflict*).

### Opsi 3: Tetap Edit Manual Angka + Partial Unique Index Saja

- **Good**, karena perubahan kode sangat kecil.
- **Bad**, karena mempertahankan UX menyakitkan (3 kali buka modal hanya untuk menukar 2 banner) dan tidak menormalisasi celah setelah hapus banner.

---

## Tautan Terkait

- Alur Bisnis Banner & Spesifikasi RFC: [banner-management-and-ordering.md](../20-business-flows/banner-management-and-ordering.md)
- Kontrak API `PATCH /admin/banners/:id/sequence`: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- Panduan UI `<BannerSequenceCell />` & Kamus 12 String UX: [b2b-admin-banner-and-category-ui.md](../60-frontend-integration/b2b-admin-banner-and-category-ui.md)
- Sejarah RFC & Baseline Audit Keamanan: [2026-promo-banner-ordering-rfc-and-security-audit.md](../99-history/2026-promo-banner-ordering-rfc-and-security-audit.md)
