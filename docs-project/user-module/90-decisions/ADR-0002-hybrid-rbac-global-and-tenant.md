---
title: "ADR-0002: Model Otorisasi Hibrida Multi-Tenant RBAC dan Strict Portal Segregation"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/user/service/roles.service.ts
  - src/prisma/user/schema.prisma
---

# ADR-0002: Model Otorisasi Hibrida Multi-Tenant RBAC dan Strict Portal Segregation

## Context and Problem Statement

Platform Larisin mengoperasikan ekosistem marketplace multi-tenant yang memiliki tiga kelompok aktor utama: pembeli publik (`CUSTOMER`), pedagang dan staf toko (`VENDOR_OWNER`, `VENDOR_STAFF`, serta peran kustom toko), dan administrator/staf internal platform (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, dll.).

Di satu sisi, seorang pembeli yang mendaftar menjadi penjual harus dapat memakai satu identitas akun untuk berbelanja sekaligus mengelola satu atau beberapa toko tanpa kebocoran data lintas toko (*cross-tenant isolation*). Di sisi lain, untuk mematuhi standar kepatuhan anti konflik kepentingan (*Anti-Conflict-of-Interest* ala Shopee/Tokopedia 2026), administrator dan staf internal platform **dilarang keras** memiliki toko atau mengakses endpoint operasional toko.

---

## Decision Drivers

- **Single identity untuk Customer ↔ Vendor**: Satu akun dapat menjadi pembeli di B2C sekaligus pemilik/staf pada satu atau banyak toko di Seller Center.
- **Isolasi lintas tenant ketat**: Izin pada Toko A tidak boleh pernah dapat dipakai untuk memodifikasi produk, pesanan, atau rekening bank Toko B.
- **Strict Portal Segregation**: Admin/Staf Platform (bahkan `SUPER_ADMIN`) harus diblokir secara struktural dari kepemilikan toko dan rute tenant-specific seller untuk mencegah konflik kepentingan dan penyalahgunaan hak akses.
- **Dukungan peran kustom toko**: Pemilik toko dapat membuat peran staf khusus per toko (misal *Admin Toko*, *Operasional Gudang*, *Keuangan Toko*) tanpa memengaruhi toko lain.
- **Evaluasi cepat di tingkat guard**: Pemeriksaan izin berlangsung *in-memory* dari klaim JWT tanpa query database pada setiap request.

---

## Considered Options

- **Opsi 1**: RBAC satu dimensi berbasis kolom string tunggal `users.role` (`ADMIN | VENDOR | CUSTOMER`).
- **Opsi 2**: Pemisahan fisik tabel & akun login antara tabel `customers`, `vendors`, dan `admins`.
- **Opsi 3**: Two-Dimensional Hybrid Multi-Tenant RBAC (`global_permissions[]` + `tenant_permissions[shopId][]`) dipadukan dengan kebijakan **Strict Portal Segregation** di `portal-policy.ts`, `AuthClaimsService`, `RolesService`, dan `PermissionsGuard`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 (Hybrid Multi-Tenant RBAC + Strict Portal Segregation)**.

### Mekanisme Kerja di Kode Berjalan

1. **Model Data (`user_roles` & `roles`)**:
   - Tabel `roles` memiliki tipe `GLOBAL` atau `TENANT` dan kolom opsional `tenantId` (untuk *custom role* khusus satu toko).
   - Tabel `user_roles` memetakan `(userId, roleId, tenantId?)`. Jika `tenantId` adalah `null`, izin masuk ke `global_permissions`. Jika `tenantId` berisi `shopId`, izin masuk ke `tenant_permissions[shopId]`.
2. **Penegakan Strict Portal Segregation pada 3 Lapis**:
   - **Lapis Mutasi Peran (`RolesService.assignRoleToUser`)**: Menolak pemberian peran global non-Customer kepada user yang memiliki peran tenant, dan sebaliknya menolak pemberian peran tenant kepada akun Admin/Staf Platform.
   - **Lapis Pembentukan Klaim (`AuthClaimsService.buildFromUser`)**: Jika `isPlatformAdminOrStaff(primaryRole, global_permissions)` bernilai `true`, seluruh `tenant_permissions` dikosongkan (`{}`) sehingga tidak pernah ikut tertulis ke JWT.
   - **Lapis Eksekusi Request (`PermissionsGuard.checkPermission`)**: Langkah evaluasi #1 langsung mengembalikan `false` (`403 INSUFFICIENT_PERMISSION`) bila `isTenantSpecific === true` dan pemanggil adalah Platform Admin/Staff — **dievaluasi sebelum bypass `isSuperAdminRole`**.
3. **Resolusi Tenant Otomatis (`PermissionsGuard.extractShopId`)**: Mengekstrak `shopId` berurutan dari `params.shopId` → `body.shopId` → header `x-shop-id`.

### Positive Consequences

- **UX Dual-Role Mulus**: Pembeli dapat membuka toko dan berpindah ke Seller Center via SSO tanpa membuat akun email kedua.
- **Isolasi Multi-Tenant Terjamin (Saat `shopId` Tersedia)**: `AuthClaimsService` menolak *role mismatch* (`role.tenantId !== userRole.tenantId`), dan `PermissionsGuard` membatasi akses persis ke daftar izin milik `shopId` target ketika `shopId` dikirim melalui `params.shopId`, `body.shopId`, atau header `x-shop-id` *(lihat batasan Langkah 5 pada bagian Negative Consequences di bawah)*.
- **Kepatuhan Audit Anti-Fraud**: Admin internal tidak bisa menyalahgunakan akun kerja untuk berjualan atau memanipulasi toko; bahkan `SUPER_ADMIN` tidak dapat mengakses rute `isTenantSpecific: true`.
- **Zero DB Lookup di Hot Path**: Evaluasi permission berjalan murni dari klaim JWT yang sudah diverifikasi `JwtAuthGuard`.

### Negative Consequences

- **P0 Security Gap pada Langkah 5 Any-Tenant Fallback (`src/core/guards/permissions.guard.ts:80-90,108-110`)**:
  1. Jika rute `isTenantSpecific: true` dipanggil **tanpa** `shopId` di `params.shopId`, `body.shopId`, atau `headers['x-shop-id']` (termasuk bila klien mengirim lewat `query.shopId` atau `x-tenant-id` yang tidak dibaca `extractShopId()`), guard **tidak fail-closed** melainkan jatuh ke Langkah 5 (`Object.values(tenantPermissions)`), sehingga meloloskan pengguna jika memegang izin di *salah satu* tokonya.
  2. Karena Langkah 5 juga dijalankan pada rute admin global non-tenant, 2 nama permission yang overlap antara global dan tenant (`promotion:manage` dan `report:read`) saat ini memungkinkan `Vendor Owner` / `Admin Toko` lolos guard pada rute admin global (`/api/v1/admin/banners*`, `/api/v1/vouchers*`, `/api/v1/admin/reports/*`). Gap P0 ini dilacak untuk perbaikan segera di [Kontrol Keamanan (`security-controls.md`)](../40-security/security-controls.md).
- **Staleness klaim izin hingga 15 menit**: Perubahan role atau pencabutan izin staf toko di database tidak langsung membatalkan klaim pada Access Token yang sudah beredar sampai token 15 menit tersebut kedaluwarsa atau klien memanggil `POST /api/v1/auth/refresh` (yang membaca ulang klaim segar dari database).
- **Pertumbuhan ukuran payload JWT bagi pengguna multi-toko**: Jika satu pengguna menjadi staf di puluhan toko sekaligus, dictionary `tenant_permissions` di dalam JWT akan membesar dan memperbesar header cookie HTTP.
- **Kompleksitas sinkronisasi frontend**: Helper `hasPermission()` di frontend wajib menjaga urutan 5 langkah evaluasi yang sama persis dengan `PermissionsGuard` agar tampilan UI tidak meleset dari respons `403` backend.

---

## Pros and Cons of the Options

### Opsi 1: RBAC Satu Dimensi (`users.role`)

- **Baik, karena** sangat sederhana diimplementasikan pada tahap prototipe.
- **Buruk, karena** mustahil membedakan hak akses staf pada Toko A vs Toko B dan tidak mendukung *custom role* buatan penjual.

### Opsi 2: Pemisahan Fisik Akun Pembeli dan Penjual

- **Baik, karena** batas antar konteks akun terpisah secara fisik sejak level tabel.
- **Buruk, karena** merusak pengalaman pengguna marketplace (pembeli harus mendaftar ulang dengan email berbeda untuk berjualan) dan mematahkan alur SSO B2C ↔ B2B.

### Opsi 3: Hybrid Multi-Tenant RBAC + Strict Portal Segregation (Dipilih)

- **Baik, karena** menyeimbangkan fleksibilitas Customer ↔ Vendor dengan keamanan isolasi ketat bagi Admin/Staf Platform dan antar-toko.
- **Buruk, karena** menanggung *staleness* klaim hingga TTL Access Token (15 menit) dan memerlukan pembatasan jumlah toko/permission per JWT bila skala multi-toko ekstrem tercapai.
