---
title: Panduan Integrasi Order Contracts & Domain Events (Lintas Modul)
module: order-module
doc_type: guide
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/review/service/review.service.ts
  - src/modules/vendor/service/vendor-event.handler.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/chat/service/room.service.ts
---

# Panduan Integrasi Order Contracts & Domain Events (Lintas Modul)

Panduan ini ditujukan bagi developer modul sejawat (`PaymentModule`, `VendorModule`, `ProductCatalogModule`, `ReviewModule`, `NotificationModule`, `ChatModule`) yang perlu membaca data pesanan, mengambil batas kebijakan platform, atau bereaksi terhadap siklus hidup pesanan tanpa melanggar **Bounded Context** database `larisin_orders`.

## 1. Aturan Emas Batas Modul (Contract-First, Bukan Prisma Direct)

> [!CAUTION] DILARANG Menginjeksi `OrderPrismaService` dari Modul Lain!
> Meskipun `src/modules/order/order.module.ts` baris 83 saat ini masih mengekspor `OrderPrismaService` (`exports: [OrderPrismaService, ORDER_CONTRACT, PLATFORM_SETTINGS_CONTRACT]`), ekspor tersebut adalah **legacy tech debt** yang saat ini hanya dipakai oleh `ChatModule` (`src/modules/chat/service/room.service.ts`, baris 14 & 26) untuk memeriksa kelayakan *Transaction Chat*.
>
> **Semua fitur baru di modul mana pun DILARANG mengimpor `OrderPrismaService` secara langsung.** Selalu gunakan token kontrak `ORDER_CONTRACT` atau `PLATFORM_SETTINGS_CONTRACT`, atau usulkan penambahan method baru di `IOrderContract` apabila data yang dibutuhkan belum tersedia. Jika `OrderModule` suatu saat dipisah menjadi microservice terpisah, modul yang mengakses `OrderPrismaService` langsung akan rusak total.

---

## 2. Mengonsumsi `ORDER_CONTRACT` (Sinkron)

Token kontrak didefinisikan di `src/modules/order/contract/order.contract.ts` dan diimplementasikan oleh `OrderContractImpl`:

| Method `IOrderContract` | Konsumen Aktif | Kegunaan |
| --- | --- | --- |
| `getOrderById(orderId)` | `PaymentService` (`payment.service.ts` L93) | Mengambil *snapshot* pembayaran (`totalAmount`, `userId`, `status`, `paymentStatus`) untuk anti-IDOR dan validasi nominal sebelum membuat Snap token |
| `verifyCompletedSubOrderItem(userId, subOrderId, productId)` | `ReviewService` | Memverifikasi apakah user benar-benar membeli produk tersebut pada *sub-order* berstatus `COMPLETED` sebelum mengizinkan submit ulasan |
| `getCompletedSubOrderItemsForUser(userId, subOrderId?)` | `ReviewService` (`review.service.ts` L45) | *Self-healing sync* seluruh item `COMPLETED` dalam 30 hari terakhir (maks. 50 *sub-order*) untuk membangun `ReviewEligibility` |
| `checkActiveOrders(productId, vendorId)` | *(Belum dipanggil — `VendorModule` (`ProductStockService`) memakai event `stock.check-active-orders`)* | Mengecek apakah produk memiliki `SubOrder` aktif (`PENDING` / `PROCESSING`; **catatan**: `OrderEventHandler:74-82` fail-open `return false` saat error DB dan belum memeriksa status `PAID`/`PACKED`) |

### Contoh 2.1: Validasi Pembayaran Anti-IDOR (Pola `PaymentService`)

```ts
import { Inject, Injectable } from '@nestjs/common';
import {
  ORDER_CONTRACT,
  type IOrderContract,
} from '../../order/contract/order.contract.js';
import {
  ConflictAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class PaymentInitiationExample {
  constructor(
    @Inject(ORDER_CONTRACT) private readonly orderContract: IOrderContract,
  ) {}

  async validateBeforePay(orderId: string, actorUserId: string): Promise<number> {
    const order = await this.orderContract.getOrderById(orderId);
    if (!order) {
      throw new NotFoundAppException('Order tidak ditemukan', ErrorCode.ORDER_NOT_FOUND);
    }

    if (order.userId !== actorUserId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki akses untuk membayar pesanan ini',
        ErrorCode.FORBIDDEN,
      );
    }

    if (order.status === 'CANCELLED' || order.paymentStatus === 'PAID') {
      throw new ConflictAppException(
        'Pesanan tidak dapat dibayar pada status saat ini',
        ErrorCode.PAYMENT_FAILED,
      );
    }

    return order.totalAmount;
  }
}
```

### Contoh 2.2: Verifikasi Hak Ulasan & Self-Healing (Pola `ReviewService`)

Gunakan `@Optional()` jika modul Anda memiliki dependensi sirkular dengan `OrderModule` (`forwardRef(() => OrderModule)`):

```ts
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ORDER_CONTRACT,
  type IOrderContract,
} from '../../order/contract/order.contract.js';

@Injectable()
export class ReviewEligibilityExample {
  constructor(
    @Optional()
    @Inject(ORDER_CONTRACT)
    private readonly orderContract?: IOrderContract,
  ) {}

  async canUserReviewProduct(
    userId: string,
    subOrderId: string,
    productId: string,
  ): Promise<boolean> {
    if (!this.orderContract) return false;

    const verifiedItem = await this.orderContract.verifyCompletedSubOrderItem(
      userId,
      subOrderId,
      productId,
    );
    return verifiedItem !== null;
  }
}
```

---

## 3. Mengonsumsi `PLATFORM_SETTINGS_CONTRACT` (Sinkron + Redis Cache)

Token `PLATFORM_SETTINGS_CONTRACT` (`src/modules/order/contract/platform-settings.contract.ts`) diikat langsung ke `SettingsService` yang otomatis memanfaatkan Redis cache `platform:settings:global` (TTL 300 detik). Kontrak ini dikonsumsi oleh `VendorStaffService` dan `VendorMaintenanceScheduler`.

```ts
import { Inject, Injectable } from '@nestjs/common';
import {
  PLATFORM_SETTINGS_CONTRACT,
  type IPlatformSettingsContract,
} from '../../order/contract/platform-settings.contract.js';

@Injectable()
export class ShopGovernanceExample {
  constructor(
    @Inject(PLATFORM_SETTINGS_CONTRACT)
    private readonly platformSettings: IPlatformSettingsContract,
  ) {}

  async resolveShopQuota(shop: {
    maxStaffQuota?: number | null;
    maxCustomRolesQuota?: number | null;
  }) {
    // Mengembalikan { maxStaff, maxCustomRoles, inviteExpiryHours, retentionDays }
    // Memprioritaskan override spesifik toko > 0, lalu fallback ke PlatformSettings global
    return this.platformSettings.getEffectiveShopLimits({
      maxStaffQuota: shop.maxStaffQuota,
      maxCustomRolesQuota: shop.maxCustomRolesQuota,
    });
  }
}
```

---

## 4. Mendengarkan Domain Events `OrderModule` secara Idempoten

Seluruh event asinkron `OrderModule` dipublikasikan menggunakan **`EventEmitter2`** in-process (NestJS `@nestjs/event-emitter`). Empat event utama yang paling kritikal untuk diintegrasikan oleh modul lain adalah:

| Nama Event | Pemancar (`parent-order.service.ts`) | Payload Utama | Konsumen Utama |
| --- | --- | --- | --- |
| `parent_order.created` | `createParentOrder` (L781) | `parentOrderId`, `userId`, `totalAmount`, `subtotal`, `totalShippingCost`, `discountAmount`, `subOrders[]` (berisi `items[]` dengan `productId`, `quantity`, `price`) | `ProductCatalogModule` (kurangi stok), `NotificationModule` ([Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md)) |
| `suborder.completed` | `markSubOrderAsCompleted` via `emitAsync` (L4411) | `subOrderId`, `parentOrderId`, `shopId`, `userId`, `items[]`, `productSubtotal`, `shippingCost`, `adminFeePercent`, `adminFeeAmount`, `netAmount` *(string Decimal)* | `VendorModule` (`VendorEventHandler` kredit `SellerWallet`), `ProductCatalogModule` (sold count), `ReviewModule` (eligibility), `ChatModule`, `NotificationModule`, `PaymentModule` |
| `suborder.cancelled` | `cancelSubOrder` (L2933) & `vendorCancelSubOrder` (L3072) | `subOrderId`, `parentOrderId`, `shopId`, `userId`, `reason`, `reasonCode`, `totalAmount`, `buyerPaidAmount`, `items[]` (`productId`, `quantity`) | `ProductCatalogModule` (kembalikan stok), `NotificationModule`, `ChatModule`, `PaymentModule` |
| `suborder.cancelled_refund_required` | `cancelSubOrder`, `vendorCancelSubOrder`, `respondSubOrderDispute`, `confirmSubOrderReturnReceived`, `mediateSubOrderDispute` | `subOrderId`, `parentOrderId`, `amount` *(buyerPaidAmount / refundAmount)*, `reason`, opsional `shopId`, `userId`, `reasonCode` | `PaymentModule` (`PaymentService` / `PaymentRefundService` mengeksekusi *Closed-Loop Refund* Midtrans; **catatan**: error Midtrans ditelan dengan status `Refund.status = 'PROCESSED'` + `directRefundSucceeded: false` di `PaymentLog.rawData`, lihat [Closed-Loop Refund](../../payment-module/20-business-flows/closed-loop-refund-and-cost-allocation.md)) |

> [!WARNING] Implementation Note — Idempotensi Listener adalah Kewajiban Konsumen
> Karena `markSubOrderAsCompleted` saat ini belum menggunakan `updateMany` kondisional atomik dan `markParentOrderAsPaid` belum idempoten, sebuah event seperti `suborder.completed` atau `order.paid` **berpotensi terkirim lebih dari sekali** pada kondisi konkurensi atau retry manual. Oleh karena itu, **setiap listener WAJIB menerapkan deduplikasi/idempotensi** menggunakan `subOrderId` (atau `parentOrderId`) sebagai kunci unik di database konsumen!

### Contoh Listener Idempoten (Pola `VendorEventHandler`)

```ts
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

interface SubOrderCompletedEvent {
  subOrderId: string;
  parentOrderId?: string;
  shopId: string;
  userId?: string;
  netAmount: string;
  items?: Array<{
    productId: string;
    quantity: number;
  }>;
}

@Injectable()
export class SafeOrderEventConsumer {
  private readonly logger = new Logger(SafeOrderEventConsumer.name);

  @OnEvent('suborder.completed', { async: true })
  async handleSubOrderCompleted(payload: SubOrderCompletedEvent): Promise<void> {
    if (!payload.subOrderId || !payload.shopId || !payload.netAmount) {
      this.logger.warn('[SubOrderCompleted] Payload tidak lengkap, dilewati.');
      return;
    }

    try {
      // 1. Cek idempotensi (misal: unique constraint referenceId = payload.subOrderId di DB modul Anda)
      // 2. Parse nominal dari string menggunakan Decimal (JANGAN pakai Number/parseFloat untuk akuntansi)
      // 3. Tangkap error agar tidak membatalkan listener lain yang terdaftar pada event yang sama
      this.logger.log(
        `[SubOrderCompleted] Memproses subOrderId=${payload.subOrderId} netAmount=${payload.netAmount}`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[SubOrderCompleted] Gagal memproses subOrderId=${payload.subOrderId}: ${message}`,
      );
    }
  }
}
```

> [!NOTE] Daftar Orphan Events (Tidak Memiliki Listener Aktif)
> Sebagai transparansi integrasi, tiga event berikut dipancarkan di dalam `OrderModule` tetapi per `2026-11-24` **belum memiliki listener aktif** di modul mana pun: `suborder.dispute_created`, `order.created` (legacy), dan `order.processing` (legacy). Jangan berasumsi bahwa memancarkan event tersebut otomatis mengirim email/push notification sampai listener ditambahkan di `NotificationModule` (lihat [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md) dan panduan [Menambahkan Tipe Notifikasi Baru](../../notification-module/50-guides/adding-a-new-notification-type.md)).

## Referensi Terkait

- [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md) — Katalog lengkap seluruh 13 emitted events & 2 listened events.
- [20-business-flows/platform-settings-and-cross-module-boundaries.md](../20-business-flows/platform-settings-and-cross-module-boundaries.md) — Diagram arsitektur lintas modul.
- [50-guides/common-pitfalls.md](./common-pitfalls.md) — Anti-pattern injeksi `OrderPrismaService` lintas modul.
- [Katalog Notifikasi Lintas Modul (`NotificationModule`)](../../notification-module/20-business-flows/cross-module-notification-catalog.md) — Peta aktif & orphan events menuju `NotificationListener`.
- [Panduan Menambahkan Tipe Notifikasi Baru (`NotificationModule`)](../../notification-module/50-guides/adding-a-new-notification-type.md) — Langkah menambah listener & template Handlebars baru.
