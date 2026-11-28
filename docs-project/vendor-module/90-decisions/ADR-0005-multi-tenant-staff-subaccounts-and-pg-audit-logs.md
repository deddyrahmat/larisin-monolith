---
title: "ADR-0005: Sub-Akun Staf Multi-Tenant (Double-Job), Strict Portal Segregation & Audit Log 180 Hari di PostgreSQL"
module: vendor-module
doc_type: adr
status: accepted
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/core/auth/portal-policy.ts
  - src/prisma/vendor/schema.prisma
---

# ADR-0005: Sub-Akun Staf Multi-Tenant (Double-Job), Strict Portal Segregation & Audit Log 180 Hari di PostgreSQL

---

## Context and Problem Statement

Seiring bertumbuhnya penjual kelas menengah dan *official store* di Larisin, satu pemilik toko tidak lagi mengelola operasional sendirian (gudang, CS, keuangan, admin katalog). Kebutuhan ini memunculkan empat tantangan arsitektur:

1. **Berbagi Kata Sandi Pemilik Toko**: Tanpa sub-akun resmi, pemilik toko membagikan email & password utamanya kepada karyawan sehingga tidak ada akuntabilitas dan karyawan dapat mengakses rekening pencairan.
2. **Staf Lintas Toko (*Double-Job*) & Peran Kustom Terisolasi**: Seorang admin operasional atau agensi *enabler* sering membantu lebih dari satu toko, sementara toko besar butuh peran kustom tanpa boleh mengakses peran kustom milik toko lain ataupun mengambil alih izin sensitif pemilik.
3. **Konflik Kepentingan Admin Platform**: Insiden 2026-10-03 membuktikan bahwa mencampur akun Admin Platform dengan kepemilikan toko menimbulkan kebocoran hak akses dan risiko *conflict of interest*.
4. **Penyimpanan & Retensi Audit Trail**: Setiap mutasi staf (ubah harga, diskon, proses order, pecat staf) harus dapat diaudit, dicari, difilter, dan diekspor ke XLSX/CSV tanpa mengotori Object Storage (MinIO) dengan jutaan file log teks kecil.

---

## Decision Drivers

- **Prinsip Least Privilege & Tenant Isolation**: Hak staf di Toko A tidak boleh bocor ke Toko B; izin kedaulatan pemilik (`wallet:bank:manage`, `staff:manage`) wajib tidak dapat didelegasikan ke peran kustom.
- **Anti-Conflict-of-Interest (Shopee 2026 Standard)**: Pemisahan tegas antara akun operasional Platform Admin/Staf dan akun Penjual/Staf Toko.
- **Query Audit Cepat & Terukur**: Pencarian dan ekspor audit log harus mendukung filter multi-kolom terindeks tanpa membebani MinIO ataupun memicu *table lock* saat pembersihan berkala.
- **Tata Kelola Dinamis Platform**: Kuota staf, kuota peran kustom, masa berlaku undangan, dan retensi audit harus dapat diatur lewat `PlatformSettings` dengan dukungan *override* per toko.

---

## Considered Options

- **Opsi 1**: Satu user hanya boleh terikat ke satu toko (`userId @unique` di `ShopMember`) + menyimpan log aktivitas sebagai file JSON harian di MinIO.
- **Opsi 2**: Mengizinkan Admin Platform memiliki toko sendiri dengan fitur *portal switcher* + menyimpan audit log permanen tanpa retensi di PostgreSQL.
- **Opsi 3**: **`ShopMember` Multi-Tenant (`@@unique([shopId, userId])`)**, **5 Preset Role + Custom Roles via `USER_CONTRACT` (17-permission whitelist + System-Guarded `wallet:bank:manage` & `staff:manage`)**, **Strict Portal Segregation (`portal-policy.ts`)**, serta **`ShopActivityLog` 180 Hari di PostgreSQL dengan Chunked Rolling Purge Cron (2.000 baris/batch + Redis Distributed Lock)**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Multi-Tenant `ShopMember` (Double-Job) + Custom Roles Terisolasi + Strict Portal Segregation + PostgreSQL Audit Trail 180 Hari**.

### Detail Implementasi Berjalan

1. **Multi-Tenant `ShopMember` & Undangan Dual-Path**:
   - Constraint `@@unique([shopId, userId])` di `src/prisma/vendor/schema.prisma` memungkinkan satu `userId` bekerja di beberapa toko dengan peran independen (`tenant_permissions[shopId]` pada JWT).
   - Undangan staf (`ShopStaffInvitation`) menyimpan `tokenHash` (SHA-256) dengan kedaluwarsa dinamis (default 72 jam), mendukung dua jalur: aktivasi mandiri kandidat baru (`POST /vendors/staff/invitations/activate` yang langsung menerbitkan cookie `lrs_b2b_*`) atau terima undangan akun eksisting (`POST /vendors/staff/invitations/accept`).
2. **5 Preset Role & Custom Roles via `USER_CONTRACT`**:
   - 5 preset sistem (`Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`) didefinisikan di `src/modules/vendor/domain/vendor-preset-roles.ts`.
   - Peran kustom disimpan pada `UserModule` melalui `USER_CONTRACT` dengan ruang nama terisolasi per `tenantId = shopId`, melindungi 8 nama peran sistem (*reserved names*), dan membatasi izin hanya pada **17 izin whitelist vendor** (secara keras memblokir `wallet:bank:manage`, `staff:manage`, dan seluruh izin global admin).
   - Perubahan nama peran kustom melakukan *cascade update* ke `shop_members.roleNameSnapshot` dan undangan `PENDING`.
3. **Strict Portal Segregation (`src/core/auth/portal-policy.ts`)**:
   - `isPlatformAdminOrStaff()` ditegakkan di `VendorService.registerShop()`, `getMyOnboarding()`, `getShopByUserId()`, `VendorStaffService.getShopContext()`, `inviteStaff()`, `acceptInvitation()`, `ShopOwnershipGuard`, `MediaController`, dan `VendorMediaController`. Akun Admin/Staf Platform ditolak dengan `403 SELLER_CENTER_NOT_ELIGIBLE` atau `SHOP_ACCESS_DENIED`.
4. **Audit Trail 180 Hari di PostgreSQL + Chunked Purge Cron**:
   - MinIO dibatasi ketat hanya untuk aset biner media; seluruh audit aktivitas ditulis asinkron via `ShopAuditPublisher` → `ShopActivityAuditListener` ke tabel `shop_activity_logs` dengan indeks komposit `(shopId, createdAt DESC)` dan `(shopId, category, createdAt DESC)`.
   - Kueri `getActivityLogs()` dan `exportActivityLogs()` (maks 5.000 baris, *in-memory buffer* XLSX/CSV) otomatis membatasi jendela default ke **30 hari terakhir** bila `startDate`/`endDate` kosong.
   - `VendorMaintenanceScheduler` (`@Cron('0 30 2 * * *')`, 02:30 harian) menggunakan Redis Distributed Lock (`lock:vendor:maintenance-scheduler`, TTL 1.800s) untuk menandai undangan `EXPIRED` dan menghapus `ShopActivityLog` > 180 hari (dari `PLATFORM_SETTINGS_CONTRACT`) dalam potongan **2.000 baris per batch** dengan jeda `100ms`.

### Positive Consequences

- Staf dapat bekerja lintas toko secara aman tanpa kebocoran izin antar-tenant.
- Risiko konflik kepentingan Admin Platform membuka/memanipulasi toko sendiri tereliminasi di lapisan kode.
- Query audit log dan ekspor laporan XLSX/CSV sangat cepat, transaksional, dan tidak meninggalkan sampah file di MinIO.
- Pembersihan data 180 hari aman untuk multi-instance deployment berkat Redis Distributed Lock dan jeda I/O 100ms.

### Negative Consequences

- Perubahan izin peran kustom bersifat *eventually consistent* terhadap Access Token JWT yang sudah terbit (maksimal hingga token di-refresh / 15 menit).
- Penambahan baris audit di PostgreSQL membutuhkan pemantauan ukuran tabel dan *autovacuum* pada toko bervolume tinggi.

> [!WARNING] Implementation Note
> Dua catatan detail kode berjalan yang perlu diketahui maintainer:
> 1. Pada `ShopOwnershipGuard` (`src/modules/vendor/guards/shop-ownership.guard.ts` L34–36), jika `shop` tidak ditemukan, guard mengembalikan `false` — pada NestJS, `canActivate() === false` langsung menghasilkan `403 Forbidden` (bukan meneruskan ke controller untuk `404 Not Found` seperti komentar kode).
> 2. Pada `VendorStaffService.getShopContext()` (L1134), `permissions` staf memanggil `resolvePermissionsForRole(membership.roleNameSnapshot)` tanpa mengambil izin peran kustom dari `USER_CONTRACT`; untuk staf dengan peran kustom, sumber kebenaran otorisasi riil tetap klaim JWT `tenant_permissions[shopId]`.

---

## Pros and Cons of the Options

### Opsi 1: Single-Shop Staff (`userId @unique`) + Log JSON di MinIO

- **Pro**: Skema tabel staf lebih sederhana dan beban penyimpanan PostgreSQL lebih kecil.
- **Kontra**: Tidak mendukung model *enabler*/*double-job* standar e-commerce; pencarian, filter kategori, dan ekspor rentang tanggal atas ribuan file JSON di MinIO sangat lambat dan mahal.

### Opsi 2: Portal Switcher Admin ↔ Vendor + Audit Tanpa Retensi

- **Pro**: Memudahkan admin internal untuk menguji fitur toko menggunakan akun yang sama.
- **Kontra**: Risiko tinggi *conflict of interest* dan insiden kebocoran sesi seperti kasus `usr_admin_001`; tabel log tumbuh tak terbatas tanpa retensi hingga menurunkan performa DB.

### Opsi 3: Multi-Tenant `ShopMember` + Strict Portal Segregation + PostgreSQL Audit 180 Hari (Terpilih)

- **Pro**: Memenuhi standar enterprise Shopee/Tokopedia 2026; terisolasi ketat antar-tenant dan antar-portal; audit trail terindeks cepat dengan pembersihan otomatis aman.
- **Kontra**: Memerlukan sinkronisasi lintas modul antara `VendorModule` (`larisin_vendors`) dan `UserModule` (`larisin_users`) via `USER_CONTRACT`.
