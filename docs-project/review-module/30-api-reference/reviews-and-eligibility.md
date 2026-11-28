---
title: API Ulasan, Eligibility & Helpful Vote (ReviewController)
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/dto/update-review.dto.ts
  - src/modules/review/service/review.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/modules/auth/jwt-auth.guard.ts
---

# API Ulasan, Eligibility & Helpful Vote (`ReviewController`)

Dokumen ini mendokumentasikan secara menyeluruh seluruh **8 endpoint** yang dikelola oleh `ReviewController` (`@Controller('reviews')`) di `src/modules/review/controller/review.controller.ts`, mencakup pengambilan hak ulas (*verified purchase eligibility*), pembuatan ulasan baru, penyuntingan 1x dalam 30 hari, *helpful vote toggle*, detail ulasan, serta daftar ulasan produk publik beserta agregat rating.

---

## Ringkasan Rute `ReviewController`

| Method | Endpoint | Guard | Rate Tier | Deskripsi Singkat |
|---|---|---|---|---|
| `GET` | `/api/v1/reviews/eligibilities` | `JwtAuthGuard` | `public_read` | Daftar hak ulas pembeli (dengan *self-healing* `ORDER_CONTRACT`) |
| `GET` | `/api/v1/reviews/eligibility` | `JwtAuthGuard` | `public_read` | Alias identik dari `/eligibilities` (*backward compatibility*) |
| `POST` | `/api/v1/reviews` | `JwtAuthGuard` | `mutation` | Membuat ulasan baru (*review-first*) + hitung ulang rating |
| `PATCH` | `/api/v1/reviews/:id` | `JwtAuthGuard` | `mutation` | Menyunting ulasan (maksimal 1x dalam 30 hari) |
| `POST` | `/api/v1/reviews/:id/vote` | `JwtAuthGuard` | `mutation` | Toggle suara *helpful* pada ulasan |
| `GET` | `/api/v1/reviews/:id` | `JwtAuthGuard` | `public_read` | Mengambil detail 1 ulasan (biasanya untuk halaman Edit) |
| `GET` | `/api/v1/reviews` | Publik | `public_read` | Daftar ulasan produk berpaginasi + `meta.aggregate` (via query `productId`) |
| `GET` | `/api/v1/reviews/product/:productId` | Publik | `public_read` | Daftar ulasan produk berpaginasi + `meta.aggregate` (via path param) |

---

## 1. `GET /api/v1/reviews/eligibilities`

Mengambil daftar hak ulas (*review eligibilities*) milik pengguna yang sedang login. Sebelum membaca tabel `review_eligibilities`, `ReviewService.getReviewEligibilities()` memanggil `syncCompletedOrderEligibilities()` untuk melakukan *self-healing* sinkronisasi SubOrder `COMPLETED` dalam 30 hari terakhir melalui `ORDER_CONTRACT.getCompletedSubOrderItemsForUser()`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, `userId` diambil dari `req.user.userId`)
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Query Parameters

| Parameter | Tipe | Wajib | Default | Deskripsi |
|---|---|---|---|---|
| `subOrderId` | `string` | Tidak | — | Filter hak ulas untuk satu SubOrder spesifik |
| `status` | `string` (`PENDING` \| `REVIEWED` \| `EXPIRED`) | Tidak | Lihat catatan | Jika dikosongkan, mengembalikan kombinasi `PENDING` (yang belum kedaluwarsa, `expiresAt > now`) **dan** `REVIEWED`. Jika diisi `PENDING`, otomatis menambahkan filter `expiresAt > now`. |

### Contoh cURL

```bash
curl -X GET "http://localhost:8010/api/v1/reviews/eligibilities?status=PENDING" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "elig_clx001",
      "productId": "prod_001",
      "productName": "Mechanical Keyboard Pro 75%",
      "productImageUrl": "https://cdn.larisin.local/products/kb-75.webp",
      "subOrderId": "sub_ord_001",
      "shopId": "shop_001",
      "userId": "usr_buyer_001",
      "status": "PENDING",
      "isReviewed": false,
      "reviewId": null,
      "review": null,
      "canEdit": false,
      "editableUntil": null,
      "expiresAt": "2026-12-20T08:00:00.000Z",
      "createdAt": "2026-11-20T08:00:00.000Z",
      "daysRemaining": 26
    },
    {
      "id": "elig_clx002",
      "productId": "prod_002",
      "productName": "USB-C Hub 8-in-1",
      "productImageUrl": "https://cdn.larisin.local/products/hub.webp",
      "subOrderId": "sub_ord_002",
      "shopId": "shop_001",
      "userId": "usr_buyer_001",
      "status": "REVIEWED",
      "isReviewed": true,
      "reviewId": "rev_clx099",
      "review": {
        "id": "rev_clx099",
        "rating": 5,
        "title": "Kualitas bagus",
        "isEdited": false,
        "editCount": 0,
        "editableUntil": "2026-12-22T09:15:00.000Z",
        "canEdit": true,
        "createdAt": "2026-11-22T09:15:00.000Z"
      },
      "canEdit": true,
      "editableUntil": "2026-12-22T09:15:00.000Z",
      "expiresAt": "2026-12-20T08:00:00.000Z",
      "createdAt": "2026-11-20T08:00:00.000Z",
      "daysRemaining": 26
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/reviews/eligibilities?status=PENDING",
    "requestId": "req-elig-001",
    "durationMs": 31
  }
}
```

> [!WARNING] Implementation Note
> Parameter query `status` tidak divalidasi sebelum diteruskan ke Prisma `where.status = status`. Jika klien mengirim nilai di luar enum `EligibilityStatus` (`PENDING`, `REVIEWED`, `EXPIRED`), Prisma melempar `PrismaClientValidationError` yang mengembalikan HTTP **500 `INTERNAL_SERVER_ERROR`**.

---

## 2. `GET /api/v1/reviews/eligibility` (Alias)

Endpoint alias (*singular*) yang memanggil `this.reviewService.getReviewEligibilities(userId, subOrderId, status)` secara identik dengan `GET /api/v1/reviews/eligibilities`. Dipertahankan untuk kompatibilitas klien frontend yang memanggil path singular.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **Parameter, Request & Response**: Identik dengan [Section 1](#1-get-apiv1reviewseligibilities).

---

## 3. `POST /api/v1/reviews`

Membuat ulasan produk baru untuk pembeli yang telah menyelesaikan transaksi (*Verified Purchase*). Jika `eligibilityId` belum ada tetapi `subOrderId` (dan opsional `productId`) dikirim, backend menjalankan *Zero-Trust Authoritative Self-Healing* melalui `ORDER_CONTRACT.verifyCompletedSubOrderItem()`. Di dalam satu transaksi Prisma, backend membuat record `Review` (`status: 'PUBLISHED'`, `editableUntil: now + 30 hari`), mengubah `ReviewEligibility.status` menjadi `'REVIEWED'`, dan menghitung ulang `ProductRatingAggregate` serta memancarkan event `review.rating.updated` (aktif ke `ProductCatalogModule`) dan `review.created` `[Orphan — Belum Ada Listener]`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `201 Created`

### Request Body (`application/json`)

| Field | Tipe | Wajib | Default / Aturan Aktual | Deskripsi |
|---|---|---|---|---|
| `eligibilityId` | `string` | Kondisional | — | ID `ReviewEligibility`. Wajib jika `subOrderId` tidak dikirim. |
| `subOrderId` | `string` | Kondisional | — | Alternatif identifikasi hak ulas (memicu lookup DB lalu *self-healing* `ORDER_CONTRACT`). |
| `productId` | `string` | Kondisional | — | Dipasangkan dengan `subOrderId` untuk mencari item yang tepat. |
| `rating` | `number` | Tidak (lihat note) | `Number(rating) \|\| 5` | Skor bintang `1`–`5`. |
| `title` | `string` | Tidak | `null` | Judul singkat ulasan (kolom DB `VarChar(150)`). |
| `content` | `string` | Tidak | `""` | Isi ulasan. Diprioritaskan di atas `body` (`data.content \|\| data.body \|\| ''`). |
| `body` | `string` | Tidak | `""` | Alias untuk `content`. |
| `isAnonymous` | `boolean` | Tidak | `false` | Sembunyikan identitas pada daftar ulasan publik. |
| `media` | `Array<{ type?: 'IMAGE' \| 'VIDEO', url: string, thumbnail?: string }>` | Tidak | `[]` | Lampiran media awal (opsional; alur utama biasanya *review-first* lalu unggah ke `ReviewMediaController`). |
| `mediaUrls` | `Array<{ type?: 'IMAGE' \| 'VIDEO', url: string, thumbnail?: string }>` | Tidak | `[]` | Alias untuk `media`. |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "eligibilityId": "elig_clx001",
    "rating": 5,
    "title": "Switch sangat responsif",
    "content": "Pengiriman cepat, packing aman, build quality solid untuk kerja harian.",
    "isAnonymous": false
  }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "rev_clx100",
    "eligibilityId": "elig_clx001",
    "userId": "usr_buyer_001",
    "productId": "prod_001",
    "shopId": "shop_001",
    "rating": 5,
    "title": "Switch sangat responsif",
    "content": "Pengiriman cepat, packing aman, build quality solid untuk kerja harian.",
    "isAnonymous": false,
    "helpfulVotes": 0,
    "helpfulCount": 0,
    "notHelpfulCount": 0,
    "isEdited": false,
    "editCount": 0,
    "editableUntil": "2026-12-24T10:30:00.000Z",
    "lastEditedAt": null,
    "status": "PUBLISHED",
    "createdAt": "2026-11-24T10:30:00.000Z",
    "updatedAt": "2026-11-24T10:30:00.000Z",
    "media": []
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:30:00.120Z",
    "path": "/api/v1/reviews",
    "requestId": "req-create-001",
    "durationMs": 48
  }
}
```

### Error Cases Utama

- `403 FORBIDDEN`: Eligibility tidak ditemukan, bukan milik `userId`, atau SubOrder belum `COMPLETED`.
- `400 BAD_REQUEST`: `eligibility.status !== 'PENDING'` (ulasan sudah pernah dikirim) atau `eligibility.expiresAt < now` (otomatis mengubah status eligibility menjadi `EXPIRED`).

> [!WARNING] Implementation Note
>
> 1. **Tidak Ada DTO (`@Body() body: any`)**: `ReviewController.createReview()` menerima `body: any` sehingga melewati `ValidationPipe`. Tidak ada validasi panjang minimum/maksimum untuk `content`/`body` (string kosong `""` diizinkan) maupun batas panjang `title` (string > 150 karakter akan gagal di level PostgreSQL `VarChar(150)` dengan HTTP 500).
> 2. **Bahaya `Number(rating) || 5` & Crash `rating6Count`**:
>    - Jika `rating` tidak dikirim, `0`, `null`, `NaN`, atau string non-numerik, kode `Number(rating) || 5` **diam-diam mengubah rating menjadi `5`**!
>    - Jika `rating` diisi angka di luar 1–5 seperti `6` atau `-1`, nilai tersebut lolos ke `prisma.review.create`, lalu `recalculateProductAggregate()` menyuntikkan properti dinamis `rating6Count` ke `productRatingAggregate.upsert()`, yang mengakibatkan **HTTP 500 `PrismaClientValidationError` (`Unknown argument 'rating6Count'`)** dan seluruh transaksi di-rollback.
> 3. **Kehilangan `fileId` pada `media` Awal**: Pada baris 201–205 `review.service.ts`, pemetaan `mediaList` hanya menyalin `type`, `url`, dan `thumbnail` (tidak menyalin `fileId`), sehingga `m.fileId || null` pada baris 306 selalu menyimpan `null`.

---

## 4. `PATCH /api/v1/reviews/:id`

Menyunting ulasan yang sudah ada. Hanya diizinkan untuk pemilik ulasan (`review.userId === userId`), maksimal **1 kali edit** (`editCount < 1`), dan selama masih berada dalam jendela **30 hari** (`editableUntil >= now`). Jika `rating` berubah, backend otomatis menghitung ulang `ProductRatingAggregate` dan memancarkan `review.rating.updated`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Path & Request Body (`UpdateReviewDto`)

| Field | Tipe | Validasi `class-validator` (`UpdateReviewDto`) | Deskripsi |
|---|---|---|---|
| `id` (path) | `string` | — | ID ulasan yang akan diubah |
| `rating` | `integer` | `@IsOptional() @IsInt() @Min(1) @Max(5)` | Rating baru `1`–`5` (juga di-clamp `Math.min(5, Math.max(1, ...))` di service) |
| `title` | `string` | `@IsOptional() @IsString() @MaxLength(150)` | Judul baru (string kosong mengubah `title` menjadi `null`) |
| `body` | `string` | `@IsOptional() @IsString() @MinLength(10) @MaxLength(1000)` | Teks ulasan baru (tervalidasi 10–1000 karakter) |
| `content` | `string` | `@IsOptional() @IsString()` | Alias teks ulasan baru (**tanpa** `@MinLength`/`@MaxLength` — lihat note!) |
| `isAnonymous` | `boolean` | `@IsOptional() @IsBoolean()` | Ubah status anonim |
| `mediaToRemove` | `string[]` | `@IsOptional() @IsArray() @IsString({ each: true })` | Daftar **URL** media yang akan dihapus dari tabel `review_media` |
| `mediaToAdd` | `string[]` | `@IsOptional() @IsArray() @IsString({ each: true })` | Daftar **URL** media baru yang akan ditambahkan ke tabel `review_media` |

### Contoh cURL

```bash
curl -X PATCH "http://localhost:8010/api/v1/reviews/rev_clx100" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "rating": 4,
    "title": "Bagus, tapi kabel agak kaku",
    "body": "Setelah pemakaian seminggu, keyboard tetap nyaman dipakai, hanya kabel bawaan agak kaku.",
    "isAnonymous": false,
    "mediaToRemove": ["https://cdn.larisin.local/reviews/rev_clx100/photos/old.webp"],
    "mediaToAdd": ["https://cdn.larisin.local/reviews/rev_clx100/photos/new.webp"]
  }'
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "rev_clx100",
    "productId": "prod_001",
    "productName": "Mechanical Keyboard Pro 75%",
    "productImageUrl": "https://cdn.larisin.local/products/kb-75.webp",
    "subOrderId": "sub_ord_001",
    "rating": 4,
    "title": "Bagus, tapi kabel agak kaku",
    "content": "Setelah pemakaian seminggu, keyboard tetap nyaman dipakai, hanya kabel bawaan agak kaku.",
    "body": "Setelah pemakaian seminggu, keyboard tetap nyaman dipakai, hanya kabel bawaan agak kaku.",
    "isAnonymous": false,
    "isEdited": true,
    "editCount": 1,
    "canEdit": false,
    "editableUntil": "2026-12-24T10:30:00.000Z",
    "lastEditedAt": "2026-11-24T11:00:00.000Z",
    "media": [
      {
        "id": "med_clx200",
        "reviewId": "rev_clx100",
        "type": "IMAGE",
        "url": "https://cdn.larisin.local/reviews/rev_clx100/photos/new.webp",
        "fileId": "N/A",
        "thumbnail": null,
        "createdAt": "2026-11-24T11:00:00.000Z"
      }
    ],
    "createdAt": "2026-11-24T10:30:00.000Z",
    "updatedAt": "2026-11-24T11:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:00:00.090Z",
    "path": "/api/v1/reviews/rev_clx100",
    "requestId": "req-edit-001",
    "durationMs": 39
  }
}
```

### Error Cases Utama

- `404 REVIEW_NOT_FOUND`: Ulasan dengan `id` tidak ditemukan.
- `403 FORBIDDEN`: Pengguna bukan pemilik ulasan.
- `400 BAD_REQUEST`: Melewati `editableUntil` (30 hari) atau `editCount ≥ 1` (sudah pernah disunting).
- `400 Bad Request` (dari `ValidationPipe`): Pelanggaran constraint DTO pada `rating`, `title`, `body`, `isAnonymous`, `mediaToAdd`, atau `mediaToRemove`.

> [!WARNING] Implementation Note
>
> 1. **Bypass Validasi Panjang pada `UpdateReviewDto.content`**: Dekorator `@MinLength(10)` dan `@MaxLength(1000)` hanya dipasang pada field `body`, **tidak** pada field `content`. Padahal di `ReviewService.updateReview()` (baris 550–555), `data.content` diprioritaskan di atas `data.body`. Klien yang mengirim `{ "content": "ok" }` atau `{ "content": "" }` akan lolos validasi dan menimpa isi ulasan.
> 2. **Penanganan `mediaToAdd` & `mediaToRemove`**: `mediaToAdd` menyimpan `fileId: 'N/A'` dan hanya mendeteksi tipe `VIDEO` dari ekstensi akhir `.mp4/.mov/.webm` tanpa validasi *allowlist* domain URL (bisa memasukkan URL eksternal sembarang). `mediaToRemove` hanya menghapus baris DB berdasarkan pencocokan `url` tanpa menghapus file fisik di File Gateway.

---

## 5. `POST /api/v1/reviews/:id/vote`

Menambah atau mencabut (*toggle*) suara *helpful* ("Membantu") pada suatu ulasan. Jika pengguna belum pernah memberi suara, sistem membuat record `ReviewVote` dan menambah `Review.helpfulVotes` sebesar 1. Jika sudah pernah, sistem menghapus record `ReviewVote` dan mengurangi `Review.helpfulVotes` sebesar 1.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `201 Created` (default NestJS `@Post()` tanpa `@HttpCode`)

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/vote" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "helpful": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:05:00.000Z",
    "path": "/api/v1/reviews/rev_clx100/vote",
    "requestId": "req-vote-001",
    "durationMs": 19
  }
}
```

> [!WARNING] Implementation Note
>
> 1. **Helpful-Only & Tanpa Pencegahan Self-Vote**: Endpoint ini tidak menerima request body dan hanya mendukung toggle *helpful* (kolom `helpfulCount` dan `notHelpfulCount` pada schema Prisma tidak pernah dimutakhirkan; hanya `helpfulVotes` yang dipakai). Tidak ada pemeriksaan `review.userId !== userId`, sehingga penulis ulasan dapat melakukan *self-vote* pada ulasannya sendiri.
> 2. **Raw Prisma Error pada ID Tidak Valid atau Double-Click**: Service tidak mengecek eksistensi ulasan sebelum memanggil `reviewVote.create`. Jika `:id` tidak ada, PostgreSQL melempar *foreign key violation* `P2003` → HTTP **500**. Permintaan paralel bersamaan (*double-click*) juga dapat menabrak constraint `@@unique([reviewId, userId])` (`P2002`) → HTTP **500**.

---

## 6. `GET /api/v1/reviews/:id`

Mengambil detail lengkap satu ulasan berdasarkan ID, termasuk status `canEdit`, `daysRemainingToEdit`, informasi produk dari relasi `eligibility`, serta daftar `media`. Umumnya dipanggil oleh halaman **Edit Ulasan** di frontend B2C.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Contoh cURL

```bash
curl -X GET "http://localhost:8010/api/v1/reviews/rev_clx100" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "rev_clx100",
    "productId": "prod_001",
    "productName": "Mechanical Keyboard Pro 75%",
    "productImageUrl": "https://cdn.larisin.local/products/kb-75.webp",
    "subOrderId": "sub_ord_001",
    "shopId": "shop_001",
    "userId": "usr_buyer_001",
    "rating": 4,
    "title": "Bagus, tapi kabel agak kaku",
    "content": "Setelah pemakaian seminggu, keyboard tetap nyaman dipakai, hanya kabel bawaan agak kaku.",
    "body": "Setelah pemakaian seminggu, keyboard tetap nyaman dipakai, hanya kabel bawaan agak kaku.",
    "isAnonymous": false,
    "isEdited": true,
    "editCount": 1,
    "editableUntil": "2026-12-24T10:30:00.000Z",
    "lastEditedAt": "2026-11-24T11:00:00.000Z",
    "canEdit": false,
    "daysRemainingToEdit": 30,
    "media": [
      {
        "id": "med_clx200",
        "reviewId": "rev_clx100",
        "type": "IMAGE",
        "url": "https://cdn.larisin.local/reviews/rev_clx100/photos/new.webp",
        "fileId": "N/A",
        "thumbnail": null,
        "thumbnailUrl": null,
        "duration": null,
        "createdAt": "2026-11-24T11:00:00.000Z"
      }
    ],
    "createdAt": "2026-11-24T10:30:00.000Z",
    "updatedAt": "2026-11-24T11:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:10:00.000Z",
    "path": "/api/v1/reviews/rev_clx100",
    "requestId": "req-get-001",
    "durationMs": 12
  }
}
```

### Error Cases Utama

- `404 REVIEW_NOT_FOUND`: Ulasan dengan `id` tidak ditemukan.

> [!WARNING] Implementation Note
> **Kebocoran Privasi (`userId` & `subOrderId`) pada Ulasan Anonim**: Berbeda dengan `getProductReviews()` yang menutupi `userId` menjadi `'***'` ketika `isAnonymous: true`, method `getReviewById()` (baris 470–501 `review.service.ts`) **mengembalikan `userId` dan `subOrderId` secara utuh tanpa masking**, dan dapat dipanggil oleh pengguna terautentikasi **siapa pun** (tidak dibatasi hanya pemilik ulasan). Selain itu, endpoint ini juga tidak memfilter `status === 'PUBLISHED'`, sehingga ulasan berstatus `HIDDEN` atau `DELETED` masih bisa dibaca jika ID-nya diketahui.

---

## 7. `GET /api/v1/reviews`

Mengambil daftar ulasan publik berstatus `PUBLISHED` untuk satu produk beserta agregat rating (`meta.aggregate`), media lampiran, komentar, dan profil penulis (nama & avatar dari `USER_CONTRACT` untuk ulasan non-anonim).

- **Autentikasi**: Publik (tanpa `JwtAuthGuard`)
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Query Parameters

| Parameter | Tipe | Wajib | Default | Deskripsi |
|---|---|---|---|---|
| `productId` | `string` | **Ya** | — | ID produk. Jika kosong, melempar `400 BAD_REQUEST` (`Query parameter "productId" is required`). |
| `page` | `integer` | Tidak | `1` | Nomor halaman (`ParseIntPipe`) |
| `limit` | `integer` | Tidak | `10` | Jumlah ulasan per halaman (`ParseIntPipe`, tanpa batas atas) |
| `rating` | `number` (`1`–`5`) | Tidak | — | Filter berdasarkan skor bintang spesifik |
| `withMedia` | `'true'` \| `'false'` | Tidak | `'false'` | Jika `'true'`, hanya menampilkan ulasan yang memiliki minimal 1 `ReviewMedia` |
| `hasMedia` | `'true'` \| `'false'` | Tidak | `'false'` | Alias dari `withMedia` (aktif jika salah satu bernilai `'true'`) |
| `sortBy` | `'latest'` \| `'helpful'` | Tidak | `'latest'` | Urutkan berdasarkan terbaru (`createdAt desc`) atau terbantu (`helpfulVotes desc`) |
| `sort` | `'recent'` \| `'helpful'` \| `'highest'` \| `'lowest'` | Tidak | `'recent'` | Alias parameter urut. **Hanya `'helpful'` yang dipetakan**; `'highest'` dan `'lowest'` diabaikan (lihat note). |

### Contoh cURL

```bash
curl -X GET "http://localhost:8010/api/v1/reviews?productId=prod_001&page=1&limit=10&withMedia=true&sortBy=helpful"
```

### Contoh Response (`200 OK`)

Perhatikan bahwa `ResponseInterceptor` otomatis mengangkat `aggregate` ke `meta.aggregate` dan membuang key duplikat `reviews`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "rev_clx100",
      "eligibilityId": "elig_clx001",
      "userId": "usr_buyer_001",
      "productId": "prod_001",
      "shopId": "shop_001",
      "rating": 5,
      "title": "Switch sangat responsif",
      "content": "Pengiriman cepat, packing aman, build quality solid untuk kerja harian.",
      "isAnonymous": false,
      "helpfulVotes": 12,
      "helpfulCount": 0,
      "notHelpfulCount": 0,
      "isEdited": false,
      "editCount": 0,
      "editableUntil": "2026-12-24T10:30:00.000Z",
      "lastEditedAt": null,
      "status": "PUBLISHED",
      "createdAt": "2026-11-24T10:30:00.000Z",
      "updatedAt": "2026-11-24T10:30:00.000Z",
      "media": [
        {
          "id": "med_clx201",
          "reviewId": "rev_clx100",
          "type": "IMAGE",
          "url": "https://cdn.larisin.local/reviews/rev_clx100/photos/foto1.webp",
          "fileId": "fg_file_901",
          "thumbnail": null,
          "thumbnailUrl": null,
          "duration": null,
          "createdAt": "2026-11-24T10:31:00.000Z"
        }
      ],
      "comments": [
        {
          "id": "cmt_001",
          "reviewId": "rev_clx100",
          "userId": "usr_vendor_001",
          "role": "BUYER",
          "content": "Terima kasih atas ulasannya kak!",
          "parentId": null,
          "isDeleted": false,
          "createdAt": "2026-11-24T12:00:00.000Z",
          "updatedAt": "2026-11-24T12:00:00.000Z",
          "replies": []
        }
      ],
      "userName": "Budi Santoso",
      "userAvatar": "https://cdn.larisin.local/users/budi.webp"
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "aggregate": {
      "averageRating": 4.8,
      "bayesianRating": 4.41,
      "totalReviews": 5,
      "distribution": {
        "star5": { "count": 4, "percentage": 80 },
        "star4": { "count": 1, "percentage": 20 },
        "star3": { "count": 0, "percentage": 0 },
        "star2": { "count": 0, "percentage": 0 },
        "star1": { "count": 0, "percentage": 0 }
      },
      "ratingDistribution": {
        "1": 0,
        "2": 0,
        "3": 0,
        "4": 1,
        "5": 4
      }
    },
    "timestamp": "2026-11-24T12:10:00.000Z",
    "path": "/api/v1/reviews?productId=prod_001&page=1&limit=10&withMedia=true&sortBy=helpful",
    "requestId": "req-list-001",
    "durationMs": 45
  }
}
```

> [!WARNING] Implementation Note
>
> 1. **`sort=highest` & `sort=lowest` Diabaikan**: Pada `review.controller.ts` baris 106–107, logika pemetaan menulis `(sortBy || (sort === 'helpful' ? 'helpful' : 'latest'))`. Nilai `sort=highest` dan `sort=lowest` **tidak pernah diurutkan berdasarkan `rating desc/asc`** melainkan diam-diam jatuh ke `latest` (`createdAt desc`).
> 2. **N+1 Query `USER_CONTRACT.getUser` & Unbounded `limit`**: Untuk setiap ulasan non-anonim di halaman hasil, `getProductReviews()` memanggil `this.userContract.getUser(r.userId)` secara paralel via `Promise.all` (1 kueri PostgreSQL ke `larisin_users` per ulasan). Karena `limit` tidak dibatasi, `?limit=1000` dapat langsung memicu 1.000 kueri DB sekaligus dan menguras *connection pool* (`DB_POOL_MAX_USER=3`).
> 3. **Duplikasi Balasan dalam `comments[]`**: Query Prisma pada baris 680–683 memuat `comments: { where: { isDeleted: false }, include: { replies: { where: { isDeleted: false } } } }` **tanpa** menyertakan `parentId: null` pada filter `comments` tingkat atas. Akibatnya, setiap balasan (*reply*) muncul **dua kali** di JSON: sekali di dalam `parent.replies[]` dan sekali lagi sebagai elemen *top-level* di `comments[]`. Frontend wajib memfilter `comments.filter(c => !c.parentId)` sebelum merender *thread*.
> 4. **Self-Healing Aggregate Saat Baca**: Jika `ProductRatingAggregate` belum ada untuk `productId` tetapi `total > 0`, service menghitung ulang agregat secara *on-the-fly* dan melakukan *fire-and-forget* `upsert` ke DB. Jika `total === 0` dan belum ada agregat, `meta.aggregate` tidak disertakan (`undefined`).

---

## 8. `GET /api/v1/reviews/product/:productId`

Varian path-parameter dari daftar ulasan produk publik yang memanggil method `ReviewService.getProductReviews()` yang sama.

- **Autentikasi**: Publik (tanpa `JwtAuthGuard`)
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Path & Query Parameters

| Parameter | Lokasi | Tipe | Wajib | Default | Deskripsi |
|---|---|---|---|---|---|
| `productId` | Path | `string` | **Ya** | — | ID produk |
| `page` | Query | `integer` | Tidak | `1` | Nomor halaman (`ParseIntPipe`) |
| `limit` | Query | `integer` | Tidak | `10` | Jumlah ulasan per halaman (`ParseIntPipe`, tanpa batas atas) |
| `rating` | Query | `number` | Tidak | — | Filter skor bintang `1`–`5` |
| `withMedia` | Query | `'true'` \| `'false'` | Tidak | `'false'` | Hanya terima `withMedia` (tidak menerima alias `hasMedia`) |
| `sortBy` | Query | `'latest'` \| `'helpful'` | Tidak | `'latest'` | Hanya terima `sortBy` (tidak menerima alias `sort`) |

### Contoh cURL

```bash
curl -X GET "http://localhost:8010/api/v1/reviews/product/prod_001?page=1&limit=10&sortBy=latest"
```

Format response dan seluruh *Implementation Note* (N+1 `USER_CONTRACT`, unbounded `limit`, duplikasi `comments[]`, dan `meta.aggregate`) **identik** dengan [`GET /api/v1/reviews`](#7-get-apiv1reviews).

---

## Dokumen Terkait

- [Referensi API & Kontrak — Index](./README.md)
- [API Unggah Media Foto & Video Multipart](./review-media-upload.md)
- [Alur Bisnis Eligibility & Self-Healing](../20-business-flows/eligibility-and-self-healing.md)
- [Alur Bisnis Pembuatan & Edit Ulasan](../20-business-flows/create-and-edit-review.md)
- [Integrasi Frontend B2C — Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)
