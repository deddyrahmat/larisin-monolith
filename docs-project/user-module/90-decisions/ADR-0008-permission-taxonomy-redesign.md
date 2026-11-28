---
title: "ADR-0008: Standarisasi Taksonomi Hak Akses Multi-Segmen dengan Super-Permission Domain"
module: user-module
doc_type: adr
status: accepted
owner: "@security-team"
last_reviewed: 2026-11-23
source_of_truth:
  - scripts/seed/seed-user.ts
  - src/core/guards/permissions.guard.ts
  - src/modules/user/service/roles.service.ts
  - src/modules/user/controller/roles.controller.ts
---

# ADR-0008: Standarisasi Taksonomi Hak Akses Multi-Segmen dengan Super-Permission Domain

## Context and Problem Statement

Sebelum redesain RBAC, string permission yang tersebar di seeder database, decorator `@RequirePermissions()`, dan UI Admin Panel tidak seragam: tercampur antara huruf kapital (`USER.READ`), pemisah garis bawah (`Manage_Users`, `Order_Process`), dan sebagian permission yang didekorasikan di controller (seperti `order:process` dan `order:ship`) tidak ada di master data database. Akibatnya, merchant sah terkena `403 Forbidden` saat memproses pesanan, dan halaman manajemen hak akses di Admin Panel kesulitan mengelompokkan permission per domain.

---

## Decision Drivers

- **Prediktabilitas penamaan**: Developer harus dapat menebak nama permission untuk domain baru tanpa membaca seluruh database.
- **Granularitas sub-resource dan pembedaan lingkup Global vs Tenant**: Sistem harus bisa membedakan izin membaca pesanan milik satu toko (`order:read`) dari izin membaca seluruh pesanan platform (`order:read_all`), serta operasi sub-resource kritis seperti rekening bank (`wallet:bank:manage`) dan persetujuan penarikan (`wallet:withdrawal:approve`).
- **Dukungan Super-Permission Domain**: Pemegang izin penuh domain (`<domain>:manage` / `<domain>:manage_all` atau `shop:manage` di dalam tenant) tidak perlu didaftarkan satu per satu ke puluhan aksi granular baru.
- **Filter kategori yang konsisten**: `RolesService.findAllPermissions()` harus dapat mengelompokkan kategori permission secara deterministik dari segmen pertama (`name.split(':')[0]`).

---

## Considered Options

- **Opsi 1**: Nama permission bebas/legacy campuran (`Manage_Users`, `VIEW_ORDERS`, `shop_edit`).
- **Opsi 2**: Format 2 segmen kaku `<domain>:<action>` tanpa sub-resource maupun penanda lingkup `_all`.
- **Opsi 3**: Taksonomi huruf kecil berpemisah titik dua (`:`) mendukung **2 segmen `<domain>:<action>`**, **3 segmen `<domain>:<resource>:<action>`**, akhiran lingkup **`_all`** untuk lintas-tenant global, serta **Super-Permission Domain** di `PermissionsGuard`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 (Taksonomi Multi-Segmen `<domain>:<action>` / `<domain>:<resource>:<action>` + Akhiran `_all` + Super-Permission Domain)**.

### Pola Penamaan Resmi Terverifikasi di `scripts/seed/seed-user.ts`

| Pola Format | Kapan Digunakan | Contoh Nyata di `seed-user.ts` |
|---|---|---|
| `<domain>:<action>` (2 segmen) | Aksi standar pada resource utama domain | `user:read`, `user:create`, `user:manage`, `role:read`, `vendor:approve`, `product:create`, `order:process`, `order:ship`, `chat:reply`, `staff:manage` |
| `<domain>:<resource>:<action>` (3 segmen) | Aksi granular pada sub-resource berisiko tinggi | `shop:courier:manage`, `wallet:bank:manage`, `wallet:withdrawal:request`, `wallet:withdrawal:approve` |
| `<domain>:<action>_all` (akhiran `_all`) | Hak akses global admin lintas seluruh tenant/toko (membedakan dari izin tenant bernama mirip) | `order:read_all`, `order:manage_all`, `product:read_all`, `product:manage_all`, `wallet:read_all`, `blog:read_all`, `report:read_all`, `report:export_all` |

### Evaluasi Super-Permission di `PermissionsGuard` (`src/core/guards/permissions.guard.ts`)

Guard mengekstrak `const [domain] = action.split(':')` lalu menerapkan aturan perluasan berikut:

- **Di dalam lingkup Tenant (`isTenantSpecific: true` + `shopId`)**: Izin terpenuhi jika `tenant_permissions[shopId]` berisi `action` persis, **`${domain}:manage`**, atau **`shop:manage`**.
- **Di dalam lingkup Global**: Izin terpenuhi jika `global_permissions` berisi `action` persis, **`${domain}:manage`**, atau **`${domain}:manage_all`**.
- **Fallback Lintas Tenant**: Jika rute tidak mensyaratkan `shopId` spesifik, guard memeriksa apakah ada tenant mana pun yang memiliki `action` atau `${domain}:manage`.

### Positive Consequences

- **Zero ambiguity antara izin Admin Global vs Tenant**: `order:read` (pesanan toko sendiri) jelas terpisah dari `order:read_all` (semua pesanan marketplace), mencegah kebocoran izin saat nama domain sama.
- **Granularitas tinggi pada fitur finansial**: Pemilik toko dapat memberi staf peran *Keuangan Toko* izin `wallet:withdrawal:request` tanpa memberi izin `wallet:bank:manage` (mengubah nomor rekening bank).
- **Ekstraksi kategori otomatis**: `RolesService.extractPermissionCategory()` cukup mengambil segmen sebelum `:` pertama untuk menggerakkan filter `?category=` pada `GET /api/v1/permissions`.
- **Skalabilitas role admin**: Menambahkan aksi baru di domain `user` (misal `user:export`) otomatis tercakup oleh pemilik `user:manage` tanpa migrasi massal.

### Negative Consequences

- **Risiko *over-privilege* dari super-permission**: Memberikan `<domain>:manage` atau `shop:manage` otomatis meloloskan aksi baru yang ditambahkan di masa depan pada domain tersebut; tim harus berhati-hati sebelum menyertakan `*:manage` pada peran staf non-owner.
- **Wajib sinkronisasi antara seed, database produksi, dan decorator controller**: Karena permission disimpan di tabel `permissions` PostgreSQL, setiap penambahan permission baru di controller wajib disertai migrasi/upsert ke database (lihat panduan [Menambahkan Permission Baru](../50-guides/adding-a-new-permission.md)).
- **Aturan khusus di filter kategori legacy**: `RolesService.findAllPermissions()` masih harus memelihara percabangan khusus untuk `category=vendor|shop` (menggabungkan `vendor:` dan `shop:`) serta `category=system` (menggabungkan `manage_` legacy dan `setting:`).

---

## Pros and Cons of the Options

### Opsi 1: Nama Permission Bebas / Legacy

- **Baik, karena** tidak memerlukan skrip migrasi data awal.
- **Buruk, karena** memicu bug 403 diam-diam akibat typo kapitalisasi dan menyulitkan audit keamanan maupun filter UI Admin.

### Opsi 2: 2 Segmen Kaku Tanpa Sub-Resource dan `_all`

- **Baik, karena** aturan regex validasi string paling sederhana.
- **Buruk, karena** tidak cukup ekspresif untuk membedakan aksi sensitif dalam satu domain (misalnya `wallet:bank:manage` vs `wallet:withdrawal:request` vs `wallet:withdrawal:approve`) atau memisahkan akses baca milik toko vs seluruh platform.

### Opsi 3: Multi-Segmen + Akhiran `_all` + Super-Permission Domain (Dipilih)

- **Baik, karena** ekspresif untuk kebutuhan marketplace multi-tenant, selaras langsung dengan `PermissionsGuard`, dan mudah dikelompokkan oleh `GET /api/v1/permissions?category=...`.
- **Buruk, karena** menuntut kedisiplinan tim untuk mendaftarkan setiap string baru ke seeder & migrasi produksi serta menghindari pemberian `*:manage` secara sembarangan.
