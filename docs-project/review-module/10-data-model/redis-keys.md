---
title: Kamus Redis Keys & Status Caching Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/service/review.service.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
---

# Kamus Redis Keys & Status Caching Review Module

Dokumen ini meluruskan seluruh klaim caching Redis di dokumentasi lama dan mencatat secara jujur key Redis apa saja yang benar-benar aktif saat permintaan masuk ke `ReviewModule`.

> [!IMPORTANT]
> **Realita Kode Aktual: 0 Key Redis Langsung di `ReviewModule`**
> Dokumentasi lama mengklaim `ReviewModule` menyimpan cache pada key `product:rating:{productId}`, `reviews:{productId}:...`, dan `review:eligibility:{userId}` dengan TTL 5–10 menit. **Seluruh cache Redis tersebut sengaja dihapus saat migrasi ke Modular Monolith** (tercatat di [Histori Migrasi Monolith](../99-history/2026-monolith-migration-review-service.md)). Di kode sumber `src/modules/review/` saat ini, `RedisService` **tidak di-inject sama sekali**.

---

## 1. Inventaris Key Redis yang Memengaruhi `ReviewModule` (Code-Verified)

Satu-satunya komponen yang menyentuh Redis untuk endpoint `review-module` adalah guard rate-limiting global **`ApiRateLimitGuard`** (`APP_GUARD` di `src/app.module.ts`):

| Key Pattern | Pemilik | Tipe | TTL Aktual | Rute yang Dicakup | Limit Default |
|---|---|---|---|---|---|
| `ratelimit:api:mutation:ip:{clientIp}` | `ApiRateLimitGuard` (Shared) | Counter / Window | **60 detik** (`API_RATE_LIMIT_WINDOW_SEC`) | Seluruh `POST`, `PATCH`, `PUT`, `DELETE` pada `/api/v1/reviews*` dan `/api/v1/admin/reviews*` | **90 req / 60s** (`API_RATE_LIMIT_MUTATION_MAX`) |
| `ratelimit:api:public_read:ip:{clientIp}` | `ApiRateLimitGuard` (Shared) | Counter / Window | **60 detik** (`API_RATE_LIMIT_WINDOW_SEC`) | Seluruh `GET` pada `/api/v1/reviews*` dan `/api/v1/admin/reviews*` | **240 req / 60s** (`API_RATE_LIMIT_PUBLIC_READ_MAX`) |

> [!NOTE]
> Karena `ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD`, guard ini dieksekusi **sebelum** route-level `JwtAuthGuard`. Akibatnya, `request.user` belum terisi saat pemeriksaan rate limit sehingga identitas key memakai **`ip:{clientIp}`** (bukan `user:{userId}`).

---

## 2. Dampak Operasional dari Ketiadaan Cache & Distributed Lock

Karena `ReviewModule` tidak memakai Redis secara langsung, terdapat **3 konsekuensi operasional** yang wajib diketahui oleh tim Engineering dan SRE:

1. **Tekanan Query N+1 pada `GET /api/v1/reviews`**:
   - Setiap request publik `GET /api/v1/reviews?productId=...` langsung menembak PostgreSQL `larisin_reviews` dan kemudian memanggil `this.userContract.getUser(r.userId)` secara paralel untuk **setiap baris ulasan** terhadap database `larisin_users` (yang hanya memiliki pool kecil `DB_POOL_MAX_USER=3`).
   - Tanpa batas atas `limit` di `ReviewController` dan tanpa cache Redis, satu serangan `?limit=500` dapat langsung memicu kejenuhan koneksi (`pool exhaustion`) di `larisin_users`.
2. **Ketiadaan `MediaUploadRateLimiter` di Rute Media Ulasan**:
   - Meskipun `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` menyediakan `MediaUploadRateLimiter` (batas ketat **15 req/menit/user**), `ReviewMediaController` **tidak menyuntikkan atau memanggilnya**. Unggah foto/video ulasan saat ini hanya dibatasi oleh tier `mutation` (90 req/menit per IP).
3. **Ketiadaan Distributed Cron Lock pada `ReviewScheduler`**:
   - Ketiga `@Cron` job (`sendReviewReminders`, `cleanupExpiredVideoSessions`, `markExpiredEligibilities`) berjalan tanpa Redis lock (`SET NX EX`). Pada deployment lebih dari 1 instance/replika monolith, ketiga cron akan tereksekusi secara paralel di setiap replika.

---

## 3. Rencana Pola Key Redis yang Direkomendasikan (Backlog Optimasi)

Ketika tim memutuskan mengaktifkan kembali akselerasi cache dan penguncian terdistribusi di masa depan, ikuti konvensi penamaan key standar Larisin berikut:

| Rencana Key Pattern | Tujuan | TTL Disarankan | Strategi Invalidasi |
|---|---|---|---|
| `review:agg:{productId}` | Cache `ProductRatingAggregate` untuk halaman detail produk | `300s` (5 menit) | Hapus eksplisit setelah commit transaksi `recalculateProductAggregate()` |
| `review:list:{productId}:p{page}:l{limit}:s{sort}:r{rating}:m{media}` | Cache respons halaman 1 daftar ulasan produk populer | `120s` (2 menit) | Hapus via versi generasi `review:ver:{productId}` saat ada ulasan/edit/moderasi baru |
| `lock:cron:review:{jobName}` | Distributed mutex (`SET key 1 EX 300 NX`) untuk mencegah eksekusi ganda `ReviewScheduler` di multi-replika | `300s` | Otomatis kedaluwarsa atau dihapus di blok `finally` |

---

## 4. Perintah Diagnostik `redis-cli` (Rate Limiter)

```bash
# Memeriksa sisa jendela rate-limit untuk IP tertentu pada tier mutation / public_read
redis-cli TTL "ratelimit:api:mutation:ip:<clientIp>"
redis-cli GET "ratelimit:api:mutation:ip:<clientIp>"

# Memindai key rate-limit aktif tanpa memblokir Redis (jangan gunakan KEYS *)
redis-cli --scan --pattern "ratelimit:api:*" | head -n 30
```
