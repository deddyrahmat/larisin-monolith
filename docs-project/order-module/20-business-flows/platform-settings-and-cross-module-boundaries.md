---
title: Pengaturan Platform Global & Batas Lintas Modul (Platform Settings & Cross-Module Boundaries)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/service/settings.service.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/order.module.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
---

# Pengaturan Platform Global & Batas Lintas Modul (Platform Settings & Cross-Module Boundaries)

Dokumen ini membedah pengelolaan konfigurasi global platform melalui baris tunggal (*singleton*) `PlatformSettings` (`id = 'global'`), mekanisme caching Redis `platform:settings:global` dengan TTL 300 detik dan strategi *fail-open* ke PostgreSQL, kontrak lintas modul (`PLATFORM_SETTINGS_CONTRACT` dan `ORDER_CONTRACT`), serta peta batas arsitektur (*Clean Architecture boundaries*) antara `OrderModule` dengan `PaymentModule`, `VendorModule`, `ProductCatalogModule`, `ReviewModule`, dan `ChatModule` — termasuk catatan utang teknis terkait ekspor langsung `OrderPrismaService`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan Platform Admin mengubah parameter ekonomi dan tata kelola (seperti persentase komisi platform, batas minimal penarikan dana, kuota staf toko, masa berlaku undangan staf, serta retensi log audit) secara *runtime* tanpa *redeploy* aplikasi, sekaligus menjaga isolasi database antar-modul dalam arsitektur *Modular Monolith*.
- **Aktor Terlibat**:
  - **Platform Admin (`setting:manage`)**: Membaca (`GET /api/v1/admin/settings`) dan memperbarui (`PUT /api/v1/admin/settings`) konfigurasi global.
  - **Sistem Internal (`OrderModule`, `VendorModule`, `PaymentModule`, `ReviewModule`, `ChatModule`)**: Membaca konfigurasi atau snapshot pesanan melalui *in-process contract* atau event.
- **Prakondisi**:
  - Akses ke `SettingsController` dilindungi `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'setting:manage' })`.
  - Baris `PlatformSettings` dengan `id = 'global'` bersifat *self-healing* (otomatis dibuat dengan nilai default oleh `SettingsService.getSettings()` jika tabel kosong).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Platform Admin
    participant Ctrl as SettingsController
    participant Svc as SettingsService
    participant Redis as RedisService
    participant DB as OrderPrismaService (PostgreSQL)
    participant Vnd as VendorModule (PLATFORM_SETTINGS_CONTRACT)

    Note over Vnd,DB: Alur Baca (Cache-Aside + Fail-Open)
    Vnd->>Svc: getEffectiveShopLimits(shopOverride)
    Svc->>Svc: getSettings()
    Svc->>Redis: GET platform:settings:global
    alt Cache Hit
        Redis-->>Svc: JSON PlatformSettingsDto
    else Cache Miss atau Redis Error (Fail-Open)
        Svc->>DB: platformSettings.findUnique({ where: { id: "global" } })
        opt Belum ada baris global
            Svc->>DB: platformSettings.create({ id: "global", defaults... })
        end
        DB-->>Svc: PlatformSettings
        Svc->>Redis: SET platform:settings:global JSON EX 300
    end
    Svc-->>Vnd: EffectiveShopLimits (override toko ?? global default)

    Note over Admin,DB: Alur Tulis & Cache Invalidation
    Admin->>Ctrl: PUT /api/v1/admin/settings (setting:manage)
    Ctrl->>Svc: updateSettings(data)
    Svc->>DB: platformSettings.upsert({ where: { id: "global" }, update, create })
    DB-->>Svc: Updated PlatformSettings
    Svc->>Redis: DEL platform:settings:global
    Svc-->>Ctrl: PlatformSettingsDto
    Ctrl-->>Admin: 200 OK (ResponseInterceptor Envelope)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Singleton `PlatformSettings` & Nilai Default

Model `PlatformSettings` (`platform_settings`) memakai primary key konstan `id = 'global'`. Perlu diperhatikan perbedaan kecil antara nilai *default schema/service* dengan hasil *seeder* pengembangan (`scripts/seed/seed-order.ts`):

| Field | Tipe Prisma | Default Schema & `SettingsService` | Nilai di `seed-order.ts` | Konsumen Utama |
|---|---|---|---|---|
| `platformName` | `String` | `"Larisin B2B Portal"` | `"Larisin B2B Portal"` | Portal Admin / Branding |
| `contactEmail` | `String` | `"b2b-support@larisin.com"` | `"b2b-support@larisin.com"` | Info Kontak Support |
| `commissionRate` | `Float` | `2.0` (2%) | `2.0` | `ParentOrderService.createParentOrder()` (`SubOrder.adminFeePercent`) |
| `minWithdrawal` | `Decimal(12, 2)` | `100000` (Rp 100.000) | `100000` | Referensi kebijakan penarikan |
| `maintenanceMode` | `Boolean` | `false` | `false` | Flag operasional platform |
| `maxStaffPerShop` | `Int` | `20` | `15` | `VendorStaffService` via `getEffectiveShopLimits()` |
| `maxCustomRolesPerShop` | `Int` | `10` | `5` | `VendorStaffService` via `getEffectiveShopLimits()` |
| `staffInviteExpiryHours` | `Int` | `72` | `48` | `VendorStaffService` saat membuat undangan staf |
| `shopAuditRetentionDays` | `Int` | `180` | `180` | `VendorMaintenanceScheduler` (`@Cron('0 30 2 * * *')`) |

### 3.2 Strategi Caching Redis (`platform:settings:global`)

1. **Read Path (`getSettings()`)**:
   - Mencoba membaca kunci `platform:settings:global` dari `RedisService`.
   - Jika terjadi kegagalan koneksi Redis, error ditangkap dengan `try/catch`, dicatat via `this.logger.warn(...)`, lalu sistem melanjutkan pembacaan ke PostgreSQL (**fail-open**).
   - Setelah membaca (atau *lazy-create*) dari PostgreSQL, hasil dikonversi ke `PlatformSettingsDto` (`minWithdrawal: Number(settings.minWithdrawal)`) dan disimpan ke Redis dengan TTL **300 detik (5 menit)**.
2. **Write Path (`updateSettings(data)`)**:
   - Menjalankan `prisma.platformSettings.upsert({ where: { id: 'global' }, update, create })`.
   - Segera memanggil `this.redis.del('platform:settings:global')` agar pembacaan berikutnya mengambil data segar dari PostgreSQL.

> [!WARNING] Implementation Note
> **Tidak Ada Validasi DTO pada `PUT /api/v1/admin/settings`**: `SettingsController.updateSettings(@Body() data: any)` dan `SettingsService.updateSettings(data: any)` belum menggunakan class DTO berdekorator `class-validator`. Akibatnya:
> - Nilai `commissionRate` negatif atau `> 100`, `maxStaffPerShop <= 0`, atau `contactEmail` non-email tidak ditolak oleh `ValidationPipe`.
> - Jika `commissionRate` dikirim sebagai string non-numerik, `parseFloat(data.commissionRate || '2.0')` dapat menghasilkan `NaN`.
> - Pastikan validasi ketat dilakukan di Admin Portal dan jadwalkan pembuatan `UpdatePlatformSettingsDto` sebagai perbaikan prioritas.

### 3.3 Resolusi Kuota Efektif Toko (`PLATFORM_SETTINGS_CONTRACT`)

`OrderModule` mengekspor token `PLATFORM_SETTINGS_CONTRACT` (`useExisting: SettingsService`) dengan kontrak `IPlatformSettingsContract`:

- `getSettings(): Promise<PlatformSettingsDto>`
- `getEffectiveShopLimits(shopOverride?: { maxStaffQuota?: number | null; maxCustomRolesQuota?: number | null }): Promise<EffectiveShopLimits>`

Aturan resolusi pada `getEffectiveShopLimits()`:

- Jika `shopOverride.maxStaffQuota` bertipe `number` dan `> 0`, gunakan nilai override toko tersebut; jika tidak, fallback ke `globalSettings.maxStaffPerShop`.
- Jika `shopOverride.maxCustomRolesQuota` bertipe `number` dan `> 0`, gunakan nilai override toko tersebut; jika tidak, fallback ke `globalSettings.maxCustomRolesPerShop`.
- `inviteExpiryHours` dan `retentionDays` selalu mengikuti konfigurasi global (`staffInviteExpiryHours` dan `shopAuditRetentionDays`).

### 3.4 Peta Batas Lintas Modul (`OrderModule` vs Modul Lain)

`OrderModule` menggunakan pola *in-process contract* (token DI) dan *asynchronous domain events* (`EventEmitter2`), dengan `forwardRef()` pada `ProductCatalogModule`, `VendorModule`, dan `PaymentModule` untuk menyelesaikan *circular module reference*:

| Modul Eksternal | Arah Relasi | Mekanisme Resmi di Kode | Tujuan Integrasi |
|---|---|---|---|
| **PaymentModule** | `Payment` → `Order` (sync) & `Payment` → `Order` (event) & `Order` → `Payment` (event) | `ORDER_CONTRACT.getOrderById()`; `OrderEventHandler` **hanya** mendengar event `payment.success` (belum mendengar `payment.expired`/`payment.failed`); `Order` emit `suborder.cancelled_refund_required` (untuk pembatalan lunas maupun seluruh jalur refund dispute) | Validasi nominal transaksi sebelum buat Midtrans Snap, update status bayar, dan pemicu Closed-Loop Refund. |
| **VendorModule** | Dua arah (sync + event) | `Order` memanggil `VENDOR_CONTRACT` (`getShopDetails`, `getShopsBatch`, `getShopWalletSummary`, `getPlatformWalletTotals`); `Vendor` memanggil `PLATFORM_SETTINGS_CONTRACT.getEffectiveShopLimits()`; `Order` emit `order.paid`, `suborder.completed`, `order.new_seller` | Validasi toko aktif saat checkout, hidrasi profil toko, rekonsiliasi 5-Step Waterfall, escrow settlement ke `SellerWallet`, dan kuota staf/audit. |
| **ProductCatalogModule** | `Order` → `Product` (sync) & `Order` → `Product` (event) | `PRODUCT_CONTRACT` (`checkStockAvailability` hanya di `CartService` & legacy `OrderService` — bukan `ParentOrderService`; `getProductsBatch` di `CartService` & `ParentOrderService`; `getProductIdsByVendorAndCategory`); `Order` emit `parent_order.created`, `suborder.completed`, `suborder.cancelled` | Validasi stok keranjang, verifikasi harga & kategori saat checkout (catatan: berat paket di `ParentOrderService` dibaca dari DTO klien, bukan `productMap`), pengurangan/pengembalian stok & update *sold count*. |
| **ReviewModule** | `Review` → `Order` (sync) & `Order` → `Review` (event) | `@Optional() ORDER_CONTRACT` (`verifyCompletedSubOrderItem`, `getCompletedSubOrderItemsForUser` dengan jendela 30 hari & limit 50 sub-order); `Order` emit `suborder.completed` | Verifikasi *verified purchase* sebelum pembeli boleh memberi ulasan produk. |
| **UserModule / AuthModule** | `Order` → `User` (sync) | `JwtAuthGuard`, `PermissionsGuard`, `USER_CONTRACT` (`getUserById`, `getUsersBatch`) | Autentikasi, RBAC, dan hidrasi nama/email pembeli pada laporan & admin dashboard. |
| **NotificationModule** | `Order` → `Notification` (event) | `EventEmitter2` (`parent_order.created`, `order.new_seller`, `payment.success`, `suborder.shipped`, `suborder.cancel_requested`, `suborder.cancelled`, `suborder.completed`). *Catatan: `order.paid` didengarkan `VendorEventHandler`, `suborder.cancelled_refund_required` didengarkan `PaymentService`, dan cache `platform:settings:global` memakai `RedisModule` global (bukan `NotificationModule`).* | Pengiriman notifikasi email/in-app/push via `NotificationListener` (lihat [Kontrak DI & Event Notification](../../notification-module/30-api-reference/internal-di-and-events.md)). **Catatan P0**: `order.new_seller` & `suborder.cancel_requested` tidak mengirim `vendorEmail` sehingga fallback ke `customerEmail` pembeli (*wrong-recipient email leak*) dan menyimpan `shopId` sebagai `userId` ([Event Ingestion & Idempotent Dispatch](../../notification-module/20-business-flows/event-ingestion-and-idempotent-dispatch.md)). |
| **ChatModule** | `Chat` → `Order` (direct DB) & `Order` → `Chat` (event) | `RoomService` menginjeksi **`OrderPrismaService`** secara langsung pada 3 *call sites* (`room.service.ts:14,26,50,222,273`); `ChatListener` mendengar 3 event: `suborder.completed` (*no-op* — menjaga jendela garansi 7 hari), `suborder.cancelled` (tutup instan), dan `suborder.returned` (tutup instan) | Memeriksa kepemilikan & kelayakan status `SubOrder` (termasuk jendela garansi 7 hari pasca-`COMPLETED`), hidrasi metadata `orderInfo` pada room list/detail, serta sinkronisasi penutupan ruang *Transaction Chat* (lihat [Kontrak & Event Chat](../../chat-module/30-api-reference/internal-contract-and-events.md) & [ADR-0006](../../chat-module/90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)). |

> [!WARNING] Implementation Note
>
> 1. **Pelanggaran Batas Clean Architecture — Direct Export `OrderPrismaService`**: `OrderModule` mengekspor `OrderPrismaService` secara langsung pada `exports: [OrderPrismaService, ORDER_CONTRACT, PLATFORM_SETTINGS_CONTRACT]` (`src/modules/order/order.module.ts:83`), dan `src/modules/chat/service/room.service.ts:14,26,50,222,273` menginjeksi `OrderPrismaService` untuk menjalankan query `this.orderPrisma.subOrder.findUnique(...)` langsung ke database `larisin_orders` di **3 *call sites*** (cek eligibilitas & garansi 7 hari di `L50`, hidrasi `orderInfo` pada `enrichRoomDetail` di `L222`, serta loop **N+1** pada `findRoomsByUserId` di `L273`). Seharusnya kebutuhan ini diabstraksikan ke metode baru di `IOrderContract` (termasuk versi *batch* untuk menghilangkan N+1) agar `OrderPrismaService` tetap privat di dalam `OrderModule` (lihat rencana refaktor di [ADR-0006 Chat Module](../../chat-module/90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)).
> 2. **Metode Kontrak Tidak Terpakai (`checkActiveOrders`) & Fail-Open Event `stock.check-active-orders`**: `ORDER_CONTRACT.checkActiveOrders(productId, vendorId)` memiliki **0 pemanggil** karena `VendorModule` (`ProductStockService`) memakai event `stock.check-active-orders` (`OrderEventHandler:65-83`). Perhatikan dua celah pada handler tersebut: (a) blok `catch` di `order-event.handler.ts:79-82` menelan error DB dan mengembalikan **`false` (fail-open)** sehingga perubahan stok tetap lolos saat DB Order error; dan (b) query hanya memeriksa `status: { in: ['PENDING', 'PROCESSING'] }` sehingga status aktif **`PAID` dan `PACKED` terlewat**.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Non-admin atau staff tanpa permission `setting:manage` mengakses `/api/v1/admin/settings` | Ditolak oleh `PermissionsGuard` | `403 FORBIDDEN` | Tidak ada pembacaan atau perubahan konfigurasi |
| Redis down / timeout saat `getSettings()` | Exception ditangkap; sistem *fail-open* membaca langsung ke PostgreSQL dan tetap mengembalikan DTO | `200 OK` | Latensi sedikit meningkat karena query DB langsung; layanan tetap berjalan |
| Redis down saat `updateSettings()` | PostgreSQL tetap berhasil di-`upsert`; kegagalan `redis.del()` dicatat sebagai warning | `200 OK` | Nilai lama di Redis (jika Redis segera pulih tanpa flush) dapat bertahan maksimal hingga TTL 300 detik berakhir |
| Baris `id = 'global'` belum pernah di-seed | `getSettings()` otomatis membuat baris default secara transparan | `200 OK` | Sistem *self-healing* pada lingkungan baru |
| `commissionRate` diubah admin saat ada pesanan berlangsung | Perubahan hanya berlaku bagi `SubOrder` baru yang dibuat setelah update; `SubOrder` lama tetap memakai snapshot `adminFeePercent` saat checkout | `200 OK` | Akuntansi pesanan historis tetap konsisten dan tidak berubah retroaktif |

---

## 5. Concurrency & Race Conditions

1. **Concurrent Lazy Initialization (`id = 'global'`)**:
   - Jika database benar-benar kosong dan dua request paralel memanggil `getSettings()` bersamaan, keduanya bisa lolos `findUnique() === null` lalu memanggil `platformSettings.create({ id: 'global' })`. Request kedua akan memicu error Prisma `P2002` (*unique constraint violation* pada `id`). Disarankan menjalankan `seed-order.ts` saat bootstrap lingkungan atau mengganti `create` dengan `upsert`.
2. **Cache Stampede & Stale Read Window**:
   - Pada `updateSettings()`, pembaruan DB dan `redis.del()` tidak berada dalam transaksi lintas sistem; terdapat jendela sangat sempit (milidetik) di mana request baca paralel dapat mengisi ulang cache dengan nilai sebelum *commit*, atau jika `redis.del()` gagal, nilai lama bertahan hingga 300 detik.
3. **Rate Limit**:
   - Endpoint `PUT /api/v1/admin/settings` masuk profil `mutation` pada `ApiRateLimitGuard` (90 req/menit).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: `SettingsService` belum mencatat riwayat perubahan konfigurasi ke tabel audit tersendiri; perubahan hanya terpantau lewat `HttpLoggerInterceptor` dan kolom `PlatformSettings.updatedAt`.
- **Domain Events**: Perubahan `PlatformSettings` **tidak** memancarkan domain event; modul lain (seperti `VendorModule`) membaca nilai terbaru melalui `PLATFORM_SETTINGS_CONTRACT` setelah cache Redis diinvalidasi.
- **Sinyal Monitoring**:
  - Warning log `Redis get failed for platform:settings:global` atau `Redis del failed for platform:settings:global` menandakan degradasi konektivitas Redis.
  - Perubahan mendadak pada `commissionRate` atau `maintenanceMode` wajib diawasi melalui alerting akses endpoint `PUT /api/v1/admin/settings`.

---

## 7. Referensi Silang

- Penggunaan `commissionRate` saat checkout: [Multi-Store Split Checkout](./multi-store-split-checkout.md)
- Pengaruh komisi pada laporan: [Financial Reporting & 5-Step Waterfall](./financial-reporting-and-waterfall.md)
- Konsumsi kuota staf & audit di VendorModule: [Shop Activity Audit & Maintenance](../../vendor-module/20-business-flows/shop-activity-audit-and-maintenance.md) dan [Staff Invitations & Custom Roles](../../vendor-module/20-business-flows/staff-invitations-and-custom-roles.md)
- Kunci Redis OrderModule: [Redis Keys](../10-data-model/redis-keys.md)
- Kontrak internal & daftar event: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Arsitektur keseluruhan modul: [Arsitektur Order Module](../00-overview/architecture.md)
