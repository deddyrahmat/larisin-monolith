---
title: "ADR-0007: Decoupled Dispute Media via File Gateway & Hybrid SubOrder RBAC"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/service/parent-order.service.ts
---

# ADR-0007: Decoupled Dispute Media via File Gateway & Hybrid SubOrder RBAC

## Context and Problem Statement

Dua kebutuhan teknis spesifik muncul pada operasional sub-order dan sengketa retur:

1. **Unggah Bukti Foto & Video Unboxing Berukuran Besar (hingga 50 MB)**: Menggabungkan unggahan biner foto/video ke dalam endpoint JSON `POST /api/v1/orders/suborder/:subOrderId/dispute` akan memicu timeout HTTP, membebani memori Fastify monolith, dan mencampur I/O penyimpanan objek dengan transaksi ACID PostgreSQL.
2. **Otorisasi Endpoint SubOrder Tanpa `:shopId` di URL**: Endpoint operasional vendor seperti `PUT /api/v1/orders/suborder/:id/status`, `POST /api/v1/orders/suborder/:id/vendor-cancel`, dan `POST /api/v1/orders/suborder/:id/dispute/respond` hanya membawa `:id` (`subOrderId`) di path URL — **tidak** membawa `:shopId`. Akibatnya, `PermissionsGuard` dengan `isTenantSpecific: true` tidak bisa mengekstrak `shopId` langsung dari `req.params` sebelum database di-query.

---

## Decision Drivers

- **Ketahanan Upload Media Besar**: Video unboxing 50 MB di jaringan seluler harus diunggah secara terpecah (*chunked multipart*) dengan dukungan `abort` bila gagal, tanpa menyentuh transaksi database `sub_order_disputes`.
- **Isolasi Kredensial Penyimpanan Objek**: `OrderModule` tidak boleh memegang kredensial MinIO/S3 secara langsung; seluruh unggahan harus melalui `FileGatewayModule` dengan token modul terisolasi (`ORDER_FILE_GATEWAY_TOKEN`).
- **Anti-IDOR pada Route Berbasis `:subOrderId`**: Staf/pemilik Toko A yang memiliki permission `order:process` di tokonya tidak boleh bisa memproses, membatalkan, atau menanggapi sengketa `SubOrder` milik Toko B.

---

## Considered Options

- **Opsi 1**: Mengunggah foto/video sebagai Base64 di body JSON pengajuan dispute + mengubah seluruh URL vendor menjadi `/api/v1/shops/:shopId/suborders/:id/*` (memecah kompatibilitas klien).
- **Opsi 2**: Menyimpan file langsung ke disk lokal server monolith + mengandalkan hanya `JwtAuthGuard` tanpa pemeriksaan permission `order:process`/`order:ship`/`order:cancel`.
- **Opsi 3**: Memisahkan unggahan media ke **`DisputeMediaController`** melalui **`FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN')`** (foto maks 10 MB auto-WebP, video 3-fase maks 50 MB chunk 5 MB) serta menerapkan **Hybrid SubOrder RBAC** (`isTenantSpecific: false` pada `PermissionsGuard` di level controller + verifikasi kepemilikan `subOrder.shopId` secara ketat di level service).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena memisahkan beban I/O media dari transaksi database dan menjaga keamanan multi-tenant tanpa memutus kontrak URL `/api/v1/orders/suborder/:id/*`.

Rincian implementasi yang berlaku:

1. **Decoupled Dispute Media (`DisputeMediaController`)**:
   - `OrderModule` mendaftarkan `FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN')`.
   - `POST .../dispute/media/photo` meneruskan gambar (maks 10 MB) ke folder `orders/disputes/{subOrderId}/photos` dengan konversi WebP otomatis.
   - `POST .../dispute/media/video/{initiate,part,complete,abort}` menangani video unboxing hingga 50 MB dalam potongan 5 MB ke folder `orders/disputes/{subOrderId}/videos`.
   - Endpoint transaksi `POST /api/v1/orders/suborder/:subOrderId/dispute` tetap murni JSON yang hanya menyimpan string URL (`evidenceImageUrls`, `evidenceVideoUrl`).
2. **Hybrid SubOrder RBAC (`VendorSubOrderController` + `ParentOrderService`)**:
   - Layer 1 (Controller): `@RequirePermissions({ action: 'order:process', isTenantSpecific: false }, ...)` memverifikasi bahwa pemanggil memiliki izin aksi yang relevan secara umum.
   - Layer 2 (Service): `ParentOrderService.updateSubOrderStatus` dan `vendorCancelSubOrder` memuat `subOrder.shopId` dari database lalu memverifikasi `user.tenant_permissions[subOrder.shopId]` (dengan fallback `userContract.validateUserPermissions`) atau izin global admin sebelum mutasi dieksekusi.

> [!WARNING] Implementation Note
> Ditemukan inkonsistensi otorisasi penjual yang perlu segera diseragamkan pada jalur sengketa:
> - Pada `ParentOrderService.getSubOrderDispute`, `respondSubOrderDispute`, `confirmSubOrderReturnReceived`, serta `DisputeMediaController.validateAccess`, pengecekan penjual saat ini menggunakan `const isSeller = subOrder.shopId === user?.shopId;` — **bukan** pemeriksaan `user.tenant_permissions?.[subOrder.shopId]` + fallback `userContract.validateUserPermissions` seperti di `updateSubOrderStatus`.
> - Bagi akun staf multi-toko atau token JWT yang menyimpan izin toko di peta `tenant_permissions` tanpa field `user.shopId` datar, pengecekan tersebut akan gagal (`403 Forbidden`). Perbaikan yang diwajibkan adalah mengekstrak helper `assertSubOrderShopAccess(subOrder.shopId, requiredPermission, user)` dan menerapkannya merata di seluruh method sengketa dan `DisputeMediaController`.

### Positive Consequences

- Upload video 50 MB stabil dengan progress bar dan pembersihan part yatim (`video/abort`) tanpa mengunci koneksi PostgreSQL.
- Kontrak endpoint `/api/v1/orders/suborder/:id/*` tetap ringkas sekaligus terlindungi dari serangan IDOR lintas toko pada rute pemrosesan pesanan.
- Token `ORDER_FILE_GATEWAY_TOKEN` dapat dirotasi secara independen dari modul lain (`VENDOR_FILE_GATEWAY_TOKEN`, dsb.).

### Negative Consequences

- Karena `isTenantSpecific: false` membuka gerbang pertama untuk pemegang permission di toko mana pun, keamanan multi-tenant bergantung penuh pada disiplin developer untuk **selalu** memanggil verifikasi kepemilikan `subOrder.shopId` di setiap handler service (seperti terlihat pada celah inkonsistensi `user?.shopId` di atas).
- Endpoint `video/initiate`, `video/complete`, dan `video/abort` belum dilengkapi DTO `class-validator` formal.
- **Revisit Trigger**: Ketika `assertSubOrderShopAccess` selesai diseragamkan dan diuji dengan unit test IDOR otomatis, tambahkan juga NestJS Guard khusus `SubOrderTenantGuard` atau pindahkan rute B2B baru di bawah prefix `/api/v1/shops/:shopId/orders/:subOrderId/*` agar penegakan tenant bersifat deklaratif.

---

## Pros and Cons of the Options

### Opsi 1: Base64 Media di JSON + Migrasi Paksa URL

- **Good**, karena `PermissionsGuard` dengan `isTenantSpecific: true` bisa dipakai langsung tanpa kode tambahan di service.
- **Bad**, karena payload Base64 50 MB (+33% overhead) meruntuhkan performa Fastify/JSON parser dan perubahan URL mematahkan klien B2C/B2B eksisting.

### Opsi 2: Disk Lokal Monolith + Tanpa RBAC Granular

- **Good**, karena tidak membutuhkan integrasi File Gateway.
- **Bad**, karena tidak stateless (gagal saat multi-instance/container restart) dan melanggar prinsip *Least Privilege* RBAC staf toko.

### Opsi 3: Decoupled File Gateway + Hybrid SubOrder RBAC (Terpilih)

- **Good**, karena stateless, tangguh untuk video 50 MB, dan menjaga prinsip *Least Privilege* tanpa breaking change rute.
- **Bad**, karena mengharuskan konsistensi pengecekan tenant `subOrder.shopId` di setiap method service dan controller media.
