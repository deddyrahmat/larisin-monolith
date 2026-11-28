---
title: API Publik Blog & Taksonomi
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/service/tags.service.ts
  - src/prisma/blog/schema.prisma
---

# API Publik Blog & Taksonomi (`/api/v1/blog/*`)

Dokumen ini mendokumentasikan seluruh **7 endpoint publik** yang digunakan oleh **B2C Storefront Web**, **Aplikasi Mobile**, dan *crawler* SEO untuk menampilkan daftar artikel terbit (`PUBLISHED`), artikel unggulan, detail artikel, rekomendasi artikel terkait, pencatatan *view count*, serta daftar kategori dan tag populer.

Lihat juga: [Alur Discovery Publik & Telemetri View](../20-business-flows/public-discovery-and-view-telemetry.md) dan [Integrasi Storefront B2C](../60-frontend-integration/b2c-blog-and-storefront-ux.md).

---

## Bentuk Objek Artikel (`ArticleResponse`)

Seluruh endpoint artikel (publik maupun admin) memetakan record Prisma melalui `BlogService.mapArticleResponse()` (`src/modules/blog/service/blog.service.ts` baris 134) menjadi struktur JSON berikut:

| Field | Tipe | Nullable | Keterangan |
|---|---|:---:|---|
| `id` | `string` | Tidak | CUID unik artikel (mis. `art_001`) |
| `title` | `string` | Tidak | Judul artikel |
| `slug` | `string` | Tidak | Slug unik untuk URL SEO |
| `excerpt` | `string` | Tidak | Ringkasan singkat artikel (`@db.Text`) |
| `content` | `string` | Tidak | Konten penuh artikel format Markdown/HTML (`@db.Text`) |
| `thumbnailUrl` | `string` | Tidak | URL gambar sampul artikel |
| `readingTime` | `number` | Tidak | Estimasi waktu baca dalam menit (default `1`) |
| `isFeatured` | `boolean` | Tidak | Penanda artikel unggulan (*headline*) |
| `status` | `ArticleStatus` | Tidak | `DRAFT` \| `PUBLISHED` \| `ARCHIVED` (endpoint publik selalu `PUBLISHED`) |
| `publishedAt` | `string (ISO 8601)` | Ya | Timestamp publikasi artikel |
| `metaTitle` | `string` | Ya | Judul khusus SEO `<title>` |
| `metaDesc` | `string` | Ya | Deskripsi khusus SEO `<meta name="description">` (bukan `metaDescription`) |
| `authorId` | `string` | Tidak | ID pengguna pembuat artikel (denormalisasi) |
| `authorName` | `string` | Tidak | Nama penulis (denormalisasi) |
| `category` | `BlogCategory` | Tidak | Objek kategori (`id`, `name`, `slug`, `description`, `createdAt`, `updatedAt`) |
| `tags` | `Array<{ id, name, slug }>` | Tidak | Daftar tag yang telah di-*flatten* dari tabel pivot `article_tags` |
| `productEmbeds` | `string[]` | Tidak | Daftar `productId` logis dari `article_products` untuk hidrasi kartu produk di frontend |
| `viewCount` | `number` | Tidak | Akumulasi jumlah kunjungan halaman |
| `createdAt` | `string (ISO 8601)` | Tidak | Waktu pembuatan record |
| `updatedAt` | `string (ISO 8601)` | Tidak | Waktu pembaruan terakhir |

---

## 1. `GET /api/v1/blog/articles`

Mengambil daftar artikel berstatus `PUBLISHED` secara terpaginasi, diurutkan tetap berdasarkan `publishedAt DESC, id DESC`.

- **Autentikasi**: Publik (tidak memerlukan token)
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten, tanpa modifikasi database/Redis.

### Query Parameters

| Parameter | Tipe | Wajib | Default | Keterangan |
|---|---|:---:|---|---|
| `page` | `integer` (`ParseIntPipe`) | Opsional | `1` | Nomor halaman (*1-indexed*) |
| `limit` | `integer` (`ParseIntPipe`) | Opsional | `10` | Jumlah item per halaman |
| `category` | `string` | Opsional | — | Filter berdasarkan `categoryId` **atau** `category.slug` |
| `tag` | `string` | Opsional | — | Filter berdasarkan `tag.id` **atau** `tag.slug` |
| `search` | `string` | Opsional | — | Pencarian *case-insensitive* (`contains`) pada `title`, `excerpt`, atau `content` |
| `isFeatured` | `string` | Opsional | — | Filter boolean unggulan (`"true"` → `true`, string non-kosong lain → `false`) |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/articles?page=1&limit=10&category=review-gadget-teknologi&tag=smartphone" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "art_001",
      "title": "Review Flagship 2026: Mengapa Gadgeton UltraPhone 15 Pro Masih Menjadi Pilihan Terbaik Content Creator",
      "slug": "review-gadgeton-ultraphone-15-pro-content-creator",
      "excerpt": "Dengan frame titanium ringan, sensor kamera 48MP generasi terbaru, dan kemampuan rekam video ProRes Log...",
      "content": "## Evolusi Flagship Masa Depan\nBagi para kreator konten digital...",
      "thumbnailUrl": "https://images.unsplash.com/photo-1592750475338-74b7b21085ab?auto=format&fit=crop&w=1200&q=80",
      "readingTime": 6,
      "isFeatured": true,
      "status": "PUBLISHED",
      "publishedAt": "2026-11-20T08:00:00.000Z",
      "metaTitle": "Review Gadgeton UltraPhone 15 Pro 5G - Larisin Blog",
      "metaDesc": "Ulasan performa kamera 48MP, layar ProMotion 120Hz, dan efisiensi baterai chipset 3nm pada UltraPhone 15 Pro.",
      "authorId": "usr_admin_005",
      "authorName": "Arif Hidayat (Editor)",
      "category": {
        "id": "bcat_gadget_tech",
        "name": "Review Gadget & Teknologi",
        "slug": "review-gadget-teknologi",
        "description": "Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.",
        "createdAt": "2026-11-01T00:00:00.000Z",
        "updatedAt": "2026-11-01T00:00:00.000Z"
      },
      "tags": [
        { "id": "btag_smartphone", "name": "Smartphone", "slug": "smartphone" },
        { "id": "btag_gadget", "name": "Gadget", "slug": "gadget" }
      ],
      "productEmbeds": ["prd_v1_001", "prd_v1_006"],
      "viewCount": 14850,
      "createdAt": "2026-11-20T07:55:00.000Z",
      "updatedAt": "2026-11-20T08:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 25,
    "page": 1,
    "limit": 10,
    "totalPages": 3,
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/blog/articles?page=1&limit=10&category=review-gadget-teknologi&tag=smartphone",
    "requestId": "req-pub-list-01",
    "durationMs": 19
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | `page` atau `limit` bukan bilangan bulat valid (`ParseIntPipe`) |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Melebihi 240 req/60 detik per IP |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | `page < 0` atau `limit < 0` memicu `PrismaClientValidationError` |

> [!WARNING] Implementation Note
> Terdapat lima perilaku aktual pada `GET /api/v1/blog/articles` yang wajib diperhatikan oleh tim frontend dan backend:
>
> 1. **Bug P1 — Kombinasi `category` + `search` Menjadi `OR` (Bukan `AND`)**: Pada `BlogService.findAllPublic()` (baris 27 & 29), filter `search` menggabungkan array kondisi ke `whereClause.OR` yang sudah diisi oleh `category` (`whereClause.OR = [...(whereClause.OR || []), ...searchConditions]`). Akibatnya, query `?category=kuliner-kopi-nusantara&search=smartphone` mengembalikan artikel yang kategorinya kuliner **ATAU** judul/isi mengandung kata `"smartphone"` dari kategori lain! (Bandingkan dengan `findAllAdmin()` baris 74–76 yang sudah memperbaikinya dengan `whereClause.AND`).
> 2. **Tidak Mendukung Parameter `sort`**: Tidak ada query parameter `sort` (seperti `popular` atau `oldest`). Pengurutan selalu terkunci pada `[{ publishedAt: 'desc' }, { id: 'desc' }]`.
> 3. **Payload List Mengembalikan Full `@db.Text content`**: `mapArticleResponse()` menyertakan seluruh isi artikel (`content`) pada setiap item daftar. Permintaan dengan `limit` besar berisiko memindahkan ratusan kilobyte hingga megabyte teks yang tidak dipakai oleh kartu daftar (*article card*).
> 4. **Quirk Koersi `isFeatured`**: Di `BlogController` baris 13, `isFeatured: isFeatured ? isFeatured === 'true' : undefined`. Mengirim `?isFeatured=1`, `?isFeatured=yes`, atau `?isFeatured=FALSE` semuanya dievaluasi menjadi **`false`** (bukan `true` atau diabaikan), sedangkan `?isFeatured=` (string kosong) dievaluasi menjadi `undefined`. Selalu kirim persis `"true"` atau `"false"`.
> 5. **Unbounded `limit` & Negatif `page`/`limit`**: Tidak ada batas atas `limit` maupun validasi `≥ 1`. Nilai `0` jatuh ke default (`1` / `10`), sedangkan bilangan negatif memicu HTTP **500**.

---

## 2. `GET /api/v1/blog/articles/featured`

Mengambil daftar artikel unggulan (`status = PUBLISHED` dan `isFeatured = true`), diurutkan berdasarkan `publishedAt DESC, id DESC`. Response berbentuk array langsung (bukan terpaginasi).

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten.

### Query Parameters

| Parameter | Tipe | Wajib | Default | Keterangan |
|---|---|:---:|---|---|
| `limit` | `integer` (`ParseIntPipe`) | Opsional | `3` | Jumlah maksimal artikel unggulan yang dikembalikan |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/articles/featured?limit=3" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "art_001",
      "title": "Review Flagship 2026: Mengapa Gadgeton UltraPhone 15 Pro Masih Menjadi Pilihan Terbaik Content Creator",
      "slug": "review-gadgeton-ultraphone-15-pro-content-creator",
      "excerpt": "Dengan frame titanium ringan, sensor kamera 48MP generasi terbaru...",
      "content": "## Evolusi Flagship Masa Depan...",
      "thumbnailUrl": "https://images.unsplash.com/photo-1592750475338-74b7b21085ab?auto=format&fit=crop&w=1200&q=80",
      "readingTime": 6,
      "isFeatured": true,
      "status": "PUBLISHED",
      "publishedAt": "2026-11-20T08:00:00.000Z",
      "metaTitle": "Review Gadgeton UltraPhone 15 Pro 5G - Larisin Blog",
      "metaDesc": "Ulasan performa kamera 48MP, layar ProMotion 120Hz, dan efisiensi baterai chipset 3nm pada UltraPhone 15 Pro.",
      "authorId": "usr_admin_005",
      "authorName": "Arif Hidayat (Editor)",
      "category": {
        "id": "bcat_gadget_tech",
        "name": "Review Gadget & Teknologi",
        "slug": "review-gadget-teknologi",
        "description": "Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.",
        "createdAt": "2026-11-01T00:00:00.000Z",
        "updatedAt": "2026-11-01T00:00:00.000Z"
      },
      "tags": [
        { "id": "btag_smartphone", "name": "Smartphone", "slug": "smartphone" }
      ],
      "productEmbeds": ["prd_v1_001", "prd_v1_006"],
      "viewCount": 14850,
      "createdAt": "2026-11-20T07:55:00.000Z",
      "updatedAt": "2026-11-20T08:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:31:00.000Z",
    "path": "/api/v1/blog/articles/featured?limit=3",
    "requestId": "req-pub-feat-01",
    "durationMs": 9
  }
}
```

> [!WARNING] Implementation Note
> Sama seperti endpoint daftar utama, `findFeatured()` mengembalikan kolom penuh `@db.Text content` dan tidak memiliki batas atas atau validasi positif untuk `limit` (`?limit=-1` menyebabkan HTTP 500). Pastikan rute statis `/blog/articles/featured` selalu dideklarasikan **sebelum** `/blog/articles/:slug` pada `BlogController` agar kata `"featured"` tidak tertangkap sebagai parameter `:slug`.

---

## 3. `GET /api/v1/blog/articles/:slug`

Mengambil detail lengkap satu artikel berdasarkan `slug`. Hanya artikel berstatus `PUBLISHED` yang dapat diakses; artikel `DRAFT` atau `ARCHIVED` diperlakukan sebagai tidak ditemukan (`404`).

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten. **Tidak** menaikkan `viewCount` secara otomatis — klien wajib memanggil `PATCH /api/v1/blog/articles/:slug/views` secara terpisah.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `slug` | `string` | Ya | Slug unik artikel (contoh: `panduan-memilih-biji-kopi-arabika-single-origin`) |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/articles/panduan-memilih-biji-kopi-arabika-single-origin" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "art_002",
    "title": "Panduan Lengkap Memilih Biji Kopi Arabika Single Origin untuk Pemula Seduh Manual",
    "slug": "panduan-memilih-biji-kopi-arabika-single-origin",
    "excerpt": "Dunia kopi specialty menawarkan petualangan rasa yang kaya...",
    "content": "## Menikmati Cita Rasa Asli Kopi Indonesia\n...",
    "thumbnailUrl": "https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1200&q=80",
    "readingTime": 5,
    "isFeatured": true,
    "status": "PUBLISHED",
    "publishedAt": "2026-11-19T09:00:00.000Z",
    "metaTitle": "Panduan Seduh Kopi Arabika Gayo Single Origin - Larisin Blog",
    "metaDesc": "Mengenal profil rasa kopi Arabika Gayo Aceh, proses pasca-panen Natural vs Washed, dan rasio seduh V60 ideal.",
    "authorId": "usr_vendor_009",
    "authorName": "Teuku Iskandar Muda (Roaster)",
    "category": {
      "id": "bcat_kuliner_kopi",
      "name": "Eksplorasi Kuliner & Kopi Nusantara",
      "slug": "kuliner-kopi-nusantara",
      "description": "Kisah dibalik cita rasa rempah Indonesia, teknik seduh manual kopi specialty, dan resep masakan.",
      "createdAt": "2026-11-01T00:00:00.000Z",
      "updatedAt": "2026-11-01T00:00:00.000Z"
    },
    "tags": [
      { "id": "btag_kopi", "name": "Kopi Specialty", "slug": "kopi-specialty" },
      { "id": "btag_kuliner", "name": "Kuliner Pedas", "slug": "kuliner-pedas" }
    ],
    "productEmbeds": ["prd_v9_001", "prd_v9_002"],
    "viewCount": 11200,
    "createdAt": "2026-11-19T08:50:00.000Z",
    "updatedAt": "2026-11-19T09:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:32:00.000Z",
    "path": "/api/v1/blog/articles/panduan-memilih-biji-kopi-arabika-single-origin",
    "requestId": "req-pub-detail-01",
    "durationMs": 11
  }
}
```

### Response Kesalahan (`404 Not Found`)

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Artikel tidak ditemukan",
  "data": null,
  "error": {
    "code": "NOT_FOUND",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T10:32:10.000Z",
    "path": "/api/v1/blog/articles/artikel-draft-rahasia",
    "requestId": "req-pub-detail-404"
  }
}
```

---

## 4. `GET /api/v1/blog/articles/:slug/related`

Mengambil rekomendasi artikel terbit (`PUBLISHED`) lain yang memiliki `categoryId` sama **atau** minimal satu `tagId` yang beririsan dengan artikel referensi, tidak termasuk artikel itu sendiri, diurutkan berdasarkan `publishedAt DESC, id DESC`.

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten.

### Path & Query Parameters

| Parameter | Lokasi | Tipe | Wajib | Default | Keterangan |
|---|---|---|:---:|---|---|
| `slug` | Path | `string` | Ya | — | Slug artikel referensi (harus berstatus `PUBLISHED`) |
| `limit` | Query | `integer` (`ParseIntPipe`) | Opsional | `3` | Jumlah maksimal artikel terkait yang dikembalikan |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/related?limit=3" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "art_017",
      "title": "Kiat Memilih Smartwatch Olahraga: Menghitung Detak Jantung, GPS Akurat, dan Fitur Pelacak Tidur",
      "slug": "kiat-memilih-smartwatch-olahraga-gps-akurat",
      "excerpt": "Smartwatch olahraga modern bukan hanya pencatat langkah kaki...",
      "content": "## Pendamping Latihan Kebugaran Akurat\n...",
      "thumbnailUrl": "https://images.unsplash.com/photo-1508685096489-7aacd43bd3b1?auto=format&fit=crop&w=1200&q=80",
      "readingTime": 5,
      "isFeatured": false,
      "status": "PUBLISHED",
      "publishedAt": "2026-11-18T10:00:00.000Z",
      "metaTitle": "Panduan Memilih Smartwatch Fitness & Running - Larisin Blog",
      "metaDesc": "Komparasi sensor optik detak jantung PPG, akurasi GPS multi-band, dan daya tahan baterai smartwatch olahraga.",
      "authorId": "usr_vendor_025",
      "authorName": "Edward Tanur (Smartwatch Specialist)",
      "category": {
        "id": "bcat_gadget_tech",
        "name": "Review Gadget & Teknologi",
        "slug": "review-gadget-teknologi",
        "description": "Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.",
        "createdAt": "2026-11-01T00:00:00.000Z",
        "updatedAt": "2026-11-01T00:00:00.000Z"
      },
      "tags": [
        { "id": "btag_gadget", "name": "Gadget", "slug": "gadget" },
        { "id": "btag_smartphone", "name": "Smartphone", "slug": "smartphone" }
      ],
      "productEmbeds": ["prd_v25_001", "prd_v25_002"],
      "viewCount": 9200,
      "createdAt": "2026-11-18T09:50:00.000Z",
      "updatedAt": "2026-11-18T10:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:33:00.000Z",
    "path": "/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/related?limit=3",
    "requestId": "req-pub-rel-01",
    "durationMs": 15
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | `limit` bukan bilangan bulat valid |
| `404 Not Found` | `NOT_FOUND` | Artikel referensi tidak ditemukan atau tidak berstatus `PUBLISHED` |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | `limit < 0` memicu `PrismaClientValidationError` |

> [!WARNING] Implementation Note
> `findRelated()` tidak melakukan pembobotan skor relevansi (*overlap count*) antara jumlah tag yang cocok; urutan semata berdasarkan `publishedAt DESC`. Selain itu, payload setiap item tetap menyertakan `@db.Text content` penuh dan `limit` tidak memiliki batas atas.

---

## 5. `PATCH /api/v1/blog/articles/:slug/views`

Menambah nilai `viewCount` sebesar `+1` secara atomik pada PostgreSQL untuk artikel berstatus `PUBLISHED`, lalu memancarkan event internal `article.viewed` `[Orphan — Belum Ada Listener]` via `EventEmitter2`.

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: **Non-idempoten**. Setiap panggilan langsung melakukan `UPDATE articles SET view_count = view_count + 1` pada database `larisin_blogs` dan memancarkan event `article.viewed` `[Orphan — Belum Ada Listener]`.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `slug` | `string` | Ya | Slug artikel berstatus `PUBLISHED` |

### Contoh Permintaan (`cURL`)

```bash
curl -X PATCH "http://localhost:8010/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/views" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "success": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:34:00.000Z",
    "path": "/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/views",
    "requestId": "req-pub-view-01",
    "durationMs": 8
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `404 Not Found` | `NOT_FOUND` | Artikel dengan `slug` tersebut tidak ditemukan atau tidak berstatus `PUBLISHED` |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Melebihi 90 req/60 detik per IP |

> [!WARNING] Implementation Note
> **Tanpa Deduplikasi View & Tanpa Throttling Khusus**: Endpoint ini tidak memiliki deduplikasi berbasis Redis (IP + `slug` + TTL) maupun filter bot/crawler, serta hanya bergantung pada kuota global tier `mutation` (90 req/60 detik per IP). Artinya, satu klien atau skrip otomatis dapat menaikkan `viewCount` hingga **90 kali per menit (5.400 kali/jam)** secara langsung menghantam write-IOPS PostgreSQL. Frontend disarankan memanggil endpoint ini secara *client-side* (`useEffect` dengan guard `sessionStorage`) dan **tidak** memanggilnya di dalam Server Component / SSR agar tidak terpicu oleh bot indeksasi.

---

## 6. `GET /api/v1/blog/categories`

Mengambil seluruh daftar kategori blog yang tersedia, diurutkan secara alfabetis (`name ASC`).

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten, tanpa paginasi.

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/categories" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "bcat_kuliner_kopi",
      "name": "Eksplorasi Kuliner & Kopi Nusantara",
      "slug": "kuliner-kopi-nusantara",
      "description": "Kisah dibalik cita rasa rempah Indonesia, teknik seduh manual kopi specialty, dan resep masakan.",
      "createdAt": "2026-11-01T00:00:00.000Z",
      "updatedAt": "2026-11-01T00:00:00.000Z"
    },
    {
      "id": "bcat_gadget_tech",
      "name": "Review Gadget & Teknologi",
      "slug": "review-gadget-teknologi",
      "description": "Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.",
      "createdAt": "2026-11-01T00:00:00.000Z",
      "updatedAt": "2026-11-01T00:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:35:00.000Z",
    "path": "/api/v1/blog/categories",
    "requestId": "req-pub-cat-01",
    "durationMs": 5
  }
}
```

> [!NOTE]
> Endpoint ini tidak menyertakan jumlah artikel (`articleCount`) pada masing-masing kategori dan tidak menerima parameter query paginasi. Kategori yang belum memiliki artikel `PUBLISHED` tetap ikut dikembalikan.

---

## 7. `GET /api/v1/blog/tags`

Mengambil daftar tag terpopuler yang diurutkan berdasarkan jumlah relasi artikel terbanyak (`articles._count DESC`).

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten.

### Query Parameters

| Parameter | Tipe | Wajib | Default | Keterangan |
|---|---|:---:|---|---|
| `limit` | `integer` (`ParseIntPipe`) | Opsional | `10` | Jumlah maksimal tag populer yang dikembalikan |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/blog/tags?limit=5" \
  -H "Accept: application/json"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "btag_tips",
      "name": "Tips Belanja",
      "slug": "tips-belanja",
      "articleCount": 12
    },
    {
      "id": "btag_umkm",
      "name": "UMKM Indonesia",
      "slug": "umkm-indonesia",
      "articleCount": 6
    },
    {
      "id": "btag_streetwear",
      "name": "Streetwear",
      "slug": "streetwear",
      "articleCount": 6
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:36:00.000Z",
    "path": "/api/v1/blog/tags?limit=5",
    "requestId": "req-pub-tag-01",
    "durationMs": 6
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | `limit` bukan bilangan bulat valid |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | `limit < 0` memicu `PrismaClientValidationError` |

> [!WARNING] Implementation Note
> **Penghitungan Tag Mengikutsertakan `DRAFT` & `ARCHIVED`**: Pada `TagsService.findPopular()` (`src/modules/blog/service/tags.service.ts` baris 9), query Prisma menggunakan `_count: { select: { articles: true } }` **tanpa** filter `{ where: { article: { status: ArticleStatus.PUBLISHED } } }`. Akibatnya:
>
> - Tag yang hanya terpasang pada artikel `DRAFT` atau `ARCHIVED` tetap muncul di storefront publik dengan `articleCount > 0`.
> - Ketika pengguna mengeklik tag tersebut (`GET /api/v1/blog/articles?tag=<slug>`), halaman hasil bisa menampilkan jumlah artikel lebih sedikit atau bahkan daftar kosong (*empty state*).
> - Parameter `limit` juga tidak memiliki batas atas maupun validasi nilai positif.

---

## Navigasi Terkait

- [Kembali ke Indeks Referensi API](./README.md)
- [API Admin Artikel & Kategori](./admin-articles-and-categories.md)
- [Katalog Kode Error & Internal Events](./error-codes-and-events.md)
- [Integrasi Frontend B2C — Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md)
