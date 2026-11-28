---
title: "Data Privacy (UU PDP), Observability & Production Runbooks (review-module)"
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/review/schema.prisma
  - src/modules/review/repository/review-prisma.service.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - .env.example
---

# Data Privacy (UU PDP), Observability & Production Runbooks

Dokumen ini mengatur kepatuhan privasi data pribadi berdasarkan **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, metrik observability & SLI/SLO, serta **4 Production Runbook** operasional untuk `review-module`.

---

## Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII

### 1. Klasifikasi Data Pribadi di `larisin_reviews`

| Tabel / Entitas | Kolom Sensitif / PII | Klasifikasi UU PDP | Perlakuan Aktual (As-Is) | Status Kepatuhan & Catatan |
| :--- | :--- | :--- | :--- | :--- |
| `ReviewEligibility` | `userId`, `subOrderId` | Data Pribadi Umum (Riwayat Transaksi) | Hanya dikembalikan ke pemilik via `GET /reviews/eligibilities` (`where: { userId }`). | Patuh. Retensi status `EXPIRED` perlu kebijakan purge berkala (misal > 180 hari). |
| `Review` | `userId`, `content`, `isAnonymous` | Data Pribadi Umum (Identitas & Opini) | Di `GET /reviews` & `GET /reviews/product/:productId`, saat `isAnonymous: true`, `userId` disamarkan menjadi `'***'` dan `userName`/`userAvatar` bernilai `undefined` (`review.service.ts:697-719`). | **Sebagian belum patuh (P1-01):** `GET /api/v1/reviews/:id` (`review.service.ts:470-477`) tetap mengembalikan `userId` dan `subOrderId` mentah meski `isAnonymous: true` kepada pengguna lain yang terautentikasi. |
| `ReviewMedia` | `url`, `fileId`, `thumbnail` (foto/video bisa memuat wajah, alamat paket, atau label resi) | Data Pribadi Umum / Spesifik (Biometrik insidental pada foto/video) | `DELETE /reviews/:reviewId/media/:mediaId` & `updateReview(mediaToRemove)` hanya menghapus baris DB, **tidak menghapus file fisik** di File Gateway (`review-media.controller.ts:407-411`). | **Belum patuh (P1-06):** Melanggar Pasal 43 & 44 UU PDP (hak pengakhiran pemrosesan & penghapusan data pribadi). |
| `ReviewComment` | `userId`, `content` | Data Pribadi Umum | Soft-delete (`isDeleted: true`) menyembunyikan komentar dari query publik, tetapi `content` tetap ada di DB. | Perlu kebijakan anonimisasi `content` saat akun pengguna dihapus permanen (*Right to Erasure*). |
| `VideoUploadSession` | `userId`, `fileName`, `filePath`, `publicUrl` | Data Teknis + Identifier | Sesi `INITIATED`/`UPLOADING` yang kedaluwarsa dihapus setiap jam oleh `cleanupExpiredVideoSessions()`. | Sesi berstatus `COMPLETED`, `FAILED`, dan `ABORTED` menumpuk selamanya di DB — perlu retention purge > 30 hari. |

### 2. Landasan Hukum UU PDP untuk Penghapusan Media Ulasan

Mengizinkan pembeli menghapus foto/video yang mereka unggah pada ulasan bukan sekadar fitur UX, melainkan kewajiban kepatuhan:

- **Risiko kebocoran PII tidak disengaja:** Di e-commerce Indonesia, pembeli sering mengunggah foto paket unboxing yang tanpa sadar memperlihatkan **label resi pengiriman** (nama lengkap, nomor telepon, dan alamat rumah).
- **Pasal 8 & Pasal 43 UU PDP:** Subjek data berhak menarik persetujuan dan meminta penghapusan data pribadi yang tidak lagi relevan atau terunggah secara keliru.
- **Kewajiban teknis:**
  1. Penghapusan media (`DELETE /reviews/:reviewId/media/:mediaId` dan `mediaToRemove`) **wajib memanggil `fileStorage.deleteFile(media.fileId)`** agar objek biner benar-benar terhapus dari File Gateway/Object Storage, bukan hanya menghapus record di tabel `review_media`.
  2. Jika jendela edit 30 hari sudah berakhir, Admin CS tetap harus memiliki prosedur moderasi untuk menghapus media yang mengandung PII bocor (label resi/KTP) atas permintaan pembeli.

### 3. Redaksi Secret & Kredensial di Log

Kredensial berikut **dilarang keras** dicetak ke `stdout`, log error, trace Sentry, maupun respons HTTP:

- `REVIEW_DATABASE_URL` (berisi username & password PostgreSQL `larisin_reviews`).
- `REVIEW_FILE_GATEWAY_TOKEN` (bearer token autentikasi ke File Gateway).
- `CHAT_FILE_GATEWAY_TOKEN` & `PRODUCT_FILE_GATEWAY_TOKEN` (yang berpotensi terpakai lewat fallback di `FileGatewayModule`).
- Header `Authorization` & cookie sesi pada log error HTTP.

> [!CAUTION]
> `attachQueryPerformanceLogger()` (`src/core/database/prisma-client.factory.ts:29-35`) mencetak `Params: ${e.params}` saat terjadi slow query (`>= DB_SLOW_QUERY_THRESHOLD_MS`). Pastikan log infrastruktur di produksi melakukan masking/redaksi otomatis terhadap teks ulasan sensitif dan jangan pernah mengaktifkan `DEBUG_QUERIES=true` di produksi (`NODE_ENV=production`).

---

## Observability, Connection Pool & SLI/SLO

### 1. Konfigurasi Connection Pool & Slow Query Logger

`ReviewPrismaService` (`src/modules/review/repository/review-prisma.service.ts:18-35`) menginisialisasi pool PostgreSQL lewat `createOptimizedPgPool()`:

```typescript
const pool = createOptimizedPgPool({
  moduleName: 'review',
  connectionString: process.env.REVIEW_DATABASE_URL,
  defaultMax: 5,
});
```

Urutan prioritas penentuan ukuran pool di `src/core/database/database-pool.helper.ts:28-37`:

1. `DB_POOL_MAX_REVIEW` → di `.env.example:36` bernilai **`2`** (mengalahkan `defaultMax: 5` saat `.env` aktif!).
2. `DB_POOL_MAX_DEFAULT` → di `.env.example:24` bernilai `2`.
3. `defaultMax` dari kode modul → **`5`** di `ReviewPrismaService`.
4. Fallback terakhir → `2`.

> [!WARNING] Implementation Note
> Perhatikan perbedaan antara `.env.example` (`DB_POOL_MAX_REVIEW=2`) dan fallback kode (`defaultMax: 5`). Di lingkungan produksi dengan trafik tinggi, `max=2` sangat cepat mengalami antrean koneksi saat `POST /reviews` (transaksi DB) berjalan bersamaan dengan `GET /reviews` dan `@Cron` job. Selain itu, karena `getProductReviews()` melakukan N+1 call ke `USER_CONTRACT.getUser()`, lonjakan baca di `review-module` juga berisiko menghabiskan pool **`larisin_users`** (`DB_POOL_MAX_USER=3` di `.env.example:29`)!

Parameter observability aktif:

| Parameter / Mekanisme | Nilai Default | Sumber Kode | Efek Observability |
| :--- | :--- | :--- | :--- |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms (`.env.example:41`; fallback `200` ms di kode) | `src/core/database/prisma-client.factory.ts:19-35` | Mencetak `[SLOW QUERY - Review]` dengan durasi, query SQL, dan params. |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` ms | `src/core/database/database-pool.helper.ts:47-49` | Menutup koneksi idle setelah 30 detik. |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` ms | `src/core/database/database-pool.helper.ts:50-52` | Timeout jika antrean pool penuh > 5 detik. |
| Slow HTTP Request Warning | `>= 1000` ms | `src/core/interceptors/ResponseInterceptor.ts:95-100` | Mencetak `[SLOW REQUEST] <METHOD> <URL> <ms> (TraceID: ...)`. |
| Trace & Timing Headers | Selalu aktif | `src/core/interceptors/ResponseInterceptor.ts:60,91` | Menambahkan header `x-trace-id` dan `x-response-time` pada setiap respons REST. |

### 2. Monitoring 3 Background `@Cron` Job (`ReviewScheduler`)

Sumber: `src/modules/review/service/review.scheduler.ts`

| Job Method | Jadwal Cron | Log Sukses | Log Error | Indikator Sehat / Anomali |
| :--- | :--- | :--- | :--- | :--- |
| `sendReviewReminders()` | `0 0 * * *` (`EVERY_DAY_AT_MIDNIGHT`) | `Running daily review reminder job...` → `Sent <N> review reminders.` | `Failed to process review reminder for eligibility ID ...` / `Error executing daily review reminder job` | Waspada jika durasi > 30 detik (tidak ada batching) atau `sentCount` selalu 0 saat banyak eligibility berumur 3 hari (efek `daysSince === 3` + downtime). |
| `cleanupExpiredVideoSessions()` | `0 * * * *` (`EVERY_HOUR`) | `Cleaned up <N> expired video sessions.` | `Error cleaning up expired video upload sessions` | Lonjakan `N` menandakan gangguan upload multipart di sisi klien atau File Gateway lambat/down. |
| `markExpiredEligibilities()` | `0 1 * * *` (`EVERY_DAY_AT_1AM`) | `Marked <N> review eligibilities as EXPIRED.` | `Error marking expired review eligibilities` | Jika tidak ada log pada pukul 01:00, cek apakah `ScheduleModule` aktif atau proses monolith restart. |

### 3. Target SLI / SLO Produksi

| Indikator (SLI) | Target SLO | Ambang Alert (Warning / Critical) |
| :--- | :--- | :--- |
| Availability `GET /api/v1/reviews*` | `99.95%` (bulanan) | `< 99.9%` (5m) / `< 99.5%` (5m) |
| Latency P95 `GET /api/v1/reviews` (`limit <= 20`) | `< 250 ms` | `> 400 ms` / `> 1000 ms` (`[SLOW REQUEST]`) |
| Latency P95 `POST /api/v1/reviews` | `< 500 ms` | `> 800 ms` / `> 1500 ms` |
| Error Rate `5xx` seluruh endpoint review | `< 0.5%` | `> 1%` (5m) / `> 3%` (5m) |
| Sinkronisasi `ProductRatingAggregate` ↔ `larisin_products.products` | `100%` konsisten (drift = `0`) | Drift `> 0` produk setelah moderasi admin |
| Sesi `video_upload_sessions` stuck (`COMPLETING` > 15 menit) | `0` sesi | `>= 5` sesi / `>= 20` sesi |

---

## Production Runbooks

### Runbook 1: Pemulihan Rating Aggregate & Product Catalog Drift Setelah Moderasi Admin

**Konteks Insiden:** Karena bug **P0-02** (`AdminReviewController.updateStatus()` tidak memanggil `recalculateProductAggregate()` dan tidak memancarkan `review.rating.updated`), setiap kali admin mengubah status ulasan menjadi `HIDDEN`, `DELETED`, atau mengembalikannya ke `PUBLISHED`, nilai `averageRating`, `bayesianScore`, dan `totalReviews` di `larisin_reviews.product_rating_aggregates` serta `rating`, `ratingScore`, `reviewCount` di `larisin_products.products` menjadi tidak sinkron (drift).

**Langkah 1 — Deteksi Produk yang Mengalami Drift (Read-Only di `larisin_reviews`):**

```sql
SELECT
  a."productId",
  a."totalReviews" AS cached_total,
  COUNT(r.id) FILTER (WHERE r.status = 'PUBLISHED') AS actual_total,
  ROUND(a."averageRating"::numeric, 4) AS cached_avg,
  ROUND(COALESCE(AVG(r.rating) FILTER (WHERE r.status = 'PUBLISHED'), 0)::numeric, 4) AS actual_avg
FROM product_rating_aggregates a
LEFT JOIN reviews r ON r."productId" = a."productId"
GROUP BY a."productId", a."totalReviews", a."averageRating"
HAVING a."totalReviews" <> COUNT(r.id) FILTER (WHERE r.status = 'PUBLISHED')
    OR ABS(a."averageRating" - COALESCE(AVG(r.rating) FILTER (WHERE r.status = 'PUBLISHED'), 0)) > 0.001;
```

**Langkah 2 — Hitung Ulang `product_rating_aggregates` di `larisin_reviews` (Gunakan Formula Bayesian `C=10, m=4.2`):**

```sql
-- Ganti '<PRODUCT_ID>' dengan productId yang terdampak
WITH stats AS (
  SELECT
    '<PRODUCT_ID>'::text AS product_id,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED')::int AS total_reviews,
    COALESCE(SUM(rating) FILTER (WHERE status = 'PUBLISHED'), 0)::float AS total_score,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED' AND rating = 1)::int AS r1,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED' AND rating = 2)::int AS r2,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED' AND rating = 3)::int AS r3,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED' AND rating = 4)::int AS r4,
    COUNT(*) FILTER (WHERE status = 'PUBLISHED' AND rating = 5)::int AS r5
  FROM reviews
  WHERE "productId" = '<PRODUCT_ID>'
),
calc AS (
  SELECT
    product_id,
    total_reviews,
    CASE WHEN total_reviews > 0 THEN total_score / total_reviews ELSE 0 END AS avg_rating,
    (10.0 * 4.2 + total_reviews * (CASE WHEN total_reviews > 0 THEN total_score / total_reviews ELSE 0 END))
      / (10.0 + total_reviews) AS bayesian_score,
    r1, r2, r3, r4, r5
  FROM stats
)
INSERT INTO product_rating_aggregates (
  "productId", "averageRating", "bayesianScore", "totalReviews",
  "rating1Count", "rating2Count", "rating3Count", "rating4Count", "rating5Count", "updatedAt"
)
SELECT
  product_id, avg_rating, bayesian_score, total_reviews,
  r1, r2, r3, r4, r5, NOW()
FROM calc
ON CONFLICT ("productId") DO UPDATE SET
  "averageRating" = EXCLUDED."averageRating",
  "bayesianScore" = EXCLUDED."bayesianScore",
  "totalReviews"  = EXCLUDED."totalReviews",
  "rating1Count"  = EXCLUDED."rating1Count",
  "rating2Count"  = EXCLUDED."rating2Count",
  "rating3Count"  = EXCLUDED."rating3Count",
  "rating4Count"  = EXCLUDED."rating4Count",
  "rating5Count"  = EXCLUDED."rating5Count",
  "updatedAt"     = NOW()
RETURNING "productId", "averageRating", "bayesianScore", "totalReviews";
```

**Langkah 3 — Sinkronisasi ke `larisin_products` (`products`):**

Salin nilai `averageRating`, `bayesianScore`, dan `totalReviews` hasil `RETURNING` di atas, lalu jalankan di database `larisin_products`:

```sql
UPDATE products
SET
  rating = <AVERAGE_RATING>,
  "ratingScore" = <BAYESIAN_SCORE>,
  "reviewCount" = <TOTAL_REVIEWS>,
  "updatedAt" = NOW()
WHERE id = '<PRODUCT_ID>';
```

**Verifikasi:** Panggil `GET /api/v1/reviews?productId=<PRODUCT_ID>` dan cek `meta.aggregate` cocok dengan halaman detail produk di Storefront.

---

### Runbook 2: Audit Sesi Upload Video Stuck/Orphaned & Kebocoran Storage File Gateway

**Konteks Insiden:** `ReviewScheduler.cleanupExpiredVideoSessions()` hanya membersihkan sesi berstatus `INITIATED` dan `UPLOADING` yang sudah melewati `expiresAt`. Sesi yang macet di `COMPLETING` (misal monolith crash saat menunggu respons File Gateway) atau `FAILED` tidak dibersihkan otomatis. Selain itu, media yang dihapus via `DELETE /reviews/:reviewId/media/:mediaId` masih menyisakan file fisik di File Gateway (P1-06).

**Langkah 1 — Audit Distribusi Status `video_upload_sessions` (`larisin_reviews`):**

```sql
SELECT
  status,
  COUNT(*) AS session_count,
  ROUND(SUM("fileSize")::numeric / (1024 * 1024), 2) AS total_mb,
  MIN("createdAt") AS oldest_session
FROM video_upload_sessions
GROUP BY status
ORDER BY session_count DESC;
```

**Langkah 2 — Identifikasi Sesi Macet di `COMPLETING` (> 15 Menit) atau `INITIATED`/`UPLOADING` Kedaluwarsa:**

```sql
SELECT id, "userId", "reviewId", "uploadId", "filePath", status, "updatedAt", "expiresAt"
FROM video_upload_sessions
WHERE (status = 'COMPLETING' AND "updatedAt" < NOW() - INTERVAL '15 minutes')
   OR (status IN ('INITIATED', 'UPLOADING') AND "expiresAt" < NOW())
ORDER BY "updatedAt" ASC
LIMIT 100;
```

**Langkah 3 — Mitigasi & Pembersihan:**

1. Untuk setiap sesi `COMPLETING` yang macet, cek terlebih dahulu apakah baris `review_media` dengan `reviewId` dan `type = 'VIDEO'` sudah terbuat.
   - Jika **sudah terbuat**: perbarui sesi ke `COMPLETED` agar idempoten.
   - Jika **belum terbuat**: batalkan multipart upload pada File Gateway menggunakan `uploadId` dan `filePath` (endpoint abort File Gateway dengan `REVIEW_FILE_GATEWAY_TOKEN`), lalu ubah status sesi menjadi `ABORTED` dengan `failReason = 'Manual ops cleanup after stuck COMPLETING'`.
2. Hapus riwayat sesi terminal (`ABORTED`, `FAILED`) yang berusia lebih dari 30 hari agar ukuran tabel tetap terkendali:

```sql
DELETE FROM video_upload_sessions
WHERE status IN ('ABORTED', 'FAILED')
  AND "updatedAt" < NOW() - INTERVAL '30 days';
```

3. Cek log File Gateway untuk `review_media` dengan `fileId IS NULL OR fileId = 'N/A'` sebagai bahan rekonsiliasi storage bulanan.

---

### Runbook 3: Mitigasi Lonjakan Exhaustion Pool akibat N+1 `GET /reviews`

**Konteks Insiden:** Karena `GET /api/v1/reviews` dan `GET /api/v1/reviews/product/:productId` tidak membatasi `limit` dan mengeksekusi `userContract.getUser()` per ulasan di `Promise.all()` (P1-04), permintaan seperti `?limit=500` atau lonjakan trafik halaman produk flash-sale dapat memicu `[SLOW REQUEST]`, `[SLOW QUERY - User]`, dan timeout `DB_POOL_CONNECTION_TIMEOUT_MS` (5000ms) pada pool `larisin_users` (`DB_POOL_MAX_USER=3`) maupun `larisin_reviews` (`DB_POOL_MAX_REVIEW=2`).

**Langkah 1 — Konfirmasi Gejala (Log & PostgreSQL Active Connections):**

Periksa log aplikasi untuk pola `[SLOW REQUEST] GET /api/v1/reviews` dan `[SLOW QUERY - User]`, lalu cek koneksi aktif di PostgreSQL:

```sql
SELECT datname, state, COUNT(*) AS conn_count
FROM pg_stat_activity
WHERE datname IN ('larisin_reviews', 'larisin_users')
GROUP BY datname, state
ORDER BY datname, conn_count DESC;
```

**Langkah 2 — Mitigasi Darurat Tanpa Deploy Kode (Konfigurasi Env & Reverse Proxy):**

1. **Naikkan kapasitas pool sementara** di environment deployment (selama total seluruh modul tidak melampaui `max_connections` PostgreSQL):
   - `DB_POOL_MAX_REVIEW=8` (dari default `.env.example` `2`)
   - `DB_POOL_MAX_USER=10` (dari default `.env.example` `3`)
2. **Perketat rate limit `public_read`** jika terjadi scraping/abuse:
   - Set `API_RATE_LIMIT_PUBLIC_READ_MAX=120` dan restart instance (atau blokir IP/User-Agent scraper di Nginx/Cloudflare WAF).
3. **Batasi query string `limit`** sementara di reverse proxy/WAF bila ada pola serangan `?limit=9999`.

**Langkah 3 — Perbaikan Permanen:** Terapkan clamp `limit = Math.min(Math.max(1, limit), 50)` di `ReviewController` dan ganti loop N+1 dengan batch lookup `getUsersByIds()` (lihat [Panduan Integrasi Media & Event](../50-guides/integrating-review-media-and-events.md)).

---

### Runbook 4: Pemulihan Hak Ulasan (`ReviewEligibility`) yang Terlewat dari Event `suborder.completed`

**Konteks Insiden:** Pembeli melaporkan pesanan sudah berstatus `COMPLETED`, tetapi tombol "Beri Ulasan" tidak muncul atau `GET /api/v1/reviews/eligibilities` tidak menampilkan produk terkait.

**Langkah 1 — Verifikasi Mekanisme Self-Healing Otomatis Terlebih Dahulu:**

Ingat bahwa `ReviewService.getReviewEligibilities()` (`src/modules/review/service/review.service.ts:107`) secara otomatis menjalankan `syncCompletedOrderEligibilities(userId, subOrderId)` yang memanggil `ORDER_CONTRACT.getCompletedSubOrderItemsForUser(userId, subOrderId)`. Namun, self-healing memiliki **3 batasan penting** (`src/modules/order/contract/order-contract.impl.ts:84-96`):

1. Hanya memeriksa `SubOrder` dengan `status = 'COMPLETED'` dan **`updatedAt >= 30 hari terakhir`**.
2. Hanya mengambil maksimal **`take: 50`** sub-order terbaru milik pengguna tersebut.
3. Hanya mencocokkan `userId` jika cocok dengan `subOrder.userId` atau `parentOrder.userId`.

**Langkah 2 — Diagnosa di Database `larisin_orders` dan `larisin_reviews`:**

Di `larisin_orders`:

```sql
SELECT so.id AS sub_order_id, so."userId", so."shopId", so.status, so."updatedAt",
       soi."productId", soi."productName"
FROM sub_orders so
JOIN sub_order_items soi ON soi."subOrderId" = so.id
WHERE so.id = '<SUB_ORDER_ID>';
```

Di `larisin_reviews`:

```sql
SELECT id, "userId", "subOrderId", "productId", status, "expiresAt", "createdAt"
FROM review_eligibilities
WHERE "subOrderId" = '<SUB_ORDER_ID>';
```

**Langkah 3 — Tindakan Pemulihan:**

- **Kasus A (Pesanan selesai `< 30 hari` tapi belum ada di `review_eligibilities`):** Minta pembeli (atau panggil via token/CS) memuat ulang `GET /api/v1/reviews/eligibilities?subOrderId=<SUB_ORDER_ID>`. Parameter `subOrderId` memotong batas `take: 50` dan langsung menyembuhkan data secara otomatis.
- **Kasus B (Status `EXPIRED` keliru atau perlu perpanjangan kompensasi CS karena insiden sistem):** Lakukan upsert/reaktivasi terkontrol di `larisin_reviews`:

```sql
INSERT INTO review_eligibilities (
  id, "userId", "subOrderId", "shopId", "productId",
  "productName", "productImageUrl", status, "expiresAt", "remindersSent", "createdAt", "updatedAt"
)
VALUES (
  'elg_manual_' || substr(md5(random()::text), 1, 12),
  '<USER_ID>',
  '<SUB_ORDER_ID>',
  '<SHOP_ID>',
  '<PRODUCT_ID>',
  '<PRODUCT_NAME>',
  NULL,
  'PENDING',
  NOW() + INTERVAL '30 days',
  0,
  NOW(),
  NOW()
)
ON CONFLICT ("userId", "subOrderId", "productId")
DO UPDATE SET
  status = CASE WHEN review_eligibilities.status = 'REVIEWED' THEN 'REVIEWED' ELSE 'PENDING' END,
  "expiresAt" = CASE WHEN review_eligibilities.status = 'REVIEWED' THEN review_eligibilities."expiresAt" ELSE NOW() + INTERVAL '30 days' END,
  "updatedAt" = NOW();
```

> [!IMPORTANT]
> Klausul `CASE WHEN review_eligibilities.status = 'REVIEWED'` di atas menjaga idempotensi agar pembeli yang sudah pernah mengirim ulasan tidak mendapat kuota ulasan ganda.

---

## Dokumen Terkait

- [Permission Catalog & Authorization Audit](./permission-catalog.md)
- [Security Controls & Backlog P0–P3](./security-controls.md)
- [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- [Alur Eligibility & Self-Healing](../20-business-flows/eligibility-and-self-healing.md)
- [Alur Reminders & Cleanup Schedulers](../20-business-flows/reminders-and-cleanup-schedulers.md)
