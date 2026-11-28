---
title: ERD & Kamus Data Relasional User Module
module: user-module
doc_type: reference
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/prisma/user/schema.prisma
  - src/modules/user/repository/user-prisma.service.ts
  - src/core/database/database-pool.helper.ts
  - .env.example
---

# ERD & Kamus Data Relasional User Module

Dokumen ini merupakan spesifikasi terverifikasi kode (*code-verified*) untuk seluruh **12 tabel relasional** pada database PostgreSQL khusus User Module (`larisin_users`, environment variable `USER_DATABASE_URL`, skema PostgreSQL `public`, output Prisma Client `@prisma/client-user`).

> **Catatan Tipe Data Prisma 7 → PostgreSQL**: Pada `src/prisma/user/schema.prisma`, tidak ada deklarasi atribut `@db.VarChar(...)` maupun `@db.Timestamptz`. Oleh karena itu, Prisma memetakan seluruh `String` menjadi **`TEXT`** dan seluruh `DateTime` menjadi **`TIMESTAMP(3)`** (tanpa timezone, disimpan dalam UTC).

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    users ||--o| profiles : "1:1 (onDelete: Cascade)"
    users ||--o{ addresses : "1:N (onDelete: Cascade)"
    users ||--o{ wishlist_items : "1:N (onDelete: Cascade)"
    users ||--o{ user_roles : "1:N (onDelete: Cascade)"
    roles ||--o{ user_roles : "1:N (onDelete: Cascade)"
    roles ||--o{ role_permissions : "1:N (onDelete: Cascade)"
    permissions ||--o{ role_permissions : "1:N (onDelete: Cascade)"

    regions_provinces ||..o{ regions_regencies : "relasi logis (tanpa DB FK)"
    regions_regencies ||..o{ regions_districts : "relasi logis (tanpa DB FK)"
    regions_districts ||..o{ regions_villages : "relasi logis (tanpa DB FK)"

    users {
        TEXT id PK "cuid()"
        TEXT email UK "unique, normalized lowercase"
        TEXT name
        TEXT password "bcryptjs hash (10 rounds)"
        TEXT role "default: CUSTOMER"
        BOOLEAN isActive "default: true"
        TIMESTAMP deletedAt "nullable (soft delete)"
        TIMESTAMP createdAt
        TIMESTAMP updatedAt
    }

    profiles {
        TEXT id PK "cuid()"
        TEXT userId UK,FK "-> users.id"
        TEXT phoneNumber "nullable"
        TIMESTAMP birthDate "nullable"
        TEXT gender "nullable"
        TEXT profileImage "nullable"
        TEXT bio "nullable"
        TIMESTAMP createdAt
        TIMESTAMP updatedAt
    }

    addresses {
        TEXT id PK "cuid()"
        TEXT userId FK "-> users.id (indexed)"
        TEXT label "Home / Office / Other"
        TEXT fullName
        TEXT phoneNumber
        TEXT province
        TEXT city
        TEXT district
        TEXT village
        TEXT provinceCode "nullable"
        TEXT cityCode "nullable"
        TEXT districtCode "nullable"
        TEXT villageCode "nullable"
        TEXT shippingGatewayCityId "nullable"
        TEXT postalCode
        TEXT detail
        TEXT note "nullable"
        BOOLEAN isDefault "default: false"
        TIMESTAMP createdAt
        TIMESTAMP updatedAt
    }

    wishlist_items {
        TEXT id PK "cuid()"
        TEXT userId FK "-> users.id"
        TEXT productId "string ref ke DB product-catalog"
        TIMESTAMP createdAt
    }

    permissions {
        TEXT id PK "uuid()"
        TEXT name UK "resource:action / domain:res:action"
        TEXT description "nullable"
    }

    roles {
        TEXT id PK "uuid()"
        TEXT name
        BOOLEAN isSystem "default: false"
        RoleType type "GLOBAL | TENANT"
        TEXT tenantId "nullable (shp_... untuk custom tenant role)"
    }

    role_permissions {
        TEXT roleId PK,FK "-> roles.id"
        TEXT permissionId PK,FK "-> permissions.id"
    }

    user_roles {
        TEXT id PK "uuid()"
        TEXT userId FK "-> users.id"
        TEXT roleId FK "-> roles.id"
        TEXT tenantId "nullable (NULL=GLOBAL, shp_...=TENANT)"
    }

    regions_provinces {
        TEXT code PK "2 digit Kemendagri"
        TEXT name
    }

    regions_regencies {
        TEXT code PK "4 digit Kemendagri"
        TEXT provinceCode "logis -> regions_provinces.code"
        TEXT name
        TEXT shippingGatewayCityId "nullable"
    }

    regions_districts {
        TEXT code PK "6 digit Kemendagri"
        TEXT regencyCode "logis -> regions_regencies.code"
        TEXT name
    }

    regions_villages {
        TEXT code PK "10 digit Kemendagri"
        TEXT districtCode "logis -> regions_districts.code"
        TEXT name
        TEXT postalCode "nullable"
    }
```

---

## 2. Enum & Nilai yang Diizinkan

| Nama / Kolom | Tipe di Prisma | Nilai Valid / Konvensi | Keterangan |
|---|---|---|---|
| `RoleType` | `enum RoleType` | `GLOBAL`, `TENANT` | Membedakan peran tingkat platform vs peran tingkat toko |
| `users.role` | `String` (default `"CUSTOMER"`) | `"CUSTOMER"`, `"VENDOR_OWNER"`, `"VENDOR_STAFF"`, `"ADMIN"`, `"SUPER_ADMIN"` | Kolom peran dasar/legacy; sumber otorisasi utama tetap `user_roles` + `AuthClaimsService` |
| `profiles.gender` | `String?` | `"MALE"`, `"FEMALE"`, `"OTHER"`, `"Laki-laki"`, `"Perempuan"` | `ProfileService` menerima variasi string Indonesia maupun Inggris |
| `addresses.label` | `String` | `"Home"`, `"Office"`, `"Other"`, `"Rumah"`, `"Kantor"` | Label bebas terstruktur untuk memudahkan pilihan di checkout |

---

## 3. Kamus Data Per Tabel (Dilengkapi Klasifikasi PII UU PDP)

Klasifikasi privasi mengacu pada **UU PDP (UU No. 27 Tahun 2022)**:

- **PII-Sensitif**: Kredensial atau data pribadi spesifik — **dilarang keras** muncul di log/response publik.
- **PII-Umum**: Data identitas pribadi — wajib dijaga aksesnya (anti-IDOR) dan diredaksi di log.
- **Non-PII**: Data referensi, metadata teknis, atau konfigurasi sistem.

### A. Tabel `users` (Model `User`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(cuid())` | Non-PII | Identifier global pengguna (contoh: `cma1b2c3...`) |
| `email` | `String` (`TEXT`) | `UNIQUE`, `NOT NULL` | PII-Umum | Alamat email login, dinormalisasi `toLowerCase().trim()` |
| `name` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Nama lengkap pengguna |
| `password` | `String` (`TEXT`) | `NOT NULL` | PII-Sensitif | Hash `bcryptjs` (10 salt rounds). Tidak pernah dikembalikan di API |
| `role` | `String` (`TEXT`) | `@default("CUSTOMER")` | Non-PII | Role dasar akun |
| `isActive` | `Boolean` | `@default(true)` | Non-PII | Status aktif (`false` jika disuspend admin atau di-soft-delete) |
| `deletedAt` | `DateTime?` (`TIMESTAMP(3)`) | `NULL` | Non-PII | Timestamp *soft delete*. Query aktif wajib menyaring `deletedAt: null` |
| `createdAt` | `DateTime` (`TIMESTAMP(3)`) | `@default(now())` | Non-PII | Waktu pembuatan akun (UTC) |
| `updatedAt` | `DateTime` (`TIMESTAMP(3)`) | `@updatedAt` | Non-PII | Waktu pembaruan terakhir (UTC) |

> [!WARNING] Implementation Note
> Karena `users.email` menggunakan constraint `@unique` penuh (bukan *partial unique index* `WHERE deletedAt IS NULL`), email milik akun yang di-soft-delete tetap menempati slot unik di PostgreSQL dan tidak dapat langsung didaftarkan ulang kecuali melalui prosedur anonimisasi email (`deleted_<id>@anonymized.local`). Lihat [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md).

### B. Tabel `profiles` (Model `Profile`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(cuid())` | Non-PII | Primary key profil |
| `userId` | `String` (`TEXT`) | `UNIQUE`, FK → `users.id` (Cascade) | Non-PII | Relasi `1:1` ke `users` |
| `phoneNumber` | `String?` (`TEXT`) | `NULL` | PII-Umum | Nomor telepon/WhatsApp pengguna |
| `birthDate` | `DateTime?` (`TIMESTAMP(3)`) | `NULL` | PII-Umum | Tanggal lahir pengguna |
| `gender` | `String?` (`TEXT`) | `NULL` | PII-Umum | Jenis kelamin |
| `profileImage` | `String?` (`TEXT`) | `NULL` | PII-Umum | URL/path avatar tervalidasi `@IsSafeStorageUrl()` |
| `bio` | `String?` (`TEXT`) | `NULL` | PII-Umum | Biografi singkat pengguna |
| `createdAt` | `DateTime` (`TIMESTAMP(3)`) | `@default(now())` | Non-PII | Waktu pembuatan record profil |
| `updatedAt` | `DateTime` (`TIMESTAMP(3)`) | `@updatedAt` | Non-PII | Waktu pembaruan profil terakhir |

### C. Tabel `addresses` (Model `Address`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(cuid())` | Non-PII | Primary key alamat |
| `userId` | `String` (`TEXT`) | FK → `users.id` (Cascade), Indexed | Non-PII | Pemilik buku alamat |
| `label` | `String` (`TEXT`) | `NOT NULL` | Non-PII | Label lokasi (`Home`, `Office`, `Other`, dll.) |
| `fullName` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Nama penerima paket |
| `phoneNumber` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Nomor telepon penerima paket |
| `province`, `city`, `district`, `village` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Nama teks wilayah administratif pengiriman |
| `provinceCode`, `cityCode`, `districtCode`, `villageCode` | `String?` (`TEXT`) | `NULL` | Non-PII | Kode wilayah Kemendagri (2/4/6/10 digit) |
| `shippingGatewayCityId` | `String?` (`TEXT`) | `NULL` | Non-PII | Mapping ID kota untuk integrasi kalkulasi ongkir. **Catatan aktual**: pada multi-store checkout aktif, backend `OrderModule` **belum** memanggil RajaOngkir live — melainkan memakai mock `InternalShippingService` dengan perbandingan string murni (`origin !== destination`), sehingga frontend wajib meneruskan `shippingGatewayCityId` (bukan `cityCode` 4-digit Kemendagri) ke `shippingAddressCityCode` agar cocok dengan `Shop.shippingGatewayCityId`. Lihat [Kalkulator Ongkir OrderModule](../../order-module/20-business-flows/shipping-calculator-and-legacy-orders.md) |
| `postalCode` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Kode pos 5 digit |
| `detail` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Alamat detail (nama jalan, nomor rumah, RT/RW) |
| `note` | `String?` (`TEXT`) | `NULL` | PII-Umum | Patokan kurir (warna pagar, dekat masjid, dll.) |
| `isDefault` | `Boolean` | `@default(false)` | Non-PII | Menandai alamat utama default untuk checkout |
| `createdAt` | `DateTime` (`TIMESTAMP(3)`) | `@default(now())` | Non-PII | Waktu pembuatan alamat |
| `updatedAt` | `DateTime` (`TIMESTAMP(3)`) | `@updatedAt` | Non-PII | Waktu pembaruan terakhir |

### D. Tabel `wishlist_items` (Model `WishlistItem`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(cuid())` | Non-PII | Primary key item wishlist |
| `userId` | `String` (`TEXT`) | FK → `users.id` (Cascade) | Non-PII | Pemilik wishlist |
| `productId` | `String` (`TEXT`) | `NOT NULL`, Indexed | Non-PII | Referensi string ke DB `larisin_products` (tanpa DB FK lintas modul) |
| `createdAt` | `DateTime` (`TIMESTAMP(3)`) | `@default(now())` | Non-PII | Waktu ditambahkan (diproyeksikan sebagai `wishlistedAt` di REST API) |

### E. Tabel RBAC (`permissions`, `roles`, `role_permissions`, `user_roles`)

**Tabel `permissions` (Model `Permission`):**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(uuid())` | Non-PII | UUID permission |
| `name` | `String` (`TEXT`) | `UNIQUE`, `NOT NULL` | Non-PII | Identifier izin (contoh: `user:read`, `order:read_all`, `wallet:bank:manage`) |
| `description` | `String?` (`TEXT`) | `NULL` | Non-PII | Deskripsi fungsi izin untuk tampilan UI Admin/Seller |

**Tabel `roles` (Model `Role`):**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(uuid())` | Non-PII | UUID role |
| `name` | `String` (`TEXT`) | `NOT NULL` | Non-PII | Nama role (contoh: `Super Admin`, `Vendor Owner`, `Keuangan Toko`) |
| `isSystem` | `Boolean` | `@default(false)` | Non-PII | Jika `true`, role bawaan sistem tidak dapat dimodifikasi atau dihapus |
| `type` | `RoleType` | `NOT NULL` (`GLOBAL` \| `TENANT`) | Non-PII | Menentukan apakah role berlaku global platform atau lingkup toko |
| `tenantId` | `String?` (`TEXT`) | `NULL` | Non-PII | `NULL` untuk role sistem/global; berisi `shopId` (`shp_...`) untuk custom role toko |

**Tabel `role_permissions` (Model `RolePermission`):**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `roleId` | `String` (`TEXT`) | Composite PK, FK → `roles.id` (Cascade) | Non-PII | Referensi role |
| `permissionId` | `String` (`TEXT`) | Composite PK, FK → `permissions.id` (Cascade) | Non-PII | Referensi permission |

**Tabel `user_roles` (Model `UserRole`):**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(uuid())` | Non-PII | UUID penugasan role |
| `userId` | `String` (`TEXT`) | FK → `users.id` (Cascade) | Non-PII | Referensi pengguna |
| `roleId` | `String` (`TEXT`) | FK → `roles.id` (Cascade) | Non-PII | Referensi role |
| `tenantId` | `String?` (`TEXT`) | `NULL` | Non-PII | `NULL` untuk role `GLOBAL`. **WAJIB berisi `shopId` (`shp_...`)** untuk role `TENANT` — jangan pernah diisi `userId` (`usr_...`) |

### F. Tabel Master Wilayah Indonesia (`regions_*`)

Seluruh tabel wilayah dikelola oleh `RegionsModule` dan di-seed melalui `scripts/seed/seed-user-regions.ts`. Secara skema, 4 tabel ini memodelkan hierarki penuh Kemendagri (**38 provinsi, 514 kabupaten/kota, 7.285 kecamatan**, dan kelurahan/desa); namun pada implementasi seed offline lokal saat ini, fixture `scripts/seed/fixtures/indonesia-regions.json` menyemai subset terkurasi (**38 provinsi, 38 kabupaten/kota [seluruhnya memiliki `shippingGatewayCityId`], 49 kecamatan, dan 31 kelurahan**). Tidak ada relasi `@relation` DB FK antar-tabel wilayah di `schema.prisma`; keterkaitan bersifat logis menggunakan kode Kemendagri.

| Tabel | Kolom | Tipe Prisma / PG | Constraint | Keterangan |
|---|---|---|---|---|
| `regions_provinces` | `code`, `name` | `String` (`TEXT`) | `code` PK | Kode provinsi 2 digit (contoh: `31` DKI Jakarta) |
| `regions_regencies` | `code`, `provinceCode`, `name`, `shippingGatewayCityId` | `String` (`TEXT`), `shippingGatewayCityId` nullable | `code` PK | Kode kab/kota 4 digit; `shippingGatewayCityId` nullable untuk integrasi ongkir (saat ini dipakai frontend untuk disamakan dengan `Shop.shippingGatewayCityId` pada mock `InternalShippingService` — bukan lookup RajaOngkir live; lihat [Kalkulator Ongkir OrderModule](../../order-module/20-business-flows/shipping-calculator-and-legacy-orders.md)) |
| `regions_districts` | `code`, `regencyCode`, `name` | `String` (`TEXT`) | `code` PK | Kode kecamatan 6 digit |
| `regions_villages` | `code`, `districtCode`, `name`, `postalCode` | `String` (`TEXT`), `postalCode` nullable | `code` PK | Kode desa/kelurahan 10 digit; `postalCode` nullable |

---

## 4. Strategi Indexing & Koneksi Pool PostgreSQL

### A. Daftar Index & Unique Constraints (`schema.prisma`)

| Tabel | Deklarasi Prisma | Tujuan Optimasi Query |
|---|---|---|
| `users` | `@unique` pada `email` | Pencarian login & validasi duplikat email O(log n) |
| `profiles` | `@unique` pada `userId` | Relasi `1:1` profil per pengguna |
| `addresses` | `@@index([userId])` | Pengambilan daftar buku alamat pengguna saat checkout |
| `wishlist_items` | `@@unique([userId, productId])` | Mencegah duplikasi favorit produk yang sama |
| `wishlist_items` | `@@index([userId, createdAt(sort: Desc)])` | Paginasi wishlist terurut terbaru tanpa filesort |
| `wishlist_items` | `@@index([productId])` | Lookup jumlah/daftar wishlist per produk |
| `permissions` | `@unique` pada `name` | Lookup idempoten saat seeding & otorisasi |
| `role_permissions` | `@@id([roleId, permissionId])` | Composite PK join table RBAC |
| `user_roles` | `@@unique([userId, roleId, tenantId])` | Mencegah penugasan role ganda pada tenant yang sama |

> [!WARNING] Implementation Note
> Tabel `regions_regencies`, `regions_districts`, dan `regions_villages` saat ini **belum memiliki DB index** pada `provinceCode`, `regencyCode`, dan `districtCode`. Performa tetap sangat cepat (~1ms) karena `RegionsService` menggunakan *In-Memory Master Cache* di RAM proses monolith.

### B. Konfigurasi Connection Pool (`UserPrismaService`)

Dikonfigurasi melalui `src/core/database/database-pool.helper.ts` dan `.env.example`:

- **Connection String**: `USER_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public"`
- **Pool Sizing Asimetris**: `DB_POOL_MAX_USER=3`, `DB_POOL_MIN_DEFAULT=1`
- **Timeouts**: `DB_POOL_IDLE_TIMEOUT_MS=30000`, `DB_POOL_CONNECTION_TIMEOUT_MS=5000`
- **Slow Query Profiler**: `DB_SLOW_QUERY_THRESHOLD_MS=150` (mencatat warning jika query melebihi 150ms)
