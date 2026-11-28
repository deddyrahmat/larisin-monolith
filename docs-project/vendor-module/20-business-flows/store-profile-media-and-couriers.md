---
title: Alur Profil Toko, Media Upload, Kurir & Penguncian Stok Pesanan Aktif
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/controller/vendor-media.controller.ts
  - src/modules/media/media.controller.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/modules/vendor/controller/product-stock.controller.ts
  - src/modules/vendor/service/product-stock.service.ts
  - src/modules/order/service/order-event.handler.ts
---

# Alur Profil Toko, Media Upload, Kurir & Penguncian Stok Pesanan Aktif

Dokumen ini menjelaskan empat alur operasional harian toko pada `VendorModule`: pembaruan profil toko (`PATCH /api/v1/vendors/:shopId`), alur unggah media (*pre-onboarding* maupun toko eksisting) berbasis kebijakan keamanan *magic-bytes* dan dimensi gambar, konfigurasi 7 kurir pengiriman (`ShopCourier`), serta mekanisme penguncian pengosongan stok (*Active Orders Stock Lock*).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan kontrol menyeluruh kepada pemilik dan staf toko berizin untuk memperbarui identitas toko, mengunggah aset gambar/dokumen KYC secara aman tanpa celah XSS/SSRF/decompression bomb, mengaktifkan layanan ekspedisi, serta mencegah penjual mengosongkan stok produk yang sedang memiliki pesanan aktif.
- **Aktor Terlibat**:
  - **Calon Vendor Owner**: Mengunggah dokumen pra-onboarding (`ktp`, `npwp`, `logo`, `banner`) sebelum `Shop` terbentuk.
  - **Vendor Owner & Staff Berizin**: Memperbarui profil toko (`shop:update`), mengelola kurir (`shop:courier:manage`), mengunggah media toko, dan memeriksa/mengosongkan stok produk.
  - **Publik / Pembeli**: Membaca profil publik toko (`GET /api/v1/vendors/:shopId`) serta daftar kurir aktif (`GET /api/v1/vendors/:shopId/couriers` & `/active`).
  - **Sistem (`FileUploaderService`, `MediaUploadRateLimiter`, `ShopOwnershipGuard`, `ShopAuditPublisher`, `OrderEventHandler`)**: Menjalankan validasi kepemilikan, sanitasi file biner, rate limiting, audit trail, dan pemeriksaan lintas modul.
- **Prakondisi**:
  - Seluruh endpoint mutasi wajib membawa JWT valid (`JwtAuthGuard`).
  - Akun Admin/Staf Platform diblokir oleh *Strict Portal Segregation* baik pada `MediaController` / `VendorMediaController` (`403 SELLER_CENTER_NOT_ELIGIBLE`) maupun pada `ShopOwnershipGuard` (`403 SHOP_ACCESS_DENIED`).

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Alur Unggah Media & Pembaruan Profil Toko

```mermaid
sequenceDiagram
    autonumber
    actor Seller as Calon Penjual / Staf Toko
    participant MediaCtrl as MediaController / VendorMediaController
    participant RL as MediaUploadRateLimiter
    participant Up as FileUploaderService
    participant FG as FileGateway (Storage)
    participant VCtrl as VendorController (ShopOwnership + Permissions)
    participant VSvc as VendorService
    participant DB as PostgreSQL (Vendor DB)
    participant Audit as ShopAuditPublisher

    Seller->>MediaCtrl: POST /api/v1/media/upload/vendor-onboarding-logo (multipart/form-data)
    MediaCtrl->>MediaCtrl: Cek blockPlatformStaff & policy context
    MediaCtrl->>RL: enforce(userId) (15 req / 60s)
    RL-->>MediaCtrl: OK (atau 429 RATE_LIMIT_EXCEEDED)
    MediaCtrl->>Up: uploadWithPolicy(req, folder, policy)
    Up->>Up: Stream limit (2MB/5MB) + verifyFileMagicBytes + parseImageDimensions (<=4096x4096)
    Up->>FG: Simpan file ke storage
    FG-->>Up: { fileId, url, public_url, mimeType, size }
    opt policy.isSensitivePii === true
        MediaCtrl->>MediaCtrl: Log "[PII_MEDIA_UPLOAD] context=... userId=... fileId=..."
    end
    MediaCtrl-->>Seller: 201 Created { success, message, data }

    Seller->>VCtrl: PATCH /api/v1/vendors/:shopId { name, logoUrl, bannerUrl, ... }
    Note right of VCtrl: DTO validasi @IsSafeStorageUrl() pada logoUrl & bannerUrl
    VCtrl->>VSvc: updateShop(shopId, dto, actor)
    VSvc->>DB: $transaction -> shop.update(...)
    VSvc->>Audit: computeDiff() -> emit("vendor.activity.logged", SHOP_INFO_UPDATED)
    VCtrl-->>Seller: 200 OK (Updated Shop)
```

### 2.2 Alur Active Orders Stock Lock

```mermaid
sequenceDiagram
    autonumber
    actor Seller as Penjual
    participant Ctrl as ProductStockController
    participant VSvc as VendorService
    participant SSvc as ProductStockService
    participant Evt as EventEmitter2
    participant Ord as OrderEventHandler (OrderModule)

    Seller->>Ctrl: POST /api/v1/vendor/products/:productId/stock { stock: 0 }
    Ctrl->>VSvc: getShopByUserId(req.user.userId)
    Ctrl->>SSvc: checkActiveOrders(productId, shop.id)
    SSvc->>Evt: emitAsync("stock.check-active-orders", { productId, vendorId: shop.id })
    Evt->>Ord: Query subOrderItem (HANYA status IN ['PENDING', 'PROCESSING'] — bukan PAID/PACKED)
    Ord-->>SSvc: boolean (true / false; DB error ditangkap & return false -> fail-open)
    alt hasActiveOrders === true (atau emitAsync melempar uncaught error -> true)
        Ctrl-->>Seller: 409 Conflict ("Tidak dapat mengosongkan stok: ada pesanan yang sedang diproses...")
    else hasActiveOrders === false (termasuk DB error di OrderEventHandler -> responses = [false])
        Ctrl->>SSvc: publishStockDepletedEvent(productId)
        SSvc->>Evt: emit("product-stock-depleted", { productId, reason, version: "v1" })
        Ctrl-->>Seller: 201 Created { message, productId, newStock: 0 }
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Unggah Media Aman (Pre-Onboarding & Toko Eksisting)

Larisin menyediakan dua jalur unggah media yang memakai satu mesin kebijakan terpadu (`FileUploaderService.uploadWithPolicy` + `MediaUploadRateLimiter`):

| Jalur Endpoint | Konteks / Kind | Folder Penyimpanan | Batas Ukuran | MIME Diizinkan | Flag PII Audit |
|---|---|---|---|---|---|
| `POST /api/v1/media/upload/:context` (Kanonikal) | `vendor-onboarding-ktp` | `vendors/pending/{userId}/ktp` | **5 MB** | JPEG, PNG, WEBP, PDF | Ya (`[PII_MEDIA_UPLOAD]`) |
| `POST /api/v1/media/upload/:context` (Kanonikal) | `vendor-onboarding-npwp` | `vendors/pending/{userId}/npwp` | **5 MB** | JPEG, PNG, WEBP, PDF | Ya (`[PII_MEDIA_UPLOAD]`) |
| `POST /api/v1/media/upload/:context` (Kanonikal) | `vendor-onboarding-logo` | `vendors/pending/{userId}/logo` | **2 MB** | JPEG, PNG, WEBP | Tidak |
| `POST /api/v1/media/upload/:context` (Kanonikal) | `vendor-onboarding-banner` | `vendors/pending/{userId}/banner` | **5 MB** | JPEG, PNG, WEBP | Tidak |
| `POST /api/v1/vendors/onboarding/media/:kind` (Alias) | `ktp`, `npwp`, `document`, `logo`, `banner` | `vendors/pending/{userId}/{kind}` | 2 MB (`logo`) / 5 MB lainnya | Sesuai kebijakan di atas (`document` dipetakan ke `vendor-onboarding-ktp`) | Ya untuk `ktp`, `npwp`, `document` |
| `POST /api/v1/vendors/:shopId/media/:kind` (Toko Eksisting) | `ktp`, `npwp`, `document`, `logo`, `banner` | `vendors/{shopId}/{kind}` | 2 MB (`logo`) / 5 MB lainnya | JPEG/PNG/WEBP (+ PDF untuk KYC/document) | Ya untuk `ktp`, `npwp`, `document` |

**Lapisan Validasi Media (`media-upload.policy.ts` & `file-uploader.service.ts`)**:

1. **Rate Limiting (`MediaUploadRateLimiter`)**: Maksimal **15 permintaan per 60 detik per `userId`** menggunakan Redis key `ratelimit:media-upload:{userId}` (`INCR` + `EXPIRE`). Bila Redis mati, secara otomatis jatuh ke *bounded in-memory bucket* (maksimal 10.000 key, eviksi FIFO) sehingga tidak pernah *fail-open*. Melebihi batas menghasilkan `429 RATE_LIMIT_EXCEEDED` dengan `details.retryAfterSeconds`.
2. **Stream Size Limit**: `@fastify/multipart` membaca maksimal `1` file dengan batas `maxFileSizeBytes`. Kelebihan ukuran melempar `413 MEDIA_TOO_LARGE`.
3. **Magic-Bytes Inspection (`verifyFileMagicBytes`)**: Membaca byte awal biner secara `O(1)` untuk JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`), WEBP (`RIFF....WEBP`), AVIF, dan PDF (`%PDF-`). Mencegah *MIME spoofing*, XSS SVG/HTML, dan serangan *image-vs-PDF polyglot*. Pelanggaran melempar `400 MEDIA_TYPE_NOT_ALLOWED`.
4. **Anti Decompression Bomb (`parseImageDimensions`)**: Membaca header PNG `IHDR`, JPEG `SOF`, atau WEBP `VP8/VP8L/VP8X` tanpa men-decode seluruh piksel ke RAM. Gambar dengan lebar atau tinggi melebihi **4096 × 4096 px** (atau <= 0) ditolak sebelum diteruskan ke File Gateway.

### 3.2 Pembaruan Profil Toko (`PATCH /api/v1/vendors/:shopId`)

- Dilindungi tiga guard berurutan: `JwtAuthGuard` → `ShopOwnershipGuard` → `PermissionsGuard` (`@RequirePermissions({ action: 'shop:update', isTenantSpecific: true })`).
- Validasi `@IsSafeStorageUrl()` diterapkan pada `logoUrl` dan `bannerUrl` (menolak skema `javascript:`, `vbscript:`, `data:`, `file:`, *path traversal* `..`, dan origin di luar daftar `ALLOWED_STORAGE_ORIGINS` / CDN / File Gateway resmi; mengizinkan path relatif `/files/`, `/uploads/`, `/storage/`).
- Mendukung backward-compatibility alias `showcaseUrl` bila `bannerUrl` tidak dikirim.
- Menjalankan `prisma.$transaction` untuk `shop.update`, lalu menghitung perubahan pada `name`, `description`, `category`, `address`, `city`, `province`, `postalCode` melalui `shopAuditPublisher.computeDiff()` dan memancarkan aksi `SHOP_INFO_UPDATED` kategori `SHOP`.

### 3.3 Konfigurasi 7 Kurir Toko (`ShopCourier`)

- Daftar kurir resmi berdasarkan enum `CourierName` di Prisma: `JNE`, `J_T`, `SICEPAT`, `TIKI`, `POS`, `GRAB`, `GOJEK`.
- `POST /api/v1/vendors/:shopId/couriers` dilindungi `JwtAuthGuard`, `ShopOwnershipGuard`, dan `PermissionsGuard` (`shop:courier:manage`, tenant-specific).
- Menjalankan operasi idempoten `prisma.shopCourier.upsert` berdasarkan *composite unique key* `@@unique([shopId, courierName])` dengan default `isActive: true`.
- Endpoint publik `GET /api/v1/vendors/:shopId/couriers` mengembalikan seluruh baris `ShopCourier` urut `createdAt asc`, sedangkan `GET /api/v1/vendors/:shopId/couriers/active` mengembalikan array nama kurir yang `isActive === true`.

### 3.4 Penguncian Pengosongan Stok (`POST /api/v1/vendor/products/:productId/stock`)

- Dilindungi `JwtAuthGuard`. Hanya dieksekusi pengecekan pesanan aktif apabila `dto.stock === 0`.
- Mengambil `shop` milik user melalui `shopService.getShopByUserId(req.user.userId)` lalu memanggil `stockService.checkActiveOrders(productId, shop.id)` yang menjalankan `eventEmitter.emitAsync('stock.check-active-orders', { productId, vendorId: shop.id })`.
- `OrderEventHandler.handleStockCheckActiveOrders()` (`src/modules/order/service/order-event.handler.ts:69–82`) di `OrderModule` menjawab `true` **hanya** apabila ada `SubOrder` berstatus **`['PENDING', 'PROCESSING']`** (status **`PAID`** dan **`PACKED`** **tidak** ikut diperiksa).
- **Perilaku Error Aktual (*Fail-Open*, Bukan *Fail-Closed*)**: Meskipun `ProductStockService.checkActiveOrders()` menulis blok `catch { return true }` dengan maksud *fail-safe* (`409`), `OrderEventHandler` (`order-event.handler.ts:79–82`) membungkus query Prisma dalam `try/catch`-nya sendiri dan mengembalikan **`false`** saat terjadi DB error. Akibatnya `emitAsync()` tidak pernah melempar exception; `ProductStockService` menerima `responses = [false]` dan meloloskan pengosongan stok (**fail-open** → HTTP `201`), meniadakan fallback `catch { return true }` tersebut. Sebagai catatan tambahan, di `OrderModule` juga terdapat duplikasi kontrak sinkron `ORDER_CONTRACT.checkActiveOrders` yang saat ini **tidak dipakai oleh satu pun pemanggil (0 callers)**.
- Jika `hasActiveOrders === true`, controller melempar `HttpException(..., HttpStatus.CONFLICT)` (`409`). Jika `false`, memancarkan `product-stock-depleted` `[Orphan — Belum Ada Listener]` dan mengembalikan `{ message, productId, newStock: 0 }`.

> [!WARNING] Implementation Note
> Beberapa keterbatasan dan utang teknis pada kode berjalan saat ini:
>
> 1. **`ShopOwnershipGuard` (`shop-ownership.guard.ts` baris 34–36)**: Saat `shop` tidak ditemukan di database, guard mengembalikan `false` dengan komentar `// Let controller handle 404`. Di NestJS, guard yang mengembalikan `false` langsung memutus request dengan **`403 Forbidden`** sebelum controller pernah dieksekusi, bukan `404 SHOP_NOT_FOUND`.
> 2. **Tanpa `PermissionsGuard` pada `POST /api/v1/vendors/:shopId/media/:kind`**: `VendorMediaController.uploadForShop` hanya menggunakan `JwtAuthGuard` + `ShopOwnershipGuard`. Artinya, staf toko mana pun yang memiliki minimal satu permission tenant (misalnya *Layanan Pelanggan*) dapat mengunggah media toko termasuk jenis `ktp`/`npwp`/`document`.
> 3. **Orphan Event `product-stock-depleted` `[Orphan — Belum Ada Listener]`**: Event ini dipancarkan oleh `ProductStockService.publishStockDepletedEvent()`, namun saat ini **belum ada satu pun listener `@OnEvent('product-stock-depleted')`** di seluruh repositori. Selain itu, `ProductStockController.updateStock` hanya memvalidasi & memancarkan event tanpa mengubah kolom stok di database `ProductCatalogModule`.
> 4. **Raw `HttpException(409)` pada `ProductStockController`**: Controller melempar `new HttpException(..., HttpStatus.CONFLICT)` alih-alih `ConflictAppException`, sehingga field `error.code` pada respons error berasal dari HTTP reason phrase default `GlobalExceptionFilter`, bukan kode error domain terstruktur.
> 5. **Celah *Fail-Open* & Cakupan Status `stock.check-active-orders`**: Query `OrderEventHandler` (`order-event.handler.ts:74`) hanya memeriksa `status IN ['PENDING', 'PROCESSING']` (melewatkan pesanan `PAID` dan `PACKED`), dan `try/catch` internal di baris 79–82 menelan DB error lalu mengembalikan `false` (*fail-open* → `201`) sehingga membatalkan fallback *fail-closed* `ProductStockService`. Kontrak sinkron duplikat `ORDER_CONTRACT.checkActiveOrders` juga masih menganggur (`0 callers`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Admin/Staf Platform mengunggah media onboarding | Diblokir oleh `isPlatformAdminOrStaff` | `403 SELLER_CENTER_NOT_ELIGIBLE` | Tidak ada file diunggah |
| Admin/Staf Platform mengakses endpoint `:shopId` | Diblokir oleh `ShopOwnershipGuard` | `403 SHOP_ACCESS_DENIED` | Tidak ada perubahan state |
| `shopId` tidak ada di database saat melewati `ShopOwnershipGuard` | Guard me-return `false` | `403 FORBIDDEN` (bukan `404`) | Tidak ada perubahan state |
| Melebihi 15 unggahan media dalam 60 detik | Diblokir `MediaUploadRateLimiter` | `429 RATE_LIMIT_EXCEEDED` + header `Retry-After` | File tidak diproses |
| Ukuran file > 2 MB (`logo`) atau > 5 MB (`ktp`/`npwp`/`banner`/`document`) | Stream dihentikan `@fastify/multipart` | `413 MEDIA_TOO_LARGE` | File ditolak sebelum ke storage |
| File SVG/HTML/EXE disamarkan dengan ekstensi `.jpg` | Ditolak `verifyFileMagicBytes()` | `400 MEDIA_TYPE_NOT_ALLOWED` | File tidak diteruskan ke File Gateway |
| Dimensi gambar > 4096 × 4096 px | Ditolak `parseImageDimensions()` | `400 BAD_REQUEST` / `VALIDATION_ERROR` | Melindungi memori server dari *decompression bomb* |
| `logoUrl` / `bannerUrl` berisi `javascript:...` atau origin asing | Ditolak `@IsSafeStorageUrl()` | `400 VALIDATION_ERROR` | Tidak ada pembaruan DB |
| Mengosongkan stok (`stock: 0`) saat ada pesanan `PENDING` atau `PROCESSING` | `OrderEventHandler` menjawab `true` (catatan: pesanan `PAID` & `PACKED` **tidak** terdeteksi) | `409` (raw `HttpException`) | Event `product-stock-depleted` tidak dipancarkan |
| DB error pada `OrderEventHandler` saat cek stok aktif | `OrderEventHandler` (`order-event.handler.ts:79–82`) menelan error dan mengembalikan **`false`** (**fail-open**); `ProductStockService` menerima `responses = [false]` sehingga `catch { return true }` tidak terpicu | `201 Created` (bukan `409`) | Pengosongan stok lolos meski DB Order bermasalah; `catch { return true }` hanya terpicu jika `emitAsync()` melempar *uncaught error* |

---

## 5. Concurrency & Race Conditions

- **Rate Limiter Unggah Media**: Operasi `INCR` pada Redis bersifat atomik. Pada jalur `count === 1` diikuti `EXPIRE`, terdapat jendela mikro bila koneksi Redis putus tepat di antara keduanya, namun sangat kecil dan tidak membahayakan konsistensi data bisnis. Saat Redis tidak siap, fallback in-memory berjalan sinkron di single-thread event loop Node.js.
- **Konfigurasi Kurir Paralel**: `prisma.shopCourier.upsert` pada *composite unique key* `(shopId, courierName)` aman untuk toggle berulang; pada tabrakan insert pertama yang sangat bersamaan, PostgreSQL menjaga keunikan baris via `shop_couriers_shopId_courierName_key`.
- **Update Profil Bersamaan**: `updateShop` menggunakan pola *last-write-wins* dalam `$transaction` (tidak memakai versi/ETag).

---

## 6. Observability, Audit & Domain Events

- **Audit Log PII Media**: Setiap unggahan dengan `policy.isSensitivePii === true` (`ktp`, `npwp`, `document`) mencetak log terstruktur:
  `[PII_MEDIA_UPLOAD] context={context} userId={userId} [shopId={shopId}] fileId={fileId}`.
- **Audit Log Toko (`ShopActivityLog`)**:
  - `VendorService.updateShop()` memancarkan event `vendor.activity.logged` dengan kategori `SHOP` dan aksi `SHOP_INFO_UPDATED`.
  - Penyesuaian kurir (`setupCourier`) saat ini belum memancarkan `ShopAuditPublisher`.
- **Domain Events (`EventEmitter2`)**:
  - `stock.check-active-orders` (request-response via `emitAsync`): didengarkan oleh `OrderEventHandler` (`src/modules/order/service/order-event.handler.ts`).
  - `product-stock-depleted`: dipancarkan oleh `ProductStockService` (saat ini *orphan event* tanpa listener).
- **Sinyal Monitoring**:
  - Pantau lonjakan `429 RATE_LIMIT_EXCEEDED` dan `400 MEDIA_TYPE_NOT_ALLOWED` sebagai indikasi upaya abuse/upload payload berbahaya.
  - Pantau log warning `Redis upload rate limit unavailable, falling back to in-memory limiter`.

---

## 7. Referensi Silang

- Pemakaian URL media hasil upload pada registrasi: [Alur Pendaftaran Toko & Onboarding Penjual](./shop-registration-and-onboarding.md)
- Pengelolaan audit log aktivitas toko: [Alur Audit Aktivitas Toko & Pemeliharaan Terjadwal](./shop-activity-audit-and-maintenance.md)
- Batasan lintas modul (katalog produk & pesanan): [Kebijakan Kanal, Diskon & Batas Lintas Modul](./channel-discount-and-cross-module-boundaries.md)
- Model Data `Shop` & `ShopCourier` serta Redis Keys: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md) dan [Redis Keys](../10-data-model/redis-keys.md)
