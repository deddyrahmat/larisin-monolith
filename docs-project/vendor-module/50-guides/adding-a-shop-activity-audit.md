---
title: Panduan Menambahkan Audit Log Aktivitas Toko (ShopActivityLog)
module: vendor-module
doc_type: guide
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/prisma/vendor/schema.prisma
---

# Panduan Menambahkan Audit Log Aktivitas Toko (ShopActivityLog)

Ketika toko memiliki banyak staf (`Admin Toko`, `Operasional Gudang`, `Keuangan Toko`, atau peran kustom), pemilik toko wajib dapat melacak **siapa mengubah apa, kapan, dari IP mana, dan nilai sebelum/sesudahnya**. Larisin menyediakan mekanisme audit *non-blocking* berbasis `EventEmitter2` melalui `ShopAuditPublisher` → `ShopActivityAuditListener` → tabel PostgreSQL `shop_activity_logs`.

## 1. Arsitektur Alur Audit

```mermaid
sequenceDiagram
    participant C as "Controller (Product / Order / Vendor)"
    participant S as "Domain Service"
    participant P as "ShopAuditPublisher"
    participant L as "ShopActivityAuditListener (@OnEvent async)"
    participant DB as "PostgreSQL larisin_vendors (shop_activity_logs)"

    C->>S: Panggil mutasi dengan @CurrentActor() actor
    S->>S: Simpan perubahan domain & hitung diff
    S->>P: shopAuditPublisher.emit(payload)
    P-->>S: Return segera (fire-and-forget)
    P-)L: Event 'vendor.activity.logged'
    L->>DB: INSERT shop_activity_logs (snapshot actor + changes)
```

Keuntungan desain ini:

1. **Zero Latensi Tambahan**: Pemancaran event bersifat asinkron (`{ async: true }`) dan kegagalan penulisan log tidak membatalkan transaksi bisnis utama.
2. **Immutable Actor Snapshot**: Nama, email, dan peran pelaku dicatat sebagai *snapshot* (`actorNameSnapshot`, `actorEmailSnapshot`, `actorRoleSnapshot`) sehingga tetap akurat meskipun staf tersebut kelak diberhentikan atau diganti perannya.
3. **Zero Object Storage Footprint**: Audit log disimpan penuh di PostgreSQL dengan indeks `(shopId, createdAt DESC)` dan `(shopId, category, createdAt DESC)`, lalu dibersihkan otomatis setelah 180 hari oleh `VendorMaintenanceScheduler`.

## 2. Langkah-Langkah Implementasi (Lintas Modul maupun Internal Vendor)

### Langkah 1: Pastikan Modul Anda Mengimpor `VendorModule`

`VendorModule` (`src/modules/vendor/vendor.module.ts`) sudah mengekspor `ShopAuditPublisher`:

```ts
exports: [VENDOR_CONTRACT, ShopAuditPublisher, VendorStaffService],
```

Pada modul konsumen (misalnya `ProductCatalogModule` atau `OrderModule`), cukup pastikan `VendorModule` ada pada array `imports`.

### Langkah 2: Ekstrak `ActorContext` di Controller dengan `@CurrentActor()`

Gunakan decorator `@CurrentActor()` (`src/core/decorators/current-actor.decorator.ts`) pada handler yang sudah dilindungi `JwtAuthGuard`:

```ts
import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

@Controller('products')
export class ProductMutationController {
  constructor(private readonly productService: ProductCatalogService) {}

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  @Patch(':shopId/:productId')
  async updateProduct(
    @Param('shopId') shopId: string,
    @Param('productId') productId: string,
    @Body() dto: UpdateProductDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.productService.update(shopId, productId, dto, actor);
  }
}
```

`@CurrentActor()` secara otomatis mengisi `userId`, `email`, `name`, `roleName`, `shopId`, `isOwner`, `ipAddress` (via `resolveTrustedClientIp` anti-XFF-spoofing), `userAgent`, dan `traceId`.

### Langkah 3: Suntikkan `ShopAuditPublisher` & Emit Event di Service

Contoh nyata lintas modul dapat dilihat pada `src/modules/product-catalog/service/product-catalog.service.ts` (baris 62 dan 204–235). Untuk kode baru, gunakan properti **`targetLabel`** dan **`changes`** agar 100% tersimpan oleh `ShopActivityAuditListener`:

```ts
import { Injectable } from '@nestjs/common';
import { ShopAuditPublisher } from '../../../core/audit/shop-audit.publisher.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

@Injectable()
export class ExampleShopFeatureService {
  constructor(private readonly shopAuditPublisher: ShopAuditPublisher) {}

  async updateProductPrice(
    shopId: string,
    product: { id: string; name: string; price: number; discountPercent: number },
    newPrice: number,
    newDiscountPercent: number,
    actor: ActorContext,
  ) {
    // 1. Hitung diff hanya untuk field non-sensitif yang dipantau
    const changes = this.shopAuditPublisher.computeDiff(
      { price: product.price, discountPercent: product.discountPercent },
      { price: newPrice, discountPercent: newDiscountPercent },
    );

    // 2. Hanya emit jika benar-benar ada perubahan
    if (changes) {
      this.shopAuditPublisher.emit({
        shopId,
        actor,
        category: 'PRODUCT',
        action: 'PRODUCT_PRICE_UPDATED',
        targetType: 'PRODUCT',
        targetId: product.id,
        targetLabel: product.name,
        changes,
      });
    }
  }
}
```

> [!WARNING] Implementation Note — Gunakan `changes` dan `targetLabel` (Bukan `diff` / `targetName`)
> Pada `src/modules/vendor/service/shop-activity-audit.listener.ts` baris 15–47, listener saat ini membaca properti **`payload.targetLabel`** dan **`payload.changes`** saat menyimpan ke tabel `shop_activity_logs`. Meskipun interface `ShopActivityEventPayload` di `shop-audit.publisher.ts` juga mencantumkan field opsional legacy `diff` dan `targetName` (yang masih dipakai beberapa pemanggil lama di `VendorStaffService`, `VendorService`, dan `ProductCatalogService`), listener **belum** melakukan fallback `changes ?? diff` atau `targetLabel ?? targetName`.
>
> Oleh karena itu, **semua implementasi baru WAJIB mengisi `targetLabel` dan `changes`** agar detail target dan diff benar-benar tersimpan di kolom database `targetLabel` dan `changes`!

## 3. Panduan Struktur Field Audit & Larangan PII

### 3.1 Nilai Valid `category` (`ActivityLogCategory`)

Wajib salah satu dari 6 enum yang didefinisikan pada `src/prisma/vendor/schema.prisma`:

| Category | Contoh `action` | Contoh `targetType` |
| --- | --- | --- |
| `PRODUCT` | `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_STOCK_UPDATED`, `PRODUCT_DELETED` | `PRODUCT` |
| `PROMOTION` | `PROMO_DISCOUNT_SET`, `VOUCHER_CREATED` | `PRODUCT`, `VOUCHER` |
| `ORDER` | `ORDER_PROCESSED`, `ORDER_SHIPPED`, `ORDER_CANCELLED` | `SUB_ORDER` |
| `STAFF` | `STAFF_INVITED`, `STAFF_INVITATION_ACCEPTED`, `STAFF_UPDATED`, `STAFF_REMOVED`, `CUSTOM_ROLE_CREATED` | `STAFF_INVITATION`, `SHOP_MEMBER`, `CUSTOM_ROLE` |
| `SHOP` | `SHOP_INFO_UPDATED`, `SHOP_COURIER_UPDATED` | `SHOP`, `SHOP_COURIER` |
| `FINANCE` | `BANK_ACCOUNT_UPDATED`, `WITHDRAWAL_REQUESTED`, `WITHDRAWAL_CANCELLED` | `BANK_ACCOUNT`, `WITHDRAWAL` |

### 3.2 Daftar Field yang Dilarang Masuk ke `changes`

Karena `shop_activity_logs` dapat dibaca oleh seluruh staf toko yang memiliki izin `shop:read` dan diekspor ke Excel/CSV oleh pemegang izin `report:read`, **jangan pernah** menyertakan:

- Password / hash password / token sesi / `rawToken` undangan staf
- Kode OTP 6 digit
- URL atau nomor dokumen KTP / NPWP
- Nomor rekening bank utuh (jika harus dicatat, selalu masking menjadi `***XXXX`)

Gunakan parameter `watchedKeys` pada `shopAuditPublisher.computeDiff(before, after, ['name', 'price', 'stock'])` sebagai whitelist field yang aman direkam.

## 4. Verifikasi Hasil Audit Log

Setelah menjalankan endpoint mutasi, verifikasi hasilnya melalui API audit toko (membutuhkan izin `shop:read` pada `shopId` tersebut):

```bash
# Ambil 20 log aktivitas terbaru (default 30 hari terakhir)
curl -s "http://localhost:8010/api/v1/vendors/shp_vendor_001/activity-logs?category=PRODUCT&page=1&limit=20" \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# Ekspor log aktivitas ke CSV atau XLSX (membutuhkan izin report:read)
curl -s -L "http://localhost:8010/api/v1/vendors/shp_vendor_001/activity-logs/export?format=csv" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -o audit-log.csv
```

Contoh item respons pada `data.items[0]`:

```json
{
  "id": "clx...",
  "shopId": "shp_vendor_001",
  "actorUserId": "usr_staff_001",
  "actorNameSnapshot": "Fikri Pratama Admin",
  "actorEmailSnapshot": "staff.gadgeton@larisin.com",
  "actorRoleSnapshot": "Admin Toko",
  "category": "PRODUCT",
  "action": "PRODUCT_PRICE_UPDATED",
  "targetType": "PRODUCT",
  "targetId": "prd_dev_001",
  "targetLabel": "iPhone 16 Pro Max 256GB Desert Titanium",
  "changes": {
    "before": { "price": 21999000 },
    "after": { "price": 20999000 }
  },
  "ipAddress": "127.0.0.1",
  "userAgent": "curl/8.7.1",
  "traceId": "trc-...",
  "createdAt": "2026-11-24T01:30:00.000Z"
}
```

## 5. Dokumen Terkait

- [Privasi Data (UU PDP), Retensi 180 Hari & Observabilitas](../40-security/data-privacy-and-operations.md)
- [Panduan Melindungi Endpoint Vendor](./protecting-a-vendor-endpoint.md)
- [Kesalahan Umum & Anti-Patterns](./common-pitfalls.md)
