---
title: "Setup Lokal, Konfigurasi Environment & Smoke Test"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - src/main.ts
  - src/prisma/blog/schema.prisma
  - src/modules/blog/blog.module.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - scripts/seed/seed-blog.ts
  - scripts/seed/run-all.ts
---

# Setup Lokal, Konfigurasi Environment & Smoke Test (`blog-module`)

Panduan praktis langkah demi langkah untuk menjalankan `blog-module` di dalam **Larisin Monolith** pada mesin lokal (Linux/macOS maupun Windows PowerShell), menyinkronkan skema Prisma PostgreSQL, mengisi data awal (*seeding*), dan memverifikasi seluruh endpoint dengan *smoke test*.

## 1. Prasyarat (*Prerequisites*)

Pastikan perangkat lokal Anda telah menjalankan komponen berikut:

- **Node.js 22+ / 24+** dan **pnpm** (`package.json` menggunakan ESM `"type": "module"`, NestJS 12, Prisma 7.8.0).
- **PostgreSQL 15+** berjalan pada port `5433` (atau sesuai konfigurasi `.env`) dengan database `larisin_blogs` dan `larisin_users` sudah dibuat.
- **Redis 7+** berjalan pada `localhost:6379` (opsional untuk fallback in-memory `ApiRateLimitGuard`, namun sangat disarankan agar perilaku rate limit & auth session identik dengan staging).
- **Larisin File Gateway** berjalan pada `http://127.0.0.1:8001/api/v1` (hanya wajib jika menguji endpoint unggah media `BlogMediaController`).

## 2. Konfigurasi `.env`

Salin `.env.example` menjadi `.env` di root `larisin-monolith/`, lalu verifikasi seluruh variabel kritikal bagi `blog-module`:

```bash
# Port server Larisin Monolith (default fallback di src/main.ts adalah 8000, template lokal 8010)
PORT=8010
NODE_ENV=development

# Database PostgreSQL khusus blog-module (database terisolasi)
BLOG_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_blogs?schema=public"

# Asymmetric Connection Pool untuk blog-module
DB_POOL_MAX_BLOG=2
DB_POOL_MIN_DEFAULT=1
DB_POOL_IDLE_TIMEOUT_MS=30000
DB_POOL_CONNECTION_TIMEOUT_MS=5000
DB_SLOW_QUERY_THRESHOLD_MS=150
DEBUG_QUERIES=false

# Redis (digunakan ApiRateLimitGuard & MediaUploadRateLimiter)
REDIS_HOST=localhost
REDIS_PORT=6379

# Auth HS256 (pastikan sama dengan modul auth)
JWT_SECRET="larisin-dev-jwt-secret-minimal-32-karakter"

# File Gateway khusus media cover & inline artikel blog
FILE_GATEWAY_BASE_URL="http://127.0.0.1:8001/api/v1"
BLOG_FILE_GATEWAY_TOKEN="ganti-dengan-token-blog-file-gateway"
```

> [!WARNING] Implementation Note
> **Waspadai Silent Cross-Module Token Fallback (`file-gateway.module.ts:22-25`):**
> Jika `BLOG_FILE_GATEWAY_TOKEN` dibiarkan kosong di `.env`, `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` **tidak langsung melempar error** apabila `CHAT_FILE_GATEWAY_TOKEN` atau `PRODUCT_FILE_GATEWAY_TOKEN` terisi — melainkan diam-diam meminjam token modul tersebut. Selalu isi `BLOG_FILE_GATEWAY_TOKEN` secara eksplisit agar unggahan blog terisolasi di scope direktori `blogs/`.

## 3. Generate Prisma Client & Push Skema Database

`blog-module` menggunakan Prisma Client terpisah yang dihasilkan ke `node_modules/@prisma/client-blog` (`src/prisma/blog/schema.prisma:7`) dengan adapter `@prisma/adapter-pg`.

1. **Generate seluruh Prisma Client monolith (termasuk `@prisma/client-blog`):**

```bash
pnpm run prisma:generate
```

2. **Sinkronisasi skema tabel `blog-module` ke PostgreSQL (`larisin_blogs`):**

```bash
# Opsi A (Direkomendasikan): Push seluruh 9 skema monolith dari .env
node scripts/push-schemas.mjs

# Opsi B: Push khusus skema blog (prisma.config.ts membaca PRISMA_DB_URL)
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_blogs?schema=public" \
  pnpm exec prisma db push --schema=src/prisma/blog/schema.prisma
```

Tabel yang akan terbuat di database `larisin_blogs`:

- `blog_categories`
- `blog_tags`
- `articles` (dengan enum `ArticleStatus`: `DRAFT`, `PUBLISHED`, `ARCHIVED`, serta indeks pada `slug`, `(status, publishedAt)`, dan `categoryId`)
- `article_tags`
- `article_products`

## 4. Menjalankan Seed Data (`scripts/seed/seed-blog.ts`)

Anda dapat mengisi data awal khusus `blog-module` secara mandiri atau melalui runner gabungan `scripts/seed/run-all.ts`.

### Bash (Linux / macOS / Git Bash)

```bash
# Opsi A: Jalankan hanya seed blog (memuat .env otomatis via --env-file)
npx tsx --env-file=.env scripts/seed/seed-blog.ts

# Opsi B: Jalankan via runner gabungan dengan filter modul
pnpm run seed -- blog
```

### Windows PowerShell

```powershell
# Opsi A: Jalankan langsung dengan npx.cmd
npx.cmd tsx --env-file=.env scripts/seed/seed-blog.ts

# Opsi B: Jalankan via pnpm seed runner (user + blog untuk pengujian admin)
pnpm run seed -- user blog
```

### Ringkasan Dataset yang Dihasilkan (`seed-blog.ts`)

| Entitas | Jumlah | Detail Terverifikasi di `scripts/seed/seed-blog.ts` |
| :--- | :---: | :--- |
| **Kategori (`blog_categories`)** | **6** | `bcat_gadget_tech`, `bcat_panduan_belanja`, `bcat_tren_fashion`, `bcat_kuliner_kopi`, `bcat_kisah_umkm`, `bcat_smarthome_setup` |
| **Tag (`blog_tags`)** | **18** | `btag_smartphone`, `btag_gadget`, `btag_apple`, `btag_gaming`, `btag_audiophile`, `btag_batik`, `btag_streetwear`, `btag_hijab`, `btag_kopi`, `btag_kuliner`, `btag_skincare`, `btag_cleanbeauty`, `btag_mebel`, `btag_dekorasi`, `btag_smarthome`, `btag_umkm`, `btag_tips`, `btag_wfh` |
| **Artikel (`articles`)** | **25** | `art_001` s.d. `art_025`, seluruhnya berstatus `PUBLISHED` dengan `publishedAt: new Date('2026-08-01')`, masing-masing membawa 1–3 tag dan 2 `productEmbeds` |
| **Artikel Featured (`isFeatured: true`)** | **4** | `art_001` (Gadgeton UltraPhone 15 Pro), `art_002` (Kopi Arabika Single Origin), `art_004` (Filosofi Batik Solo), `art_006` (Rendang Minang Payakumbuh) |

> [!WARNING] Implementation Note
> **2 Catatan Transparan tentang Dataset `scripts/seed/seed-blog.ts`:**
> 1. **Tag `btag_review` pada `art_001` Dilewati Diam-diam:** Artikel `art_001` mendeklarasikan `tagIds: ['btag_smartphone', 'btag_gadget', 'btag_review']` (`seed-blog.ts:97`), tetapi `btag_review` tidak terdaftar di `DEV_BLOG_TAGS`. Karena loop seeding mengecek `if (existingTag)` (`seed-blog.ts:759-760`), `art_001` hanya terhubung ke **2 tag** (`btag_smartphone` dan `btag_gadget`) tanpa melempar error.
> 2. **Penggunaan `usr_vendor_*` sebagai `authorId`:** Hanya 2 artikel (`art_001`, `art_006`) yang memakai `usr_admin_005` (`Arif Hidayat (Editor)`), sedangkan 23 artikel lainnya memakai ID `usr_vendor_*` untuk keperluan tampilan demo kontributor UMKM. Pada runtime produksi, peran `Vendor Owner` **tidak memiliki izin `blog:create`**; hanya `Super Admin` (atau peran global dengan `blog:create` / `blog:manage`) yang dapat membuat artikel baru.

## 5. Menjalankan Server Development

```bash
pnpm run start:dev
```

Server akan mendengarkan pada `http://localhost:8010` dengan prefix global `/api/v1`.

## 6. Smoke Test Endpoint Publik & Admin

### 6.1 Bash (cURL)

```bash
BASE_URL="http://localhost:8010/api/v1"

# 1. Cek daftar artikel publik (envelope standar ResponseInterceptor)
curl -s "${BASE_URL}/blog/articles?page=1&limit=5" | jq '{success, statusCode, count: (.data | length), meta}'

# 2. Cek artikel featured (harus mengembalikan 3 dari 4 artikel featured default)
curl -s "${BASE_URL}/blog/articles/featured?limit=4" | jq '{success, featuredCount: (.data | length)}'

# 3. Cek detail artikel berdasarkan slug
curl -s "${BASE_URL}/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator" | jq '{success, slug: .data.slug, tags: .data.tags, productEmbeds: .data.productEmbeds}'

# 4. Cek kategori dan tag populer
curl -s "${BASE_URL}/blog/categories" | jq '{success, categories: (.data | length)}'
curl -s "${BASE_URL}/blog/tags?limit=10" | jq '{success, tags: (.data | length)}'

# 5. Increment view counter publik
curl -s -X PATCH "${BASE_URL}/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/views" | jq '.'

# 6. Verifikasi proteksi RBAC admin tanpa token (harus 401 UNAUTHORIZED)
curl -s -o /dev/null -w "HTTP %{http_code}\n" "${BASE_URL}/admin/blog/articles"

# 7. Login Super Admin (mode mobile/token untuk mendapatkan accessToken langsung)
TOKEN=$(curl -s -X POST "${BASE_URL}/auth/login" \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -H "X-Client-Type: mobile" \
  -d '{"email":"admin@larisin.com","password":"Password123!"}' \
  | jq -r '.data.accessToken')

# 8. Akses listing admin dengan Bearer Token + header audience yang sesuai
curl -s "${BASE_URL}/admin/blog/articles?page=1&limit=5" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "X-Client-App: b2b-portal" | jq '{success, total: .meta.total, count: (.data | length)}'
```

### 6.2 Windows PowerShell

```powershell
$BaseUrl = "http://localhost:8010/api/v1"

# 1. Daftar artikel publik
$articles = Invoke-RestMethod -Uri "$BaseUrl/blog/articles?page=1&limit=5" -Method Get
Write-Host "Public articles:" $articles.data.Count "| Total:" $articles.meta.total

# 2. Artikel featured (4 artikel seeded)
$featured = Invoke-RestMethod -Uri "$BaseUrl/blog/articles/featured?limit=4" -Method Get
Write-Host "Featured count:" $featured.data.Count

# 3. Daftar kategori & tag
$categories = Invoke-RestMethod -Uri "$BaseUrl/blog/categories" -Method Get
$tags = Invoke-RestMethod -Uri "$BaseUrl/blog/tags?limit=10" -Method Get
Write-Host "Categories:" $categories.data.Count "| Tags:" $tags.data.Count

# 4. Increment view count
$viewRes = Invoke-RestMethod -Uri "$BaseUrl/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/views" -Method Patch
Write-Host "View incremented:" $viewRes.data.success

# 5. Verifikasi admin endpoint menolak akses tanpa token (401)
try {
  Invoke-RestMethod -Uri "$BaseUrl/admin/blog/articles" -Method Get
} catch {
  Write-Host "Expected 401 status:" $_.Exception.Response.StatusCode.value__
}

# 6. Login Super Admin & cek GET /admin/blog/articles
$loginBody = @{
  email    = "admin@larisin.com"
  password = "Password123!"
} | ConvertTo-Json

$loginRes = Invoke-RestMethod -Uri "$BaseUrl/auth/login" `
  -Method Post `
  -ContentType "application/json" `
  -Headers @{ "X-Client-App" = "b2b-portal"; "X-Client-Type" = "mobile" } `
  -Body $loginBody

$token = $loginRes.data.accessToken
$adminArticles = Invoke-RestMethod -Uri "$BaseUrl/admin/blog/articles?page=1&limit=5" `
  -Method Get `
  -Headers @{ "Authorization" = "Bearer $token"; "X-Client-App" = "b2b-portal" }

Write-Host "Admin articles total:" $adminArticles.meta.total
```

> [!TIP]
> Jika `ENABLE_EMAIL_OTP=true` di `.env` memicu respons `requiresOtp: true` saat login `admin@larisin.com` dari perangkat baru, setel `ENABLE_EMAIL_OTP=false` sementara pada lingkungan lokal atau selesaikan verifikasi OTP via Mailtrap Sandbox (`SMTP_HOST=sandbox.smtp.mailtrap.io`).

## Referensi Terkait

- [Panduan Memproteksi Endpoint Blog](./protecting-a-blog-endpoint.md)
- [Panduan Testing & Matriks QA](./testing.md)
- [Katalog Izin & Matriks 17 Route](../40-security/permission-catalog.md)
- [Referensi API Publik & Taksonomi](../30-api-reference/public-blog-and-taxonomy.md)
- [Referensi API Admin Artikel & Kategori](../30-api-reference/admin-articles-and-categories.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
