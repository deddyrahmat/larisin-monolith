---
title: "Integrasi B2C: Order-Review Zero-Polling Sync & Review Wizard"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Integrasi B2C: Order-Review Zero-Polling Sync & Review Wizard

Panduan ini menjelaskan cara mengintegrasikan halaman **Pesanan Saya** (`/account/orders`) pada Storefront B2C (`b2c-workspace/apps/storefront`) dengan `review-module` menggunakan arsitektur **4-Tier Zero-Polling Reactive Sync** serta wizard 4 langkah pada `WriteReviewModal` dan `EditReviewModal`.

---

## 1. Non-Blocking Eligibility Loading di Halaman Pesanan Saya

Halaman `/account/orders` menampilkan riwayat transaksi secara *infinite scroll* (`['b2c-orders']`) dan memuat kelayakan ulasan (`ReviewEligibility`) secara **asinkron non-blocking** agar daftar pesanan tetap ter-render cepat (< 100ms) tanpa menunggu proses *self-healing* eligibility.

### 1.1 Endpoint & Kontrak Respons

Gunakan endpoint:

- `GET /api/v1/reviews/eligibility` (alias identik: `GET /api/v1/reviews/eligibilities`)
- Auth: `JwtAuthGuard` (Cookie HttpOnly atau `Authorization: Bearer <accessToken>`)
- Query opsional: `?subOrderId=<id>&status=PENDING|REVIEWED|EXPIRED`

Sebelum membaca tabel `review_eligibilities`, backend otomatis menjalankan `ReviewService.syncCompletedOrderEligibilities()` via `ORDER_CONTRACT` (`getCompletedSubOrderItemsForUser`) untuk memulihkan setiap `SubOrder` berstatus `COMPLETED` (< 30 hari) yang belum memiliki record eligibility.

Contoh respons kanonik melalui `ResponseInterceptor`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clx_elig_001",
      "productId": "prd_v1_001",
      "productName": "Gadgeton UltraPhone 15 Pro",
      "productImageUrl": "http://127.0.0.1:9000/larisin/products/prd_v1_001.webp",
      "subOrderId": "sub_ord_101",
      "shopId": "shp_vendor_001",
      "userId": "usr_buyer_001",
      "status": "PENDING",
      "isReviewed": false,
      "reviewId": null,
      "review": null,
      "canEdit": false,
      "editableUntil": null,
      "expiresAt": "2026-12-24T10:00:00.000Z",
      "createdAt": "2026-11-24T10:00:00.000Z",
      "daysRemaining": 30
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:05:00.000Z",
    "path": "/api/v1/reviews/eligibility",
    "requestId": "req-abc-123",
    "durationMs": 18
  }
}
```

### 1.2 Konfigurasi TanStack Query

Simpan state eligibility pada query key terpusat `['reviews', 'eligibility', userId]` agar seluruh mutasi pesanan dan ulasan dapat melakukan *cache patching* presisi:

```typescript
const eligibilityQuery = useQuery({
  queryKey: ['reviews', 'eligibility', userId],
  queryFn: () => reviewService.getEligibilities(),
  enabled: Boolean(userId),
  staleTime: 15_000, // Short-stale 15 detik (Tier 2 Smart Revalidation)
  refetchOnWindowFocus: true,
});
```

---

## 2. Per-Item CTA State Machine

Untuk setiap item produk di dalam `SubOrder` berstatus `COMPLETED`, petakan eligibility berdasarkan pasangan kunci `${subOrder.id}:${item.productId}`. Gunakan state machine berikut untuk menentukan CTA yang dirender:

```mermaid
stateDiagram-v2
    [*] --> Hidden: "SubOrder status != COMPLETED"
    Hidden --> BeriUlasan: "SubOrder COMPLETED & status == PENDING & daysRemaining > 0"
    BeriUlasan --> SudahDiulasEditable: "POST /api/v1/reviews sukses (canEdit == true)"
    BeriUlasan --> Kadaluarsa: "expiresAt <= now (30 hari terlewati)"
    SudahDiulasEditable --> SudahDiulasFinal: "PATCH /api/v1/reviews/:id sukses (editCount >= 1) atau editableUntil <= now"
```

Tabel aturan render CTA per item:

| Kondisi Data Eligibility | Badge / CTA yang Ditampilkan | Aksi Klik |
| --- | --- | --- |
| `SubOrder.status !== 'COMPLETED'` | Tidak ada tombol ulasan | — |
| `status === 'PENDING'` dan `daysRemaining > 0` | Tombol primer **"Beri Ulasan"** + info sisa hari (`Sisa {daysRemaining} hari`) | Membuka `WriteReviewModal` |
| `isReviewed === true` dan `canEdit === true` | Badge **"Sudah Diulas"** + tombol sekunder **"Ubah"** | Membuka `EditReviewModal` (`GET /api/v1/reviews/:reviewId`) |
| `isReviewed === true` dan `canEdit === false` | Badge **"Sudah Diulas"** saja (tombol "Ubah" disembunyikan + tooltip `"Batas maksimal perubahan telah tercapai"` atau jendela 30 hari habis) | Tidak ada aksi edit |
| `status === 'EXPIRED'` atau `daysRemaining === 0` (belum diulas) | Label non-interaktif **"Masa Ulasan Berakhir"** | Non-aktif |

> [!TIP]
> Selalu baca flag `canEdit` dan `editableUntil` langsung dari respons backend (`GET /api/v1/reviews/eligibility` dan `GET /api/v1/reviews/:id`) sebagai *source of truth*, bukan menghitung jendela waktu secara hardcode di komponen UI.

---

## 3. Arsitektur 4-Tier Zero-Polling Reactive Sync

Standar Storefront B2C Larisin 2026 **melarang keras** penggunaan *interval polling* (`setInterval` / `refetchInterval`) maupun **tombol manual "Refresh"** pada header desktop `/account/orders`. Tombol Refresh manual adalah *anti-pattern* yang menambah friksi UX dan menandakan sinkronisasi data yang rapuh.

Sebagai gantinya, sinkronisasi status pesanan dan hak ulasan dijamin oleh **4-Tier Zero-Polling Reactive Sync** yang ditopang oleh *Synchronous Event Barrier* di backend.

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as "Pembeli (Tab A)"
    participant OrdersUI as "OrdersPage (TanStack Query)"
    participant BC as "BroadcastChannel (larisin-order-review-sync)"
    participant TabB as "Tab B (OrdersPage)"
    participant API as "Monolith API (Order & Review)"
    participant WS as "PaymentGateway (Socket.IO)"

    Buyer->>OrdersUI: "Klik Konfirmasi Terima Barang"
    OrdersUI->>OrdersUI: "Tier 1: Optimistic Patch ['b2c-orders'] & ['reviews','eligibility',userId] (0ms)"
    OrdersUI->>API: "POST /api/v1/orders/sub-order/:id/complete"
    API->>API: "await eventEmitter.emitAsync('suborder.completed') -> upsert ReviewEligibility"
    API-->>OrdersUI: "200 OK (Eligibility 100% tersimpan di DB)"
    OrdersUI->>BC: "postMessage({ type: 'ORDER_OR_REVIEW_UPDATED', subOrderId })"
    BC-->>TabB: "Tier 3: Revalidasi cache lintas tab"
    OrdersUI->>OrdersUI: "Targeted invalidateQueries (background revalidation)"
    WS-->>OrdersUI: "Tier 4: Push event payment_status / order_updated ke room user:${userId}"
```

### 3.1 Backend Synchronous Event Barrier (`emitAsync`)

Saat pembeli mengonfirmasi penerimaan barang, `ParentOrderService.markSubOrderAsCompleted` memanggil:

```typescript
await this.eventEmitter.emitAsync('suborder.completed', payload);
```

Karena menggunakan `emitAsync`, `ReviewListener.handleSubOrderCompleted` menyelesaikan seluruh `prisma.reviewEligibility.upsert(...)` untuk setiap item sebelum HTTP `200 OK` kembali ke browser. Hasilnya, *background revalidation* pada frontend tidak pernah mengalami *race condition* atau data eligibility kosong.

### 3.2 Ringkasan 4 Tier Sinkronisasi di Frontend

| Tier | Mekanisme | Implementasi & Tujuan |
| --- | --- | --- |
| **Tier 1** | **Optimistic Cache Patching (0ms)** | Memperbarui cache `['b2c-orders']` dan `['reviews', 'eligibility', userId]` via `queryClient.setQueryData` seketika saat user klik **Terima Barang**, **Kirim Ulasan**, atau **Simpan Perubahan Ulasan**. |
| **Tier 2** | **Smart Window Focus & Visibility** | Menggunakan `staleTime: 15_000`, `refetchOnWindowFocus: true`, serta listener `document.addEventListener('visibilitychange', ...)` agar data segar seketika saat pembeli kembali dari tab pembayaran atau aplikasi bank. |
| **Tier 3** | **Cross-Tab `BroadcastChannel`** | Channel native `new BroadcastChannel('larisin-order-review-sync')` menyiarkan mutasi antar-tab browser milik user yang sama tanpa *polling* ke server. |
| **Tier 4** | **WebSocket Event Push** | `PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts`) memancarkan event `payment_status` dan `order_updated` ke room `user:${userId}`. Frontend mendengarkan event tersebut untuk memicu `invalidateQueries` secara `O(1)` berbasis push. |

### 3.3 Pola Optimistic Cache Patching per Aksi

1. **Saat Terima Barang Sukses (`handleCompleteOrder`)**:
   - Patch `['b2c-orders']` agar `subOrder.status = 'COMPLETED'`.
   - Suntikkan entri `ReviewEligibility` sementara (`status: 'PENDING'`, `isReviewed: false`, `daysRemaining: 30`) ke `['reviews', 'eligibility', userId]` sehingga tombol **"Beri Ulasan"** langsung muncul di 0ms.
   - Siarkan pesan ke `BroadcastChannel('larisin-order-review-sync')` dan jalankan `invalidateQueries` pada `['b2c-orders']` serta `['reviews', 'eligibility', userId]`.
2. **Saat `WriteReviewModal.onSuccess(result)`**:
   - Patch entri terkait di `['reviews', 'eligibility', userId]`: set `status: 'REVIEWED'`, `isReviewed: true`, `reviewId: result.id`, `canEdit: true`, `review: { id: result.id, rating: result.rating, isEdited: false, editCount: 0, editableUntil: result.editableUntil, canEdit: true }`.
   - Tombol **"Beri Ulasan"** seketika berubah menjadi badge **"Sudah Diulas"** + tombol **"Ubah"**.
   - Invalidate `['reviews', 'eligibility', userId]`, `['reviews', productId]`, dan `['products']`, lalu broadcast ke channel sinkronisasi.
3. **Saat `EditReviewModal.onSuccess(updated)`**:
   - Patch entri terkait di `['reviews', 'eligibility', userId]`: set `canEdit: false`, `review.isEdited: true`, `review.editCount: 1`, `review.rating: updated.rating`.
   - Tombol **"Ubah"** langsung hilang tanpa refresh halaman karena kuota 1× edit telah terpakai.
   - Invalidate `['reviews', 'eligibility', userId]`, `['reviews', productId]`, dan broadcast ke channel sinkronisasi.

---

## 4. Panduan Implementasi `WriteReviewModal` (Wizard 4 Langkah)

`WriteReviewModal` menggunakan pendekatan **Review-First + Parallel Media Upload** dengan 4 langkah terstruktur:

| Langkah | Konten UI | Aturan Validasi Frontend |
| --- | --- | --- |
| **Step 1: Penilaian Bintang** | Pilihan bintang 1–5 disertai ikon SVG mood (`Frown`, `Meh`, `Smile`, `Laugh`) & label deskriptif | Wajib pilih 1–5 bintang (hindari preselect otomatis bintang 5 di form baru) |
| **Step 2: Judul & Deskripsi** | Input judul opsional (maks 150 karakter), textarea ulasan dengan *live counter* `/1000`, serta chip inspirasi cepat (tanpa emoji) | Deskripsi minimal 10 karakter, maksimal 1000 karakter |
| **Step 3: Unggah Foto & Video (Opsional)** | Preview instan via `URL.createObjectURL()` sebelum submit; drag-and-drop foto & video + ekstraksi thumbnail video 480p di browser | Foto: maks 5 file (JPG/JPEG/PNG/WEBP, maks 10 MB/file). Video: maks 1 file (MP4/WEBM/MOV, maks 50 MB) |
| **Step 4: Pratinjau & Konfirmasi** | Ringkasan kartu ulasan lengkap dengan badge **"Pembelian Terverifikasi"** + toggle **"Kirim sebagai Anonim"** | Konfirmasi akhir sebelum eksekusi `POST /api/v1/reviews` |

### 4.1 Alur Submit & Non-Destructive Post-Submit Recovery

Backend menerapkan model **Review-First**: `POST /api/v1/reviews` menciptakan baris `Review` lebih dulu untuk mendapatkan `reviewId`, baru kemudian foto dan video diunggah secara paralel (`Promise.all`) menggunakan `reviewId` tersebut.

```mermaid
flowchart TD
    A["Klik Kirim Ulasan"] --> B{"submittedReviewId sudah ada?"}
    B -- "Belum" --> C["POST /api/v1/reviews (rating, title, content, isAnonymous)"]
    C --> D["Simpan submittedReviewId di state modal"]
    B -- "Ya (Mode Retry)" --> D
    D --> E{"Ada foto atau video lokal?"}
    E -- "Tidak" --> I["Tutup Modal + Patch Cache 0ms"]
    E -- "Ya" --> F["Promise.all: uploadAllPhotos & uploadVideoMultipart"]
    F --> G{"Semua media sukses?"}
    G -- "Ya" --> I
    G -- "Gagal Sebagian / Total" --> H["Modal TETAP TERBUKA (Non-Destructive Recovery)"]
    H --> H1["Tombol 1: Coba Unggah Ulang Media (lewati POST /reviews)"]
    H --> H2["Tombol 2: Selesaikan Tanpa Media (tutup aman, teks tetap tersimpan)"]
```

**Aturan wajib Non-Destructive Post-Submit Recovery:**

1. Jika `POST /api/v1/reviews` sukses tetapi unggahan foto atau video gagal (misal koneksi mobile putus), **JANGAN tutup modal** dan **JANGAN reset teks ulasan**.
2. Simpan `review.id` ke state lokal `submittedReviewId` dan tandai media mana saja yang sudah sukses agar tidak diunggah ulang.
3. Sediakan dua tombol eksplisit kepada pembeli:
   - **"Coba Unggah Ulang Media"**: hanya mengulang upload file yang gagal menggunakan `submittedReviewId` tanpa memanggil `POST /api/v1/reviews` ulang (menghindari error 400 `"Ulasan sudah pernah dikirimkan sebelumnya"`).
   - **"Selesaikan Tanpa Media"**: menutup modal dengan aman; teks dan rating tetap tersimpan dan cache eligibility tetap di-patch menjadi `REVIEWED`.

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/reviews` saat ini menerima `@Body() body: any` tanpa DTO `class-validator`, dan memakai `rating: Number(rating) || 5` (`src/modules/review/controller/review.controller.ts` dan `src/modules/review/service/review.service.ts`). Frontend **wajib** memvalidasi secara ketat bahwa `rating` adalah integer `1..5` dan `content` sepanjang `10..1000` karakter sebelum mengirim request agar tidak pernah mengirim rating invalid yang otomatis berubah menjadi bintang 5 atau merusak agregat.

---

## 5. Panduan Implementasi `EditReviewModal` & Kebijakan Media Terbuka (2026)

Pada standar Larisin 2026, pesan lama *"Media tidak dapat diubah untuk menjaga keaslian ulasan"* **wajib dihapus**. Pembeli berhak memperbarui rating, teks, judul, status anonim, serta menambah/menghapus foto dan video dalam jendela **30 hari** dengan kuota **maksimal 1 kali edit** (`editCount < 1`).

### 5.1 Atomic Edit Quota Protection (Urutan Eksekusi Wajib)

Karena `PATCH /api/v1/reviews/:id` langsung menambah `editCount` sebesar `+1` (`editCount: { increment: 1 }`), frontend **wajib** menyelesaikan seluruh operasi media baru **sebelum** memanggil `PATCH /api/v1/reviews/:id`:

1. **Fetch data awal**: Panggil `GET /api/v1/reviews/:reviewId` dan pastikan `canEdit === true`.
2. **Hapus media lama (lokal dulu atau via `DELETE` / `mediaToRemove`)**:
   - Jika user menekan tombol `X` pada media eksisting, masukkan URL media ke array state `mediaToRemove` (atau panggil `DELETE /api/v1/reviews/:reviewId/media/:mediaId` setelah upload baru aman).
3. **Upload media baru TERLEBIH DAHULU**:
   - Foto baru: `POST /api/v1/reviews/:reviewId/media/photo` (parallel dengan 2× retry *exponential backoff*).
   - Video baru: alur multipart 3 fase (`initiate` → chunk upload → `complete`).
   - Jika salah satu upload media gagal, **batalkan** pemanggilan `PATCH /api/v1/reviews/:id` dan tampilkan error retry! Dengan demikian, kuota **1× edit** pembeli tetap utuh dan tidak hangus sia-sia.
4. **Commit teks & rating via `PATCH /api/v1/reviews/:id`**:
   - Kirim `rating`, `title`, `body` (min 10, maks 1000 karakter sesuai `UpdateReviewDto`), `isAnonymous`, dan `mediaToRemove` (URL media lama yang dihapus).
   - **Penting tentang `mediaToAdd`**: Karena `POST /api/v1/reviews/:reviewId/media/photo` dan `POST /api/v1/reviews/:reviewId/media/video/complete` **sudah otomatis membuat baris `ReviewMedia` di database**, JANGAN kirim ulang URL hasil endpoint media tersebut di field `mediaToAdd` pada `PATCH /api/v1/reviews/:id` — mengirimkannya lagi akan menciptakan baris `ReviewMedia` ganda dengan `fileId: 'N/A'`!

> [!WARNING] Implementation Note
> `UpdateReviewDto` (`src/modules/review/dto/update-review.dto.ts`) menerapkan `@MinLength(10)` dan `@MaxLength(1000)` pada field `body`, sementara `content` hanya memiliki `@IsString()`. Selalu kirim field `body` (dan opsional `content` dengan nilai identik) agar validasi konsisten. Selain itu, backend belum membatasi jumlah total 5 foto / 1 video pada `ReviewMediaController` maupun `updateReview()`, sehingga batas kuota media (`existing - removed + added <= 5 foto & <= 1 video`) wajib dijaga ketat oleh UI `EditReviewModal`.

---

## 6. Strategi Upload Video Multipart (Direct PUT vs Monolith `/part` Proxy)

Untuk mengunggah video ulasan (maks 50 MB, chunk 5 MB), frontend menggunakan alur 3 fase pada `ReviewMediaController`:

1. **Fase 1 — Initiate (`POST /api/v1/reviews/:reviewId/media/video/initiate`)**:
   - Payload JSON: `{ fileName, mimeType, fileSize }`.
   - Respons `data`: `{ sessionId, uploadId, filePath, parts: [{ partNumber, uploadUrl }], totalParts, expiresAt }`.
   - Backend menyediakan **deterministic part fallback**: bila File Gateway tidak mengembalikan array `parts`, backend otomatis menghasilkan `parts` bernomor `1..totalParts` dengan `uploadUrl: ""`.
2. **Fase 2 — Upload Chunks per 5 MB (Dual-Path)**:
   - **Jalur A (Direct Presigned PUT ke MinIO)**: Hanya dipakai jika `part.uploadUrl` non-kosong **dan** header `ETag` terbaca dari respons CORS MinIO (`response.headers.get('ETag')`).
   - **Jalur B (Monolith Proxy `POST /api/v1/reviews/:reviewId/media/video/part`) — Fallback Wajib**: Digunakan otomatis bila `part.uploadUrl === ""` atau bila Direct PUT gagal/terblokir CORS sehingga `ETag` bernilai `null`. Kirim `multipart/form-data` berisi field `sessionId`, `partNumber`, dan `file` (chunk biner 5 MB). Backend meneruskan chunk ke File Gateway (`timeout: 120s`) dan mengembalikan `{ partNumber, etag }` secara terjamin.
3. **Fase 3 — Complete (`POST /api/v1/reviews/:reviewId/media/video/complete`)**:
   - Payload JSON: `{ sessionId, parts: [{ partNumber, etag }], thumbnailUrl, duration }`.
   - Endpoint ini **idempoten**: jika terjadi *network retry* saat sesi sudah `COMPLETED`, backend langsung mengembalikan metadata `ReviewMedia` yang sudah tersimpan tanpa error duplikasi.
4. **Abort (`POST /api/v1/reviews/:reviewId/media/video/abort`)**:
   - Panggil dengan `{ sessionId }` apabila user menekan batal di tengah proses upload agar part parsial di Object Storage segera dibersihkan.

---

## 7. Referensi Lanjutan

- Spesifikasi API lengkap: [API Ulasan & Eligibility](../30-api-reference/reviews-and-eligibility.md) dan [API Upload Media Ulasan](../30-api-reference/review-media-upload.md)
- Alur bisnis backend: [Eligibility & Self-Healing](../20-business-flows/eligibility-and-self-healing.md), [Create & Edit Review](../20-business-flows/create-and-edit-review.md), dan [Media Upload Pipeline](../20-business-flows/media-upload-pipeline.md)
- Integrasi halaman produk B2C: [B2C Product Reviews & Media UX](./b2c-product-reviews-and-media-ux.md)
- Catatan histori: [4-Tier Zero-Polling Sync](../99-history/2026-four-tier-zero-polling-eligibility-sync.md) dan [Evolusi Multipart Video & Proxy](../99-history/2026-review-media-multipart-and-proxy-evolution.md)
