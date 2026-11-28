---
title: "Local Setup, Seeding & Smoke Testing (review-module)"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - src/main.ts
  - src/prisma/review/schema.prisma
  - src/modules/review/review.module.ts
  - src/modules/review/repository/review-prisma.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - scripts/seed/seed-review.ts
  - scripts/seed/seed-user.ts
---

# Local Setup, Seeding & Smoke Testing

Panduan langkah demi langkah bagi developer untuk menjalankan `review-module` di lingkungan lokal (`larisin-monolith`), menyiapkan skema PostgreSQL `larisin_reviews`, mengisi data seed demo, dan menjalankan *smoke test* melalui Bash maupun Windows PowerShell.

---

## Prasyarat

Pastikan layanan berikut sudah berjalan secara lokal sebelum memulai:

1. **Node.js ≥ 22** dan **pnpm** (atau `npm`).
2. **PostgreSQL** aktif di port `5433` dengan database `larisin_reviews` (serta `larisin_users`, `larisin_orders`, dan `larisin_products` karena `ReviewModule` bergantung pada `AuthModule`, `UserModule`, `OrderModule`, dan event `ProductCatalogModule`).
3. **Redis** aktif di `localhost:6379` (digunakan oleh global `ApiRateLimitGuard` dan sesi auth; jika mati, rate limiter jatuh ke fallback in-memory).
4. **File Gateway** aktif di `http://127.0.0.1:8001/api/v1` (diperlukan untuk menguji endpoint upload foto & video ulasan).

---

## Langkah 1: Konfigurasi Environment Variables (`.env`)

Salin `.env.example` menjadi `.env` di root `larisin-monolith/` dan pastikan variabel berikut terisi dengan benar:

```bash
# Server Monolith
PORT=8010
NODE_ENV=development

# Database Review & Dependensi Terdekat
REVIEW_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_reviews?schema=public"
USER_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public"
ORDER_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public"
PRODUCT_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_products?schema=public"

# Connection Pool & Slow Query Logging
DB_POOL_MAX_DEFAULT=2
DB_POOL_MIN_DEFAULT=1
DB_POOL_MAX_REVIEW=2
DB_POOL_MAX_USER=3
DB_POOL_IDLE_TIMEOUT_MS=30000
DB_POOL_CONNECTION_TIMEOUT_MS=5000
DB_SLOW_QUERY_THRESHOLD_MS=150
DEBUG_QUERIES=false

# File Gateway (Khusus review-module)
FILE_GATEWAY_BASE_URL="http://127.0.0.1:8001/api/v1"
REVIEW_FILE_GATEWAY_TOKEN="replace-with-review-gateway-token"
```

> [!WARNING] Implementation Note
> 1. **Silent Cross-Module Token Fallback:** Di `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25`, jika `REVIEW_FILE_GATEWAY_TOKEN` kosong, aplikasi **tidak gagal saat startup**, melainkan diam-diam jatuh ke `CHAT_FILE_GATEWAY_TOKEN`, lalu `PRODUCT_FILE_GATEWAY_TOKEN`. Selalu isi `REVIEW_FILE_GATEWAY_TOKEN` dengan token khusus agar bucket dan audit log media ulasan tetap terisolasi.
> 2. **Pool Max Override:** Meskipun `ReviewPrismaService` (`src/modules/review/repository/review-prisma.service.ts:22`) menetapkan `defaultMax: 5`, nilai `DB_POOL_MAX_REVIEW=2` di `.env.example:36` memiliki prioritas lebih tinggi. Untuk load testing lokal, naikkan `DB_POOL_MAX_REVIEW=6` dan `DB_POOL_MAX_USER=6`.

---

## Langkah 2: Generate Prisma Client & Push Skema Database

Prisma client `review-module` dihasilkan ke `node_modules/@prisma/client-review` (`src/prisma/review/schema.prisma:7`). Jalankan perintah berikut dari root `larisin-monolith/`:

```bash
# 1. Generate seluruh Prisma Client (termasuk @prisma/client-review)
pnpm run prisma:generate

# 2. Push seluruh 9 skema monolith dari .env (otomatis memetakan PRISMA_DB_URL untuk prisma.config.ts)
node scripts/push-schemas.mjs

# Atau push khusus skema review di Bash:
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_reviews?schema=public" \
  npx prisma db push --schema=src/prisma/review/schema.prisma
```

Jika hanya ingin men-generate client khusus `review-module` saat iterasi cepat:

```bash
npx prisma generate --schema=src/prisma/review/schema.prisma
```

---

## Langkah 3: Menjalankan Seed Data (`scripts/seed/seed-review.ts`)

Pastikan seed user sudah dijalankan terlebih dahulu (`scripts/seed/seed-user.ts`) agar `USER_CONTRACT.getUser()` dapat me-resolve nama & avatar pembeli `usr_buyer_001` sampai `usr_buyer_008`.

```bash
# Jalankan hanya seed review-module
npx tsx --env-file=.env scripts/seed/seed-review.ts

# Atau jalankan seluruh seed monolith sekaligus (termasuk user, vendor, product, order, review)
pnpm run seed
```

### Dataset yang Dihasilkan oleh `seed-review.ts`

1. **8 Ulasan Terkurasi (`rev_demo_1` s.d. `rev_demo_8`)** beserta `ReviewEligibility` (`elg_demo_1..8`, status `REVIEWED`), 1 foto `ReviewMedia` (`rm_rev_demo_1_1..8_1`), dan 1 balasan penjual `ReviewComment` (`rc_rev_demo_1_reply..8_reply`):

| Review ID | User ID (Pembeli) | Product ID | Shop ID | Rating | `helpfulVotes` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `rev_demo_1` | `usr_buyer_001` (Budi Santoso) | `prd_v1_001` | `shp_vendor_001` | 5 | 12 |
| `rev_demo_2` | `usr_buyer_002` (Siti Rahmawati) | `prd_v5_001` | `shp_vendor_005` | 5 | 15 |
| `rev_demo_3` | `usr_buyer_003` (Rizky Pratama) | `prd_v4_001` | `shp_vendor_004` | 5 | 18 |
| `rev_demo_4` | `usr_buyer_004` (Anisa Fitriani) | `prd_v10_001` | `shp_vendor_010` | 5 | 21 |
| `rev_demo_5` | `usr_buyer_005` (Hendra Wijaya) | `prd_v15_001` | `shp_vendor_015` | 5 | 24 |
| `rev_demo_6` | `usr_buyer_006` (Dian Paramita) | `prd_v13_001` | `shp_vendor_013` | 5 | 27 |
| `rev_demo_7` | `usr_buyer_007` (Agus Setiawan) | `prd_v9_001` | `shp_vendor_009` | 5 | 30 |
| `rev_demo_8` | `usr_buyer_008` (Maya Indriyani) | `prd_v11_001` | `shp_vendor_011` | 5 | 33 |

2. **30 Baseline `ProductRatingAggregate`** (`prd_v1_001` s.d. `prd_v30_001`):
   - `averageRating: 4.9`, `totalReviews: 45`, `totalSold: 320`, `rating5Count: 42`, `rating4Count: 3`, `rating3Count/2/1: 0`.

> [!WARNING] Implementation Note
> Terdapat dua anomali pada `scripts/seed/seed-review.ts` yang wajib diketahui developer saat QA lokal:
> 1. **`bayesianScore` bernilai `0`:** Upsert `ProductRatingAggregate` di `seed-review.ts:226-249` tidak menyertakan field `bayesianScore`, sehingga nilainya tetap default `0` sampai ada ulasan baru yang memicu `recalculateProductAggregate()`.
> 2. **`ReviewComment.userId = shopId`:** Pada `seed-review.ts:211`, balasan penjual menyimpan `userId: rev.shopId` (misal `'shp_vendor_001'`), bukan `userId` akun pemilik toko (`'usr_vendor_001'`). Akibatnya, pemilik toko tidak dapat menghapus komentar seed tersebut via `DELETE /api/v1/reviews/:reviewId/comments/:commentId`.

---

## Langkah 4: Menjalankan Server & Smoke Test

Jalankan monolith dalam mode watch:

```bash
pnpm run start:dev
```

Server akan berjalan di `http://localhost:8010` dengan global prefix `/api/v1`.

### Smoke Test 1: Baca Daftar Ulasan Publik (Tanpa Token)

**Bash (cURL):**

```bash
curl -s "http://localhost:8010/api/v1/reviews?productId=prd_v1_001&page=1&limit=5" | jq .
```

**Windows PowerShell:**

```powershell
Invoke-RestMethod -Uri "http://localhost:8010/api/v1/reviews?productId=prd_v1_001&page=1&limit=5" -Method Get | ConvertTo-Json -Depth 6
```

**Contoh Struktur Respons (`ResponseInterceptor`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "rev_demo_1",
      "productId": "prd_v1_001",
      "rating": 5,
      "userName": "Budi Santoso",
      "media": [],
      "comments": []
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 5,
    "totalPages": 1,
    "aggregate": {
      "averageRating": 4.9,
      "bayesianRating": 0,
      "totalReviews": 45
    },
    "timestamp": "2026-11-24T11:00:00.000Z",
    "path": "/api/v1/reviews?productId=prd_v1_001&page=1&limit=5",
    "requestId": "req-1",
    "durationMs": 24
  }
}
```

### Smoke Test 2: Login Pembeli & Cek Hak Ulas (`GET /eligibilities`)

Seluruh akun dev hasil `seed-user.ts` menggunakan password default `Password123!` (`scripts/seed/seed-user.ts:2062`).

**Bash (cURL):**

```bash
TOKEN=$(curl -s -X POST "http://localhost:8010/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c" \
  -d '{"email":"budi.santoso@gmail.com","password":"Password123!"}' | jq -r '.data.accessToken')

curl -s "http://localhost:8010/api/v1/reviews/eligibilities" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Client-App: b2c" | jq .
```

**Windows PowerShell:**

```powershell
$loginBody = @{ email = "budi.santoso@gmail.com"; password = "Password123!" } | ConvertTo-Json
$loginRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/auth/login" `
  -Method Post -ContentType "application/json" `
  -Headers @{ "X-Client-App" = "b2c" } -Body $loginBody

$token = $loginRes.data.accessToken

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/reviews/eligibilities" `
  -Method Get `
  -Headers @{ Authorization = "Bearer $token"; "X-Client-App" = "b2c" } | ConvertTo-Json -Depth 6
```

### Smoke Test 3: Uji Penolakan Fake Review (Harus `403 Forbidden`)

```bash
curl -i -X POST "http://localhost:8010/api/v1/reviews" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Client-App: b2c" \
  -H "Content-Type: application/json" \
  -d '{"subOrderId":"subord_palsu_999","productId":"prd_v1_001","rating":5,"content":"Fake review test"}'
```

Respons yang diharapkan adalah `HTTP/1.1 403 Forbidden` dengan `error.code: "FORBIDDEN"` dari `GlobalExceptionFilter`.

---

## Dokumen Terkait

- [Arsitektur review-module](../00-overview/architecture.md)
- [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- [Panduan Testing & QA Matrix](./testing.md)
- [Common Pitfalls & Anti-Patterns](./common-pitfalls.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
