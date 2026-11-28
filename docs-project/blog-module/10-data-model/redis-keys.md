---
title: Kamus Redis Keys & Status Caching Blog Module
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/service/blog.service.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
---

# Kamus Redis Keys & Status Caching Blog Module

Dokumen ini mencatat secara transparan status penggunaan Redis pada `BlogModule` serta key Redis milik middleware keamanan global yang berlaku pada 17 rute blog.

> [!IMPORTANT]
> **Realita Kode Aktual: 0 Key Redis Langsung di `BlogModule`**
> `BlogModule` **tidak** menyuntikkan `RedisService` sama sekali. Tidak ada cache respons artikel, tidak ada cache tag/kategori, dan tidak ada deduplikasi *view counter* (`PATCH /api/v1/blog/articles/:slug/views`) di lapisan Redis backend. Strategi performa baca publik saat ini bertumpu pada **Next.js Server-First ISR (`revalidate = 60`)** di sisi frontend B2C dan Cloudflare CDN.

---

## 1. Inventaris Key Redis yang Memengaruhi `BlogModule` (Code-Verified)

Satu-satunya komponen yang membaca dan menulis Redis untuk endpoint `blog-module` adalah guard rate-limiting global **`ApiRateLimitGuard`** (`APP_GUARD` di `src/app.module.ts`):

| Key Pattern | Pemilik | Tipe | TTL Aktual | Rute yang Dicakup | Limit Default |
|---|---|---|---|---|---|
| `ratelimit:api:public_read:ip:{clientIp}` | `ApiRateLimitGuard` (Shared) | Counter / Window | **60 detik** (`API_RATE_LIMIT_WINDOW_SEC`) | Seluruh `GET` pada `/api/v1/blog/*` dan `/api/v1/admin/blog/*` | **240 req / 60s** (`API_RATE_LIMIT_PUBLIC_READ_MAX`) |
| `ratelimit:api:mutation:ip:{clientIp}` | `ApiRateLimitGuard` (Shared) | Counter / Window | **60 detik** (`API_RATE_LIMIT_WINDOW_SEC`) | Seluruh `POST`, `PUT`, `PATCH`, `DELETE` — termasuk `PATCH /api/v1/blog/articles/:slug/views` dan 3 rute `BlogMediaController` | **90 req / 60s** (`API_RATE_LIMIT_MUTATION_MAX`) |

> [!NOTE]
> Karena `ApiRateLimitGuard` berjalan sebagai global `APP_GUARD` sebelum route-level `JwtAuthGuard`, `request.user` belum terisi sehingga identitas key umumnya berbasis IP (`ip:{clientIp}`). Selain itu, apabila Redis tidak tersedia, `ApiRateLimitGuard` memiliki fallback *in-memory bounded FIFO*.

---

## 2. Dampak Operasional dari Ketiadaan Redis di `BlogModule`

1. **Amplifikasi Tulis & Inflasi `viewCount`**:
   - Setiap klik atau refresh pada `PATCH /api/v1/blog/articles/:slug/views` mengeksekusi **2 kueri database** (`findFirst` + `update` increment) secara langsung terhadap pool kecil `larisin_blogs` (`DB_POOL_MAX_BLOG=2`), memungkinkan hingga 90 penulisan/menit per IP tanpa deduplikasi jendela waktu.
2. **Ketiadaan `MediaUploadRateLimiter` di `BlogMediaController`**:
   - Key `ratelimit:media-upload:{userId}` (batas ketat 15 req/menit/user dari `MediaUploadRateLimiter`) **tidak dipasang** pada 3 endpoint `BlogMediaController`. Dikombinasikan dengan absennya `JwtAuthGuard` (temuan P0), satu IP tanpa login dapat mengirim hingga 90 unggahan berkas (maks. 50 MB) per menit.
3. **Beban Baca Langsung Saat Cache ISR Miss**:
   - Jika terjadi lonjakan traffic acak (mis. parameter `?search=` unik yang melewati cache ISR/CDN), setiap permintaan langsung menyentuh PostgreSQL `larisin_blogs` (pool max `2`) dan menarik kolom `@db.Text content` penuh.

---

## 3. Rencana Pola Key Redis yang Direkomendasikan (Backlog Optimasi)

| Rencana Key Pattern | Tujuan | TTL Disarankan | Strategi Invalidasi |
|---|---|---|---|
| `blog:views:dedup:{slug}:{clientIp}` | Mencegah inflasi `viewCount` (`SET key 1 EX 1800 NX`) sebelum menyentuh PostgreSQL | `1800s` (30 menit) | Otomatis kedaluwarsa |
| `blog:featured:{limit}` | Cache artikel unggulan untuk beranda Storefront & Mobile RN | `120s` (2 menit) | Hapus eksplisit saat `create`, `update`, atau `delete` artikel |
| `blog:taxonomy:categories` & `blog:taxonomy:tags:{limit}` | Cache daftar kategori dan tag populer | `300s` (5 menit) | Hapus saat kategori/artikel berubah |
| `ratelimit:media-upload:{userId}` | Aktifkan `MediaUploadRateLimiter` setelah `JwtAuthGuard` dipasang di `BlogMediaController` | `60s` | Sliding/fixed window (maks. 15 req/menit/user) |

---

## 4. Perintah Diagnostik `redis-cli`

```bash
# Memeriksa sisa jendela rate-limit global untuk IP tertentu
redis-cli TTL "ratelimit:api:public_read:ip:<clientIp>"
redis-cli GET "ratelimit:api:mutation:ip:<clientIp>"

# Memindai key rate-limit aktif secara aman tanpa memblokir Redis
redis-cli --scan --pattern "ratelimit:api:*" | head -n 30
```
