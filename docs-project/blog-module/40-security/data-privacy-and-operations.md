---
title: "Privasi Data (UU PDP), Observabilitas & Runbook Produksi"
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/app.controller.ts
  - .env.example
---

# Privasi Data (UU PDP), Observabilitas & Runbook Produksi (`blog-module`)

Dokumen ini menetapkan klasifikasi data pribadi sesuai **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, standar pengamanan rahasia (*Tier-0 secrets*), metrik observabilitas serta SLI/SLO operasional, dan **4 Runbook Produksi** yang siap dieksekusi oleh tim *On-Call SRE* dan *Backend Engineer* saat terjadi insiden.

## 1. Kepatuhan UU PDP (UU No. 27/2022) & Matriks Klasifikasi Data

Secara desain, `blog-module` seharusnya hanya menyimpan data konten editorial publik. Namun hasil inspeksi kode menemukan **kebocoran Data Pribadi (PII) internal berprioritas P1** melalui kolom `articles.authorName`.

> [!WARNING] Implementation Note
> **Kebocoran PII P1 — Alamat Email Admin Internal Terekspos ke Publik (`articles.authorName`):**
> `AuthClaimsService.buildFromUser()` (`src/modules/auth/session/auth-claims.service.ts:172-178`) hanya memasukkan `{ sub, email, primaryRole, global_permissions, tenant_permissions }` ke dalam payload Access Token (tanpa field `name` atau `username`). Akibatnya, kode berikut di `BlogController.create()` (`src/modules/blog/controller/blog.controller.ts:49-53`) **selalu jatuh ke `req.user?.email`**:
>
> ```typescript
> const authorName =
>   req.user?.name ||
>   req.user?.username ||
>   req.user?.email ||
>   'Admin Editorial';
> ```
>
> Setiap artikel yang dibuat lewat Admin Panel menyimpan email korporat admin (misalnya `admin@larisin.com` atau `content.lead@larisin.com`) ke kolom `articles.authorName` dan menampilkannya secara terbuka pada endpoint publik `GET /api/v1/blog/articles` serta `GET /api/v1/blog/articles/:slug`. Ini melanggar prinsip minimalisasi data (Pasal 16 ayat 2 UU PDP) dan memperluas permukaan serangan *phishing* / *credential stuffing* terhadap akun Super Admin.

### 1.1 Matriks PII & Rahasia Sistem

| Elemen Data / Variabel | Lokasi Penyimpanan / Transmisi | Klasifikasi | Status Eksposur Saat Ini | Kebijakan Redaksi & Penanganan |
| :--- | :--- | :--- | :--- | :--- |
| `articles.authorName` | Tabel `articles` (`larisin_blogs`), respons publik JSON | **PII Tidak Disengaja (P1)** jika berisi email admin | **Terekspos publik** di `GET /blog/articles*` | Wajib ganti dengan nama pena / `name` dari `USER_CONTRACT` (`Tim Editorial Larisin`), jalankan [Runbook 3](#runbook-3-backfill--redaksi-email-admin-yang-bocor-di-articlesauthorname). |
| `articles.authorId` | Tabel `articles` (`larisin_blogs`), respons publik JSON | **Identifier Internal** (`usr_admin_*` / `usr_vendor_*`) | Terekspos publik di `mapArticleResponse()` | Evaluasi penghapusan `authorId` dari serializer publik agar ID internal user tidak mudah dienumerasi. |
| `BLOG_FILE_GATEWAY_TOKEN` | Environment variable & header `Authorization: Bearer` ke File Gateway | **Tier-0 Secret** | Hanya server-to-server (`FileGatewayAdapter`) | **Dilarang keras** dicetak di log, stack trace, atau repositori Git; rotasi segera bila terjadi insiden upload abuse. |
| `BLOG_DATABASE_URL` | Environment variable (`BlogPrismaService`) | **Tier-0 Secret** | Hanya proses server | **Dilarang keras** dicetak di log; gunakan kredensial PostgreSQL dengan hak akses terbatas ke database `larisin_blogs` saja. |
| Client IP (`cf-connecting-ip`) | Redis key `ratelimit:api:*` (TTL 60s) | **Data Teknis Sementara** | Tidak disimpan di DB permanen | Ephemeral 60 detik di Redis untuk anti-DDoS; tidak ada retensi jangka panjang. |
| Konten Artikel, Kategori, Tag | Tabel `articles`, `blog_categories`, `blog_tags` | **Publik** (jika `PUBLISHED`) / **Internal** (jika `DRAFT` / `ARCHIVED`) | `DRAFT` & `ARCHIVED` terisolasi di `/admin/blog/*` | Waspadai kebocoran nama tag `DRAFT` pada `GET /blog/tags` (`BUG-04`). |

### 1.2 Aturan Redaksi Log & Error

- `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts:144-154`) secara otomatis menyembunyikan `stack` trace apabila `NODE_ENV === 'production'`, dan hanya mengembalikan `{ name: exception.name }`.
- `FileGatewayAdapter.handleError()` (`src/core/infrastructure/file-gateway/file-gateway.adapter.ts:287-294`) hanya mencatat `error.message` tanpa menyertakan header `Authorization`, sehingga `BLOG_FILE_GATEWAY_TOKEN` tidak bocor ke log standar.
- `attachQueryPerformanceLogger()` (`src/core/database/prisma-client.factory.ts:29-35`) mencetak `e.query` dan `e.params` saat *slow query* terdeteksi (`>= 150ms`). Pastikan tidak pernah menyimpan data rahasia atau PII sensitif di kolom database `larisin_blogs`.

## 2. Observabilitas, Connection Pool & SLI/SLO

### 2.1 Konfigurasi Database Pool & Slow Query

`BlogPrismaService` (`src/modules/blog/repository/blog-prisma.service.ts`) memakai PostgreSQL pool terisolasi via `createOptimizedPgPool()` (`src/core/database/database-pool.helper.ts`):

| Parameter Environment | Nilai Default (`.env.example`) | Fungsi Operasional |
| :--- | :--- | :--- |
| `DB_POOL_MAX_BLOG` | `2` | Batas maksimum koneksi simultan ke database `larisin_blogs` per instance monolith |
| `DB_POOL_MIN_DEFAULT` | `1` | Warm standby connection untuk menghindari latency TCP/TLS cold-start (~200 ms) |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` (30 detik) | Menutup koneksi idle melebihi batas minimum |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` (5 detik) | Batas waktu tunggu slot koneksi sebelum query gagal |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` (ms) | Ambang batas pencatatan `[SLOW QUERY - Blog]` di stdout/stderr (fallback internal `200` ms bila env kosong) |
| `DEBUG_QUERIES` | `false` | Mencetak seluruh query Prisma saat `NODE_ENV !== 'production'` |

### 2.2 Telemetry HTTP Headers & Slow Request Detection

`ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts:53-100`) dan `GlobalExceptionFilter` (`GlobalExceptionFilter.ts:128-133`) otomatis menyertakan observabilitas pada setiap respons REST HTTP:

- **`x-trace-id`**: Diambil dari request header `x-trace-id` atau `request.id` Fastify, lalu dikembalikan pada response header dan field `meta.requestId` untuk korelasi log lintas proxy/gateway.
- **`x-response-time`**: Durasi pemrosesan request dalam milidetik (`${durationMs}ms`), juga tercermin pada `meta.durationMs`.
- **`[SLOW REQUEST]` Alert Log**: Jika `durationMs >= 1000` ms, `ResponseInterceptor` mencetak peringatan ke `console.warn` lengkap dengan method, URL, durasi, dan `TraceID`.

> [!WARNING] Implementation Note
> **Ketiadaan Endpoint Health Check Khusus (`OPS-01`):**
> Saat ini `AppController` (`src/app.controller.ts`) hanya memiliki route root `GET /api/v1` yang mengembalikan teks statis dari `AppService.getHello()`. Belum tersedia endpoint liveness/readiness khusus (`/api/v1/health`) yang memverifikasi konektivitas `BlogPrismaService` (`SELECT 1`) maupun Redis. Untuk monitoring uptime sementara di load balancer, gunakan probe ringan `GET /api/v1/blog/categories` (tanpa query `@db.Text`) hingga endpoint readiness resmi diimplementasikan.

### 2.3 Target SLI / SLO Operasional `blog-module`

| Indikator (SLI) | Target SLO | Sumber Pengukuran | Eskalasi Alert |
| :--- | :--- | :--- | :--- |
| **Availability (Public Read API)** | ≥ 99,9% (bulanan) | Rasio respons non-5xx pada `/api/v1/blog/*` | Page on-call jika 5xx > 1% selama 5 menit |
| **Latency p95 (`GET /blog/articles/:slug`)** | ≤ 200 ms | Header `x-response-time` & log `[SLOW REQUEST]` | Warning jika p95 > 400 ms atau `[SLOW QUERY - Blog]` > 10/menit |
| **Latency p95 (`GET /blog/articles` list)** | ≤ 300 ms | Header `x-response-time` | Warning jika terjadi lonjakan payload (`limit` besar) |
| **DB Pool Saturation (`larisin_blogs`)** | < 80% (`< 2` koneksi aktif terus-menerus) | PostgreSQL `pg_stat_activity` (`datname = 'larisin_blogs'`) | Critical jika error `Connection terminated` / timeout > 5000 ms |
| **Media Upload Success Rate** | ≥ 99,0% | Status 2xx pada endpoint upload vs 5xx File Gateway | Warning jika timeout 60s (`FileGatewayAdapter`) meningkat |

## 3. Runbook Produksi (Incident Response)

### Runbook 1: Mitigasi Darurat Penyalahgunaan Upload Tanpa Otentikasi pada `BlogMediaController`

**Pemicu Insiden:** Lonjakan trafik `POST /api/v1/blogs/*/media/cover`, `POST /api/v1/blogs/*/media/inline`, atau `POST /api/v1/admin/blog/upload` dari IP tidak dikenal, atau lonjakan penggunaan storage File Gateway pada folder `blogs/`.

**Langkah Mitigasi Segera (< 5 Menit — Edge WAF Block):**

1. **Blokir di Cloudflare WAF (Custom Rule):** Buat rule prioritas tertinggi untuk memblokir request yang tidak membawa cookie sesi portal admin atau berasal dari luar allowlist IP/ASN kantor bila sedang dalam serangan aktif:
   - Expression: `(http.request.method eq "POST") and (http.request.uri.path contains "/api/v1/blogs/" or http.request.uri.path eq "/api/v1/admin/blog/upload") and not (http.cookie contains "lrs_b2b_")`
   - Action: **Block (403)**.
2. **Isolasi IP Penyerang:** Ambil IP sumber dari log `cf-connecting-ip` / `x-trace-id`, lalu tambahkan ke Cloudflare IP Access Rules (*Block*).
3. **Rotasi Kredensial `BLOG_FILE_GATEWAY_TOKEN`:**
   - Generate token baru di layanan File Gateway khusus scope direktori `blogs/`.
   - Cabut (*revoke*) token lama di File Gateway agar request yang masih antre langsung ditolak `401`.
   - Perbarui secret `BLOG_FILE_GATEWAY_TOKEN` di Secret Manager / `.env` server monolith dan lakukan *graceful restart* proses NestJS.
   - **Penting:** Pastikan `BLOG_FILE_GATEWAY_TOKEN` terisi valid (tidak kosong), agar `FileGatewayModule` tidak diam-diam fallback ke `CHAT_FILE_GATEWAY_TOKEN` atau `PRODUCT_FILE_GATEWAY_TOKEN`.
4. **Verifikasi Perbaikan Permanen:** Deploy hotfix `JwtAuthGuard` + `PermissionsGuard` + `uploadWithPolicy()` + `MediaUploadRateLimiter` sesuai [Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md).

### Runbook 2: Pembersihan Payload Stored XSS & File Yatim (*Orphaned Media*) di File Gateway

**Pemicu Insiden:** Ditemukan artikel mengandung tag berbahaya (`<script>`, `onerror=`, `javascript:` di `content` atau `thumbnailUrl`), atau file SVG/sampah hasil upload ilegal di folder `blogs/` pada File Gateway.

**Langkah Investigasi & Pembersihan:**

1. **Audit Database `larisin_blogs` (Read-Only):** Identifikasi artikel terdampak dengan query SQL berikut:

```sql
SELECT id, slug, status, "thumbnailUrl", "authorId", "updatedAt"
FROM articles
WHERE content ~* '(<script|onerror\s*=|onload\s*=|javascript:|<iframe|<svg)'
   OR "thumbnailUrl" ~* '^(javascript:|data:|vbscript:)';
```

2. **Karantina Cepat Artikel Terdampak:** Ubah status artikel yang terinfeksi ke `ARCHIVED` (atau `DRAFT`) agar langsung hilang dari endpoint publik `GET /api/v1/blog/articles*`:

```sql
UPDATE articles
SET status = 'ARCHIVED', "updatedAt" = NOW()
WHERE id IN ('<ARTICLE_ID_1>', '<ARTICLE_ID_2>');
```

3. **Invalidasi Cache Frontend:** Trigger *on-demand revalidation* Next.js (atau *Purge Cache by URL* di Cloudflare) untuk `/blog` dan `/blog/<slug>`.
4. **Hapus File Berbahaya / Yatim di File Gateway:**
   - Kumpulkan `file_id` dari log File Gateway pada rentang waktu insiden (terutama file `.svg` atau folder hasil path traversal di luar `blogs/<valid-id>/`).
   - Panggil API internal File Gateway `POST ${FILE_GATEWAY_BASE_URL}/files/batch-delete` dengan header `Authorization: Bearer ${BLOG_FILE_GATEWAY_TOKEN}` dan body `{ "file_ids": ["..."] }`.
5. **Audit Akun Editor:** Jika payload XSS berasal dari akun admin terautentikasi, segera cabut seluruh sesi aktif akun tersebut melalui modul `auth`/`user` dan rotasi password.

### Runbook 3: Backfill & Redaksi Email Admin yang Bocor di `articles.authorName`

**Pemicu Insiden:** Audit UU PDP atau pemindaian keamanan menemukan alamat email internal (`%@larisin.com` atau pola `*@*.*`) tersimpan pada kolom `articles.authorName`.

**Langkah Remediasi Database (Zero Downtime):**

1. **Identifikasi Baris Terdampak:**

```sql
SELECT id, slug, "authorId", "authorName", status
FROM articles
WHERE "authorName" LIKE '%@%';
```

2. **Backup Tabel Ringan (Sebelum Mutasi):**

```sql
CREATE TABLE articles_author_backup_20261124 AS
SELECT id, "authorId", "authorName"
FROM articles
WHERE "authorName" LIKE '%@%';
```

3. **Redaksi / Backfill `authorName`:** Ganti seluruh nilai berpola email dengan nama editorial generik yang aman (atau peta nama asli non-email dari `larisin_users` bila sudah disetujui pemilik data):

```sql
UPDATE articles
SET "authorName" = 'Tim Editorial Larisin',
    "updatedAt" = NOW()
WHERE "authorName" LIKE '%@%';
```

4. **Verifikasi Publik:**

```bash
curl -s "https://api-larisin.projectsdeddy.my.id/api/v1/blog/articles?limit=50" | grep -E "[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+"
```

Pastikan output kosong (tidak ada alamat email muncul di respons JSON publik), lalu purge cache CDN/ISR Next.js.

5. **Pencegahan Permanen:** Pastikan kode `BlogController.create()` telah diperbarui agar tidak pernah fallback ke `req.user?.email` (lihat [Resep 3 di Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)).

### Runbook 4: Mitigasi Lonjakan Payload `GET /blog/articles?limit=999999`

**Pemicu Insiden:** Latensi respons melonjak (`[SLOW REQUEST]` ≥ 1000 ms), memori Node.js meningkat drastis, atau koneksi `DB_POOL_MAX_BLOG=2` mengalami timeout karena scraper/penyerang mengirim `?limit=999999` atau `?page=-1` pada `GET /api/v1/blog/articles` atau `GET /api/v1/blog/tags`.

**Langkah Mitigasi Segera:**

1. **Verifikasi Koneksi PostgreSQL `larisin_blogs`:**

```sql
SELECT pid, state, now() - query_start AS duration, left(query, 120) AS query_snippet
FROM pg_stat_activity
WHERE datname = 'larisin_blogs'
ORDER BY duration DESC;
```

2. **Batasi Query Parameter di Cloudflare WAF (Mitigasi Instan Tanpa Deploy):**
   - Buat WAF Custom Rule untuk memblokir request dengan `limit` lebih dari 2 digit (`>= 100`) atau nilai negatif:
   - Expression: `(http.request.uri.path contains "/api/v1/blog/") and (http.request.uri.query matches "limit=([1-9][0-9]{2,}|0|-)" or http.request.uri.query matches "page=(0|-)")`
   - Action: **Block (400 / 403)**.
3. **Naikkan Sementara Pool Blog Jika Diperlukan:** Hanya jika kapasitas `max_connections` PostgreSQL masih longgar, tingkatkan `DB_POOL_MAX_BLOG` dari `2` ke `4` sementara sambil menyiapkan hotfix aplikasi.
4. **Terminasi Query Macet (Jika Pool Terkunci Total):**

```sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = 'larisin_blogs'
  AND state = 'active'
  AND now() - query_start > interval '10 seconds';
```

5. **Perbaikan Permanen:** Terapkan clamping `page`/`limit` dan proyeksi kolom tanpa `@db.Text content` pada `BlogService.findAllPublic()` (lihat [Resep 2 di Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)).

## Referensi Terkait

- [Katalog Izin & Matriks 17 Route](./permission-catalog.md)
- [Kontrol Keamanan & Backlog Audit P0–P3](./security-controls.md)
- [Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)
- [ERD & Kamus Data `blog-module`](../10-data-model/erd-and-data-dictionary.md)
- [Kunci Redis & Rate Limiting](../10-data-model/redis-keys.md)
