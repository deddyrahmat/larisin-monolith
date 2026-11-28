---
title: Hak Ulas (Verified Purchase Eligibility) & Mekanisme Self-Healing
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/service/parent-order.service.ts
  - src/prisma/review/schema.prisma
---

# Hak Ulas (Verified Purchase Eligibility) & Mekanisme Self-Healing

Dokumen ini menjelaskan bagaimana `ReviewModule` menegakkan kebijakan **Verified Purchase Only** (100% ulasan berasal dari transaksi selesai), mulai dari penerbitan tiket `ReviewEligibility` secara reaktif melalui domain event `suborder.completed`, pemulihan otomatis (*Self-Healing Eligibility*) melalui kontrak internal `ORDER_CONTRACT` ketika event tertunda atau data berasal dari seeding, hingga ringkasan strategi **4-Tier Zero-Polling Reactive Sync** pada sisi Storefront B2C.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin integritas ulasan di ekosistem Larisin sehingga hanya pembeli yang benar-benar telah menyelesaikan pesanan (`SubOrder.status = 'COMPLETED'`) yang berhak menulis 1 ulasan per kombinasi `(userId, subOrderId, productId)` dalam jendela waktu 30 hari, sekaligus memastikan pembeli tidak pernah menemui tombol "Beri Ulasan" yang gagal hanya karena event asinkron sempat tertunda.
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Mengonfirmasi pesanan diterima, melihat daftar pesanan yang belum/sudah diulas (`GET /api/v1/reviews/eligibilities` atau alias `GET /api/v1/reviews/eligibility`), dan mengirimkan ulasan (`POST /api/v1/reviews`).
  - **`OrderModule` (`ParentOrderService` & `OrderContractImpl`)**: Memancarkan event `suborder.completed` saat SubOrder selesai, serta menyediakan verifikasi otoritatif *in-process* melalui `ORDER_CONTRACT`.
  - **`ReviewModule` (`ReviewListener` & `ReviewService`)**: Menangkap event untuk membuat baris `ReviewEligibility`, menjalankan *self-healing* saat baca/tulis, serta menghitung sisa hari (`daysRemaining`) dan status `canEdit`.
  - **Storefront B2C (Next.js)**: Menjalankan 4-Tier Zero-Polling Reactive Sync agar status hak ulas selalu sinkron tanpa *interval polling*.
- **Prakondisi**:
  - Pembeli memiliki JWT Access Token valid (`JwtAuthGuard` mengekstrak `req.user.userId = payload.sub`).
  - `SubOrder` terkait di `OrderModule` telah berstatus `COMPLETED` dan dimiliki oleh pembeli tersebut (`subOrder.userId === userId || subOrder.parentOrder?.userId === userId`).
  - `ReviewModule` mengimpor `OrderModule` sehingga dependency `@Optional() @Inject(ORDER_CONTRACT)` terisi oleh `OrderContractImpl`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront B2C)
    participant Order as ParentOrderService
    participant Bus as EventEmitter2 (In-Process)
    participant Listener as ReviewListener
    participant Ctrl as ReviewController (JwtAuthGuard)
    participant Svc as ReviewService
    participant OrderC as ORDER_CONTRACT (OrderContractImpl)
    participant DB as ReviewPrismaService (PostgreSQL)

    Note over Buyer,DB: Fase 1 — Jalur Utama Event-Driven (suborder.completed)
    Order->>Bus: emitAsync("suborder.completed", { subOrderId, userId, shopId, items[] })
    Bus->>Listener: handleSubOrderCompleted(payload)
    loop Untuk setiap item valid di payload.items
        Listener->>DB: reviewEligibility.upsert(where: userId_subOrderId_productId, expiresAt: now + 30d, status: PENDING)
    end

    Note over Buyer,DB: Fase 2 — Self-Healing Saat Baca (GET /api/v1/reviews/eligibilities)
    Buyer->>Ctrl: GET /api/v1/reviews/eligibilities?subOrderId=...&status=...
    Ctrl->>Svc: getReviewEligibilities(userId, subOrderId, status)
    Svc->>OrderC: getCompletedSubOrderItemsForUser(userId, subOrderId)
    OrderC-->>Svc: VerifiedCompletedOrderItem[] (max 50 SubOrder, 30 hari terakhir)
    Svc->>DB: reviewEligibility.findMany({ where: { userId, subOrderId? } })
    loop Untuk setiap missingItem yang (completedAt + 30d) > now
        Svc->>DB: reviewEligibility.upsert(status: PENDING, expiresAt: completedAt + 30d)
    end
    Svc->>DB: reviewEligibility.findMany(filter status + include review)
    DB-->>Svc: ReviewEligibility[] + Review?
    Svc-->>Ctrl: Mapped Eligibility[] (daysRemaining, isReviewed, canEdit)
    Ctrl-->>Buyer: 200 OK (ResponseInterceptor Envelope)

    Note over Buyer,DB: Fase 3 — Self-Healing Saat Tulis (POST /api/v1/reviews tanpa eligibility di DB)
    Buyer->>Ctrl: POST /api/v1/reviews { subOrderId, productId, rating, content }
    Ctrl->>Svc: createReview(userId, body)
    Svc->>DB: Cari eligibility by eligibilityId atau (userId, subOrderId, productId)
    alt Eligibility belum ditemukan dan subOrderId tersedia
        Svc->>OrderC: verifyCompletedSubOrderItem(userId, subOrderId, productId || "")
        OrderC-->>Svc: VerifiedCompletedOrderItem | null
        opt Terverifikasi COMPLETED & milik userId
            Svc->>DB: reviewEligibility.upsert(expiresAt: max(now + 24h, completedAt + 30d))
        end
    end
    Svc-->>Ctrl: Lanjut validasi status PENDING & buat Review
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Penerbitan Reaktif via `@OnEvent('suborder.completed')` (`ReviewListener`)

Ketika pembeli mengonfirmasi penerimaan barang (atau auto-complete pesanan selesai) pada `ParentOrderService.markSubOrderAsCompleted()`, modul order memancarkan event `suborder.completed` melalui `EventEmitter2.emitAsync()`.

1. `ReviewListener.handleSubOrderCompleted(payload)` menghitung batas waktu hak ulas: `expiresAt = now + 30 hari` (`expiresAt.setDate(expiresAt.getDate() + 30)`).
2. Jika `payload.items` tidak ada atau bukan array, listener mencatat log `warn` dan berhenti aman tanpa melempar error.
3. Untuk setiap elemen `item` dalam `payload.items`:
   - Item dilewati jika `item.productId`, `payload.userId`, atau `payload.subOrderId` kosong.
   - Listener menjalankan operasi idempoten `prisma.reviewEligibility.upsert()` menggunakan *composite unique key* `userId_subOrderId_productId` (`@@unique([userId, subOrderId, productId])`):
     - **`create`**: Menyimpan `userId`, `subOrderId`, `shopId`, `productId`, `productName` (fallback `""`), `productImageUrl` (`item.productImageUrl || item.productImage || null`), `expiresAt`, dengan default skema `status: PENDING` dan `remindersSent: 0`.
     - **`update`**: Hanya menyegarkan `productName` dan/atau `productImageUrl` jika tersedia di payload, tanpa mereset `status` atau `expiresAt` bila tiket sudah ada.
4. Kegagalan per item ditangkap oleh `try/catch` internal dengan `logger.warn(...)` sehingga kegagalan satu item tidak menggagalkan item lain atau transaksi `OrderModule`.

### 3.2 Self-Healing pada Read Path (`GET /api/v1/reviews/eligibilities` & `/eligibility`)

`ReviewController` menyediakan dua rute identik berproteksi `JwtAuthGuard`: `GET /api/v1/reviews/eligibilities` (kanonik) dan `GET /api/v1/reviews/eligibility` (alias kompatibilitas). Keduanya memanggil `ReviewService.getReviewEligibilities(userId, subOrderId, status)`.

1. **Sinkronisasi Otomatis (`syncCompletedOrderEligibilities`)**:
   - Jika `this.orderContract` tersedia (`@Optional() @Inject(ORDER_CONTRACT)`), service memanggil `orderContract.getCompletedSubOrderItemsForUser(userId, subOrderId)`.
   - `OrderContractImpl` melakukan query ke `larisin_orders`: maksimal 50 `SubOrder` terbaru (`take: 50`, `orderBy: { updatedAt: 'desc' }`) dengan `status: 'COMPLETED'`, `updatedAt >= now - 30 hari`, dan `OR: [{ userId }, { parentOrder: { userId } }]`.
   - `ReviewService` membandingkan hasil tersebut dengan baris `review_eligibilities` eksisting milik `userId` menggunakan kunci `${subOrderId}:${productId}`.
   - Untuk setiap item yang belum ada (`missingItems`), dihitung `expiresAt = completedAt + 30 hari`. Jika `expiresAt > Date.now()`, service mengeksekusi `reviewEligibility.upsert()` dengan `update: {}` (*insert-if-absent*).
   - Jika panggilan `orderContract` gagal, galat ditangkap di `try/catch` dan dicatat sebagai `logger.warn` (*graceful degradation* — daftar eligibility yang sudah ada di DB tetap dikembalikan).
2. **Filter Query & Kalkulasi Atribut UI**:
   - Jika parameter `status` dikirim (misalnya `PENDING`, `REVIEWED`, `EXPIRED`): query menyaring `where.status = status`. Khusus `status === 'PENDING'`, ditambahkan filter `expiresAt: { gt: new Date() }`.
   - Jika parameter `status` tidak dikirim: query mengembalikan gabungan `OR: [{ status: 'PENDING', expiresAt: { gt: new Date() } }, { status: 'REVIEWED' }]` (tiket `EXPIRED` otomatis disembunyikan dari daftar default).
   - Setiap baris dipetakan dengan `daysRemaining = Math.max(0, Math.ceil((expiresAt - now) / 86400000))`, `isReviewed = item.status === 'REVIEWED' || !!item.review`, serta flag `canEdit` (`Boolean(item.review && !item.review.isEdited && (item.review.editCount ?? 0) < 1 && item.review.editableUntil && item.review.editableUntil.getTime() > now)`).

### 3.3 Self-Healing pada Write Path (`POST /api/v1/reviews`)

Saat pembeli langsung mengirimkan ulasan (`ReviewService.createReview(userId, data)`), pencarian tiket berjalan bertingkat (*3-step fallback*):

1. **Lookup via `eligibilityId`**: Jika klien mengirim `eligibilityId`, cari via `reviewEligibility.findUnique({ where: { id: eligibilityId } })`.
2. **Lookup via Kunci Komposit**: Jika belum ditemukan dan klien mengirim `subOrderId` + `productId`, cari via `reviewEligibility.findFirst({ where: { userId, subOrderId, productId } })`.
3. **Zero-Trust Authoritative Self-Healing**: Jika masih belum ditemukan, `data.subOrderId` ada, dan `this.orderContract` terinjeksi:
   - Service memanggil `orderContract.verifyCompletedSubOrderItem(userId, data.subOrderId, data.productId || '')`.
   - `OrderContractImpl` memeriksa kepemilikan (`subOrder.userId === userId || subOrder.parentOrder?.userId === userId`) dan `subOrder.status === 'COMPLETED'`.
   - Jika valid, `ReviewService` melakukan `upsert` baris `ReviewEligibility` baru dengan `expiresAt = new Date(Math.max(Date.now() + 24 * 60 * 60 * 1000, verified.completedAt.getTime() + 30 * 24 * 60 * 60 * 1000))`.
4. **Validasi Final Hak Ulas**:
   - Jika `eligibility` tetap tidak ada atau `eligibility.userId !== userId` → lempar `403 FORBIDDEN`.
   - Jika `eligibility.status !== 'PENDING'` → lempar `400 BAD_REQUEST` (`"Ulasan sudah pernah dikirimkan sebelumnya."`).
   - Jika `eligibility.expiresAt < new Date()` → update `status` menjadi `EXPIRED` secara *lazy*, lalu lempar `400 BAD_REQUEST` (`"Masa pengisian ulasan telah berakhir."`).

> [!WARNING] Implementation Note
> 1. **Grace Window 24 Jam untuk Pesanan Lama pada Write Path**: Pada `ReviewService.createReview()` baris 232–237, formula `Math.max(Date.now() + 24 * 60 * 60 * 1000, verified.completedAt.getTime() + 30 * 24 * 60 * 60 * 1000)` selalu memberikan batas `expiresAt` minimal **24 jam dari sekarang**, meskipun `SubOrder` sudah berstatus `COMPLETED` lebih dari 30 hari (atau bahkan bertahun-tahun lalu) dan belum pernah memiliki baris `ReviewEligibility` di DB. Ini berbeda dengan jalur *read self-healing* (`syncCompletedOrderEligibilities`) yang secara ketat menolak pesanan lebih dari 30 hari (`updatedAt >= thirtyDaysAgo` dan `if (expiresAt <= now) continue`).
> 2. **Fallback `items[0]` Ketika `productId` Dikosongkan**: Di `OrderContractImpl.verifyCompletedSubOrderItem()` baris 61–63, jika pemanggil `POST /api/v1/reviews` mengirim `subOrderId` tanpa `productId` (sehingga parameter menjadi `''`), kontrak akan memilih `subOrder.items[0]` secara otomatis. Pada pesanan multi-item dalam satu toko, hal ini berpotensi mengikat ulasan ke produk pertama yang tidak dimaksudkan pembeli.
> 3. **Ketidakpastian Tanggal Penyelesaian (`completedAt`)**: `OrderContractImpl` memakai `subOrder.updatedAt || subOrder.createdAt` sebagai `completedAt`. Jika kolom `updatedAt` pada `SubOrder` tersentuh oleh proses administratif di kemudian hari, jendela 30 hari pada *self-healing* dapat ikut bergeser.

### 3.4 Ringkasan 4-Tier Zero-Polling Reactive Sync (Storefront B2C)

Untuk menghindari *polling* berkala (`setInterval`) yang membebani backend sekaligus menjaga UX instan di halaman Riwayat Pesanan Storefront, klien B2C menerapkan 4 lapis sinkronisasi reaktif (detail implementasi frontend tersedia di [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md)):

| Tier | Mekanisme | Pemicu | Tujuan |
|---|---|---|---|
| **Tier 1** | **WebSocket Event Push** | Event real-time `ORDER_COMPLETED` / status pesanan selesai | Memicu invalidasi cache eligibility segera setelah pesanan selesai. |
| **Tier 2** | **Optimistic Local Cache / Mutation Sync** | Konfirmasi "Pesanan Diterima" atau selesai kirim ulasan di tab aktif | Memperbarui tombol *"Beri Ulasan"* → *"Lihat/Edit Ulasan"* tanpa menunggu refresh penuh. |
| **Tier 3** | **Cross-Tab Broadcast & Focus Revalidation** | `BroadcastChannel` / `storage` event / `window.focus` | Menyinkronkan status ulasan antar-tab browser tanpa polling interval. |
| **Tier 4** | **Authoritative Backend Self-Healing** | `GET /api/v1/reviews/eligibilities` & `POST /api/v1/reviews` | Jaring pengaman pamungkas melalui `ORDER_CONTRACT` apabila event sebelumnya terlewat. |

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Event `suborder.completed` tiba lebih dari 1 kali (duplikat) | `ReviewListener` memakai `upsert` pada `@@unique([userId, subOrderId, productId])` | N/A (Event internal) | Idempoten; hanya menyegarkan `productName`/`productImageUrl` tanpa menggandakan baris atau mereset `status`. |
| Event `suborder.completed` gagal diproses / data pesanan berasal dari seed | `GET /reviews/eligibilities` dan `POST /reviews` memulihkan baris via `ORDER_CONTRACT` | `200 OK` / `201 Created` | Baris `ReviewEligibility` dibuat otomatis (*self-healed*) secara idempoten. |
| `ORDER_CONTRACT` gagal / DB Order mengalami gangguan saat `GET /reviews/eligibilities` | `syncCompletedOrderEligibilities()` menangkap error dan menulis `logger.warn` | `200 OK` | *Graceful degradation*; data eligibility yang sudah ada di `larisin_reviews` tetap dikembalikan. |
| `ORDER_CONTRACT` gagal saat `POST /reviews` pada eligibility yang belum ada | Error dari `verifyCompletedSubOrderItem()` tidak dibungkus `try/catch` di `createReview()` | `500 INTERNAL_SERVER_ERROR` | Tidak ada mutasi di `larisin_reviews`; klien dapat mencoba ulang. |
| Pembeli mencoba mengulas pesanan milik user lain atau pesanan belum `COMPLETED` | `eligibility` tidak ditemukan / `eligibility.userId !== userId` | `403 FORBIDDEN` | Akses ditolak; tidak ada baris eligibility atau review yang dibuat. |
| Pembeli mengirim ulasan kedua untuk tiket yang sudah `REVIEWED` atau `EXPIRED` | Pengecekan `eligibility.status !== 'PENDING'` gagal | `400 BAD_REQUEST` | Ditolak sebelum masuk `$transaction`. |
| Tiket masih `PENDING` di DB tetapi `expiresAt < now` (sebelum cron 01:00 jalan) | `createReview()` memperbarui `status` menjadi `EXPIRED` secara *lazy* lalu melempar error | `400 BAD_REQUEST` | Status DB menjadi konsisten (`EXPIRED`); review tidak dibuat. |
| `GET /reviews/eligibilities` dengan `status=INVALID_ENUM` | Nilai `status` diteruskan langsung ke Prisma `where.status` tanpa validasi enum | `500 INTERNAL_SERVER_ERROR` | Prisma melempar `PrismaClientValidationError` yang dibungkus `GlobalExceptionFilter`. |

---

## 5. Concurrency & Race Conditions

1. **Event `suborder.completed` Bersamaan dengan `GET /reviews/eligibilities` atau `POST /reviews`**:
   - Kedua jalur sama-sama mengeksekusi `prisma.reviewEligibility.upsert()` terhadap kunci unik `@@unique([userId, subOrderId, productId])`.
   - PostgreSQL menegakkan keunikan pada level indeks komposit. Namun pada Prisma ORM, dua `upsert` simultan untuk baris baru yang belum ada secara teoretis masih dapat memicu `P2002` (*unique constraint race*). Pada `ReviewListener`, error tersebut tertangkap oleh `try/catch` per item; pada `syncCompletedOrderEligibilities`, error tertangkap oleh `try/catch` luar; sedangkan pada `createReview()`, error `P2002` akan menghasilkan `500` sementara dan klien cukup me-retry.
2. **Double Submit `POST /reviews` untuk Tiket `PENDING` yang Sama**:
   - Pemeriksaan `eligibility.status !== 'PENDING'` dilakukan di luar transaksi, tetapi kolom `Review.eligibilityId` memiliki constraint `@unique` di `src/prisma/review/schema.prisma`. Jika dua request paralel lolos pemeriksaan awal, request kedua akan gagal pada `prisma.review.create()` akibat pelanggaran *unique constraint* sehingga transaksi kedua di-rollback otomatis (tidak mungkin tercipta 2 review untuk 1 eligibility).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Pembuatan dan pemulihan `ReviewEligibility` tidak menulis ke tabel audit terpisah; seluruh aksi dicatat melalui NestJS `Logger` (`ReviewListener` dan `ReviewService`).
- **Domain Events**:
  - **Dikonsumsi**: `suborder.completed` (dipancarkan oleh `ParentOrderService.markSubOrderAsCompleted()`).
  - **Dipancarkan**: Tidak ada event baru yang dipancarkan oleh `ReviewListener` maupun `getReviewEligibilities()`.
- **Sinyal Monitoring**:
  - Frekuensi log `[Self-Heal Eligibility] Failed syncing completed orders for user ...` menandakan gangguan konektivitas atau query lambat ke database `OrderModule`.
  - Rasio tiket yang dibuat lewat *self-healing* dibandingkan lewat `ReviewListener` dapat dipakai sebagai indikator kesehatan event bus `suborder.completed`.
  - Log `No items found in suborder.completed payload for subOrder: ...` menandakan anomali payload dari `OrderModule`.

---

## 7. Referensi Silang

- Alur berikutnya: [Pembuatan & Penyuntingan Ulasan](./create-and-edit-review.md)
- Cron kadaluwarsa tiket & pengingat: [Pengingat Ulasan & Cron Pembersihan](./reminders-and-cleanup-schedulers.md)
- Referensi Endpoint Eligibility: [Reviews & Eligibility API](../30-api-reference/reviews-and-eligibility.md)
- Kontrak Internal & Domain Events: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Skema `ReviewEligibility`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Integrasi Storefront 4-Tier Sync: [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md)
- Keputusan Arsitektur: [ADR-0001 Verified Purchase Eligibility & Self-Healing](../90-decisions/ADR-0001-verified-purchase-eligibility-and-self-healing.md)
- Sejarah Evolusi 4-Tier Sync: [2026 Four-Tier Zero-Polling Eligibility Sync](../99-history/2026-four-tier-zero-polling-eligibility-sync.md)
