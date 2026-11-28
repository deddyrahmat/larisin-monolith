---
title: Internal Contract, Domain Events & Cron Schedulers — Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/contract/review.contract.ts
  - src/modules/review/contract/review-contract.impl.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/user/contract/user.contract.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/notification/service/notification.listener.ts
---

# Internal Contract, Domain Events & Cron Schedulers — Review Module

Dokumen ini mendokumentasikan seluruh batas integrasi internal (*in-process*) `review-module` di dalam **Larisin Monolith**, mencakup:

- **1 Exposed Internal Contract** (`REVIEW_CONTRACT`)
- **2 Consumed Internal Contracts** (`USER_CONTRACT`, `ORDER_CONTRACT`)
- **3 Emitted Domain Events** (`review.rating.updated`, `review.created`, `review.reminder`) via `EventEmitter2`
- **1 Listened Domain Event** (`suborder.completed`)
- **3 Scheduled Jobs** (`@Cron` pada `ReviewScheduler`)

---

## 1. Diagram Integrasi Lintas Modul

```mermaid
flowchart LR
    subgraph Upstream ["Upstream Modules & Triggers"]
        ORD["OrderModule<br/>(ParentOrderService & OrderContractImpl)"]
        USR["UserModule<br/>(UserContractImpl)"]
        CRON["NestJS ScheduleModule<br/>(3 @Cron Jobs)"]
    end

    subgraph ReviewMod ["ReviewModule (src/modules/review/)"]
        LST["ReviewListener<br/>@OnEvent('suborder.completed')"]
        SVC["ReviewService<br/>(Core & Dual Rating Engine)"]
        SCH["ReviewScheduler<br/>(Reminders, Video GC, Expiry)"]
        CTR["ReviewContractImpl<br/>(REVIEW_CONTRACT)"]
    end

    subgraph Downstream ["Downstream Consumers & Infra"]
        PROD["ProductCatalogModule<br/>(ProductEventListener)"]
        NOTIF["NotificationModule<br/>(NotificationListener)"]
        FG["File Gateway :8001<br/>(FileUploaderService)"]
        NONE["0 Callers / 0 Listeners<br/>(Unused / Orphan)"]
    end

    ORD -->|"Event (ACTIVE): suborder.completed"| LST
    SVC -->|"Sync DI: ORDER_CONTRACT<br/>getCompletedSubOrderItemsForUser()<br/>verifyCompletedSubOrderItem()"| ORD
    SVC -->|"Sync DI: USER_CONTRACT<br/>getUser() [N+1 per review]"| USR
    CRON -->|"00:00 | Hourly | 01:00"| SCH

    SVC -->|"Event (ACTIVE): review.rating.updated"| PROD
    SVC -.->|"Event (ORPHAN): review.created"| NONE
    SCH -.->|"Event (ORPHAN): review.reminder"| NONE
    SCH -->|"abortVideoUpload()"| FG
    CTR -.->|"Sync DI (0 Callers):<br/>getProductRatingAggregate()"| NONE
    NOTIF -.->|"Belum listen review.created<br/>& review.reminder"| NONE
```

---

## 2. Exposed Internal Contract — `REVIEW_CONTRACT`

`ReviewModule` mendaftarkan dan mengekspor token DI `REVIEW_CONTRACT` (`src/modules/review/review.module.ts` baris 39–44) agar modul lain dalam monolith dapat membaca agregat rating produk secara sinkron tanpa mengakses tabel `larisin_reviews` secara langsung.

### Definisi Interface (`src/modules/review/contract/review.contract.ts`)

```typescript
export const REVIEW_CONTRACT = 'REVIEW_CONTRACT';

export interface IReviewContract {
  getProductRatingAggregate(productId: string): Promise<any | null>;
}
```

### Implementasi (`src/modules/review/contract/review-contract.impl.ts`)

```typescript
@Injectable()
export class ReviewContractImpl implements IReviewContract {
  constructor(private readonly prisma: ReviewPrismaService) {}

  async getProductRatingAggregate(productId: string): Promise<any | null> {
    return this.prisma.productRatingAggregate.findUnique({
      where: { productId },
    });
  }
}
```

> [!WARNING] Implementation Note
>
> 1. **0 Pemanggil (*0 Callers*) di Seluruh Monolith**: Berdasarkan pencarian menyeluruh pada direktori `src/`, belum ada satu pun modul (termasuk `ProductCatalogModule`) yang menginjeksi `REVIEW_CONTRACT` maupun `ReviewService`. Sinkronisasi rating ke katalog produk saat ini bergantung sepenuhnya pada event asinkron `review.rating.updated`.
> 2. **Tipe Kembalian `Promise<any | null>`**: Kontrak mengembalikan entitas Prisma mentah `ProductRatingAggregate` bertipe `any`, belum menggunakan DTO/interface bertipe ketat (*strictly typed snapshot*).

---

## 3. Consumed Internal Contracts

`ReviewModule` mengimpor `UserModule` dan `OrderModule` (`review.module.ts` baris 22–23) untuk mengonsumsi dua kontrak internal di `ReviewService`.

### 3.1 `USER_CONTRACT` (`src/modules/user/contract/user.contract.ts`)

Diinjeksi wajib (`@Inject(USER_CONTRACT)`) di `ReviewService`. Method yang dipanggil oleh `review-module` hanya **`getUser(userId)`** di dalam `ReviewService.getProductReviews()` (baris 699) untuk memperkaya field `userName` dan `userAvatar` pada ulasan non-anonim.

```typescript
export const USER_CONTRACT = 'USER_CONTRACT';

export interface GetUserResult {
  user_id: string;
  email: string;
  name: string;
  role: string;
  avatar: string;
  phone: string;
  created_at: number;
  updated_at: number;
}

export interface IUserContract {
  getUser(userId: string): Promise<GetUserResult>;
  // ... method lain tidak dipanggil oleh review-module
}
```

> [!WARNING] Implementation Note
> **Pola N+1 Query Lintas Database**: `UserContractImpl.getUser()` menjalankan satu kueri `prisma.user.findFirst()` ke database `larisin_users` untuk setiap panggilan. Di `ReviewService.getProductReviews()`, method ini dipanggil di dalam `reviews.map(async (r) => ...)` melalui `Promise.all` (tanpa *batching* `getUsersByIds()` maupun cache Redis). Jika halaman ulasan berisi 50 ulasan non-anonim, 50 kueri PostgreSQL terpisah langsung dieksekusi paralel.

### 3.2 `ORDER_CONTRACT` (`src/modules/order/contract/order.contract.ts`)

Diinjeksi opsional (`@Optional() @Inject(ORDER_CONTRACT)`) di `ReviewService` untuk menjalankan mekanisme *Self-Healing Verified Purchase*.

```typescript
export const ORDER_CONTRACT = 'ORDER_CONTRACT';

export interface VerifiedCompletedOrderItem {
  subOrderId: string;
  userId: string;
  shopId: string;
  productId: string;
  productName: string;
  productImageUrl: string | null;
  completedAt: Date;
}

export interface IOrderContract {
  verifyCompletedSubOrderItem(
    userId: string,
    subOrderId: string,
    productId: string,
  ): Promise<VerifiedCompletedOrderItem | null>;

  getCompletedSubOrderItemsForUser(
    userId: string,
    subOrderId?: string,
  ): Promise<VerifiedCompletedOrderItem[]>;
}
```

| Method | Lokasi Panggilan di `ReviewService` | Perilaku di `OrderContractImpl` |
|---|---|---|
| `getCompletedSubOrderItemsForUser(userId, subOrderId?)` | `syncCompletedOrderEligibilities()` (dipanggil di awal `GET /reviews/eligibilities`) | Mengambil maksimal **50 SubOrder terbaru** (`take: 50`) milik `userId` berstatus `COMPLETED` dengan `updatedAt ≥ now - 30 hari`, lalu meratakan daftar `items`. |
| `verifyCompletedSubOrderItem(userId, subOrderId, productId)` | `createReview()` (jalur *Zero-Trust Authoritative Self-Healing*) | Memverifikasi kepemilikan SubOrder dan status `COMPLETED`; mencocokkan `productId` (atau fallback ke `subOrder.items[0]` jika `productId` kosong). |

---

## 4. Emitted Domain Events (`EventEmitter2`)

Seluruh event dipancarkan secara *in-process* menggunakan `@nestjs/event-emitter` (`EventEmitterModule.forRoot({ wildcard: true })` di `src/app.module.ts`).

| Event Name | Emitter | Status | Active Listener(s) |
|---|---|---|---|
| `review.rating.updated` | `ReviewService.recalculateProductAggregate()` | **ACTIVE** | `ProductEventListener.handleReviewRatingUpdated()` (`src/modules/product-catalog/service/product-event.listener.ts`) |
| `review.created` | `ReviewService.createReview()` | **ORPHAN (0 listeners)** | Tidak ada |
| `review.reminder` | `ReviewScheduler.sendReviewReminders()` | **ORPHAN (0 listeners)** | Tidak ada |

### 4.1 `review.rating.updated` (ACTIVE)

Dipancarkan setiap kali `recalculateProductAggregate()` selesai memperbarui `ProductRatingAggregate` (pada `POST /reviews` dan `PATCH /reviews/:id` saat `rating` berubah).

```typescript
export interface ReviewRatingUpdatedPayload {
  productId: string;
  newAverageRating: number;   // Arithmetic mean untuk tampilan UI
  newBayesianScore: number;   // Bayesian average (C = 10, m = 4.2) untuk peringkat
  totalReviews: number;
  ratingDistribution: {
    1: number;
    2: number;
    3: number;
    4: number;
    5: number;
  };
  timestamp: string;          // ISO-8601
}
```

**Konsumen Aktif (`ProductEventListener.handleReviewRatingUpdated`)**:

- Memperbarui kolom `Product.rating = payload.newAverageRating`, `Product.ratingScore = payload.newBayesianScore`, dan `Product.reviewCount = payload.totalReviews` di database `larisin_products`.
- Field `ratingDistribution` dan `timestamp` saat ini tidak digunakan oleh `ProductEventListener`.

> [!WARNING] Implementation Note
> `AdminReviewController.updateStatus()` (`PUT /admin/reviews/:id/status`) **tidak memanggil** `recalculateProductAggregate()`, sehingga event `review.rating.updated` **tidak dipancarkan** saat admin menyembunyikan (`HIDDEN`) atau menghapus (`DELETED`) ulasan. Selain itu, pemanggilan `eventEmitter.emit()` berada di dalam transaksi Prisma — apabila transaksi mengalami *rollback* setelah baris 388, event tetap telanjur terkirim ke `ProductCatalogModule`.

### 4.2 `review.created` (ORPHAN — 0 Listeners)

Dipancarkan di akhir `ReviewService.createReview()` (baris 327–334) setelah transaksi Prisma berhasil di-commit.

```typescript
export interface ReviewCreatedPayload {
  reviewId: string;
  productId: string;
  userId: string;
  shopId: string;
  rating: number;      // Hasil evaluasi: Number(rating) || 5
  timestamp: string;   // ISO-8601
}
```

> [!WARNING] Implementation Note
> **Orphan Event (0 Listeners)**: Belum ada modul yang mendengarkan `review.created` (termasuk `NotificationListener` di `src/modules/notification/service/notification.listener.ts`). Akibatnya, penjual saat ini **tidak menerima notifikasi otomatis** saat pembeli mengirim ulasan baru pada produknya. Lihat peta orphan events di [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md) dan panduan integrasinya di [Menambahkan Tipe Notifikasi Baru](../../notification-module/50-guides/adding-a-new-notification-type.md).

### 4.3 `review.reminder` (ORPHAN — 0 Listeners)

Dipancarkan oleh `ReviewScheduler.sendReviewReminders()` (baris 53–58) untuk pengingat ulasan hari ke-3 (`D3`), hari ke-14 (`D14`), dan hari ke-25 (`D25`).

```typescript
export interface ReviewReminderPayload {
  userId: string;
  subOrderId: string;
  reminderType: 'D3' | 'D14' | 'D25';
  timestamp: string;   // ISO-8601
}
```

> [!WARNING] Implementation Note
>
> 1. **Orphan Event (0 Listeners)**: `NotificationListener` belum memiliki handler `@OnEvent('review.reminder')`, sehingga seluruh event pengingat harian saat ini tidak menghasilkan email, push notification, maupun notifikasi in-app (meski kolom `ReviewEligibility.remindersSent` tetap dinaikkan menjadi 1, 2, lalu 3). Untuk mengaktifkan pengingat ini, ikuti [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md) dan [Panduan Menambahkan Tipe Notifikasi Baru](../../notification-module/50-guides/adding-a-new-notification-type.md).
> 2. **Payload Tidak Menyertakan `productName` & `productId`**: Meskipun entitas `el` (`ReviewEligibility`) memiliki `el.id`, `el.productId`, `el.productName`, dan `el.productImageUrl`, payload `review.reminder` tidak menyertakan field tersebut — menyulitkan pembuatan template notifikasi yang menyebut nama produk jika listener nanti diaktifkan.

---

## 5. Listened Domain Event — `suborder.completed`

`ReviewListener.handleSubOrderCompleted()` (`src/modules/review/service/review.listener.ts`) mendengarkan satu event domain dari `OrderModule`:

- **Emitter**: `ParentOrderService` (`src/modules/order/service/parent-order.service.ts` baris 4411, dipancarkan dengan `await this.eventEmitter.emitAsync('suborder.completed', ...)`).
- **Listener Paralel Lain di Monolith**: `NotificationListener`, `ProductEventListener`, `VendorEventHandler`, [`ChatListener`](../../chat-module/20-business-flows/room-lifecycle-and-guarantee-window.md) (*intentional no-op* untuk menjaga ruang chat tetap aktif selama jendela garansi 7 hari, bukan auto-close), dan `PaymentGateway`.

### Payload yang Dikirim `ParentOrderService`

```typescript
export interface SubOrderCompletedPayload {
  subOrderId: string;
  parentOrderId: string;
  shopId: string;
  shopName: string;
  userId: string;
  customerName?: string;
  customerEmail?: string;
  vendorEmail?: string;
  items: Array<{
    productId: string;
    productName: string;
    productImageUrl: string | null;
    quantity: number;
    price: number;
  }>;
  productSubtotal: string;
  shippingCost: string;
  adminFeePercent: string;
  adminFeeAmount: string;
  netAmount: string;
  timestamp: string;
}
```

### Perilaku `ReviewListener`

- Menghitung `expiresAt = now + 30 hari`.
- Melakukan iterasi pada `payload.items` dan mengeksekusi **idempoten `upsert`** pada `review_eligibilities` dengan kunci unik komposit `userId_subOrderId_productId` (juga menerima fallback `item.productImage` selain `item.productImageUrl`).
- Error per item ditelan dengan `logger.warn` agar kegagalan satu item tidak menggagalkan item lain atau memblokir `emitAsync` pada `OrderModule`.

---

## 6. Scheduled Jobs (`ReviewScheduler` — 3 `@Cron` Jobs)

`ReviewModule` mengaktifkan `ScheduleModule.forRoot()` dan menjalankan **3 pekerjaan terjadwal** di `src/modules/review/service/review.scheduler.ts`:

| Method | Ekspresi Cron | Jadwal | Query / Aksi Utama | Efek Samping |
|---|---|---|---|---|
| `sendReviewReminders()` | `CronExpression.EVERY_DAY_AT_MIDNIGHT` | `0 0 * * *` (00:00 setiap hari) | Mengambil semua `ReviewEligibility` dengan `status: 'PENDING'`, menghitung `daysSince` dari `createdAt`, memancarkan `review.reminder` pada `daysSince === 3` (`remindersSent === 0` → `1`), `14` (`1` → `2`), dan `25` (`2` → `3`). | Emit event `review.reminder` (saat ini **orphan**) & update `remindersSent`. |
| `cleanupExpiredVideoSessions()` | `CronExpression.EVERY_HOUR` | `0 * * * *` (Setiap jam) | Mengambil `VideoUploadSession` dengan `status IN ('INITIATED', 'UPLOADING')` dan `expiresAt < now`, memanggil `uploaderService.abortVideoUpload(uploadId, filePath)` (error diabaikan), lalu menghapus baris sesi via `deleteMany`. | Membatalkan part sementara di File Gateway & menghapus record DB sesi kedaluwarsa. |
| `markExpiredEligibilities()` | `CronExpression.EVERY_DAY_AT_1AM` | `0 1 * * *` (01:00 setiap hari) | `reviewEligibility.updateMany({ where: { status: 'PENDING', expiresAt: { lt: now } }, data: { status: 'EXPIRED' } })`. | Memperbarui batch status eligibility kadaluwarsa menjadi `EXPIRED`. |

> [!WARNING] Implementation Note
>
> 1. **Tidak Ada Distributed Lock (Multi-Instance Risk)**: Ketiga `@Cron` job berjalan lokal di setiap instance aplikasi tanpa kunci Redis (*distributed lock*). Jika monolith di-scale ke > 1 replika, `sendReviewReminders` berisiko memancarkan event ganda sebelum `remindersSent` selesai diperbarui.
> 2. **Kondisi Tepat (`daysSince === 3 | 14 | 25`) & Full-Scan Tanpa Batch**: Pada `sendReviewReminders()`, seluruh baris `status: 'PENDING'` dimuat sekaligus ke memori tanpa `take`/paginasi, dan pengecekan menggunakan persamaan tepat (`=== 3`, `=== 14`, `=== 25`) — bukan `≥`. Jika server mengalami *downtime* saat tengah malam atau `createdAt` terlewat 1 hari, pengingat `D3` tidak pernah terkirim, yang juga memblokir `D14` dan `D25` (karena `remindersSent` tetap `0`).
> 3. **Cakupan Cleanup Sesi Video Terbatas**: `cleanupExpiredVideoSessions()` hanya membersihkan sesi berstatus `INITIATED` dan `UPLOADING`. Sesi yang berakhir `FAILED`, `ABORTED`, `COMPLETED`, atau tersangkut di `COMPLETING` tidak pernah dibersihkan secara otomatis dari tabel `video_upload_sessions`.

---

## Dokumen Terkait

- [Referensi API & Kontrak — Index](./README.md)
- [Alur Mesin Rating & Sinkronisasi Produk](../20-business-flows/rating-engine-and-product-sync.md)
- [Alur Pengingat & Pembersihan Scheduler](../20-business-flows/reminders-and-cleanup-schedulers.md)
- [Panduan Integrasi Media & Event Review](../50-guides/integrating-review-media-and-events.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Katalog Notifikasi Lintas Modul (`NotificationModule`)](../../notification-module/20-business-flows/cross-module-notification-catalog.md)
- [Panduan Menambahkan Tipe Notifikasi Baru (`NotificationModule`)](../../notification-module/50-guides/adding-a-new-notification-type.md)
