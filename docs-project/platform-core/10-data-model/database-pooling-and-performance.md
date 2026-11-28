---
title: Database Connection Pooling & Optimasi Performa Modular Monolith
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/main.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/modules/review/repository/review-prisma.service.ts
  - src/modules/user/repository/user-prisma.service.ts
  - src/modules/order/repository/order-prisma.service.ts
  - src/modules/payment/repository/payment-prisma.service.ts
  - src/modules/vendor/repository/vendor-prisma.service.ts
  - src/modules/chat/repository/chat-prisma.service.ts
  - src/modules/notification/repository/notification-prisma.service.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/modules/address/address.module.ts
  - src/modules/auth/auth.module.ts
  - src/modules/regions/regions.module.ts
  - src/modules/user/user.module.ts
  - src/modules/wishlist/wishlist.module.ts
  - .env.example
---

# Database Connection Pooling & Optimasi Performa Modular Monolith

Dokumen ini merupakan spesifikasi teknis terverifikasi kode untuk manajemen *connection pool* PostgreSQL (`pg.Pool` + `@prisma/adapter-pg`), deteksi *slow query*, *graceful shutdown*, serta kalkulasi kapasitas *scaling* Cloud SQL / GCP pada **Larisin Monolith**.

---

## 1. Latar Belakang: Mengapa Asymmetric Pooling Dibutuhkan?

Larisin Monolith menggunakan pola **Database-per-Module** dengan **9 database PostgreSQL terpisah** (`larisin_users` hingga `larisin_chats`) di atas satu instance mesin PostgreSQL 16.

Tanpa konfigurasi batas koneksi eksplisit, driver `pg` memakai default `max: 10` per pool (`9 × 10 = 90` koneksi idle), yang langsung menghabiskan 90% slot default PostgreSQL (`max_connections = 100`) dan memicu error:

```text
FATAL: remaining connection slots are reserved for non-replication superuser connections
```

Solusinya adalah **Centralized Asymmetric Connection Pooling** di `src/core/database/`: setiap modul mendapatkan kuota koneksi proporsional terhadap beban bacanya (*high-traffic read* seperti katalog produk diberi kapasitas lebih besar daripada modul bertrafik rendah seperti blog).

---

## 2. Formula Resolusi Pool (`src/core/database/database-pool.helper.ts`)

Fungsi `createOptimizedPgPool()` (`database-pool.helper.ts:20-70`) menghitung ukuran pool setiap modul dengan urutan prioritas berikut:

```ts
// Normalisasi nama modul: misal 'product-catalog' → 'PRODUCT_CATALOG'
const normalizedKey = moduleName.toUpperCase().replace(/[^A-Z0-9]/g, '_');

// Prioritas batas MAX (baris 32–37):
// 1. process.env[`DB_POOL_MAX_${normalizedKey}`]
// 2. process.env.DB_POOL_MAX_DEFAULT
// 3. options.defaultMax (dari masing-masing *PrismaService)
// 4. Fallback keras: 2
const max = Number(envModuleMax || envDefaultMax || defaultMax || 2);

// Prioritas batas MIN / Warm Standby (baris 40–45):
// 1. process.env[`DB_POOL_MIN_${normalizedKey}`]
// 2. process.env.DB_POOL_MIN_DEFAULT
// 3. options.defaultMin
// 4. Fallback keras: 1 (dibatasi tidak melebihi max)
const min = Math.min(max, Number(envModuleMin ?? envDefaultMin ?? defaultMin ?? 1));

// Timeouts (baris 47–52):
const idleTimeoutMillis = Number(process.env.DB_POOL_IDLE_TIMEOUT_MS || 30000);
const connectionTimeoutMillis = Number(process.env.DB_POOL_CONNECTION_TIMEOUT_MS || 5000);
```

> [!NOTE] Mengapa `DB_POOL_MAX_DEFAULT` Mengalahkan `defaultMax` di Kode?
> Perhatikan urutan `||` pada baris 36: `envModuleMax || envDefaultMax || defaultMax || 2`. Jika `DB_POOL_MAX_DEFAULT=2` disetel di `.env`, maka seluruh modul yang **tidak** memiliki variabel `DB_POOL_MAX_<MODULE>` spesifik akan memakai `2` — **bukan** `defaultMax` yang ditulis di dalam `*PrismaService`. Oleh karena itu, `.env.example` menuliskan override eksplisit untuk kesembilan modul.

Selain itu, `createOptimizedPgPool()` memasang listener `pool.on('error', ...)` (`L62-L67`) agar gangguan soket idle PostgreSQL tidak menyebabkan *unhandled error event* yang menjatuhkan proses Node.js.

---

## 3. Matriks Asymmetric Pool 9 Database (Kode vs `.env.example`)

Tabel berikut membandingkan `defaultMax` aktual di masing-masing file `*PrismaService` terhadap nilai override di `.env.example`:

| # | Modul / Prisma Service | Variabel Env URL | Variabel Env Pool Max | Kode `defaultMax` | `.env.example` | Profil Beban |
|---:|---|---|---|---:|---:|---|
| 1 | `ProductPrismaService` | `PRODUCT_DATABASE_URL` | `DB_POOL_MAX_PRODUCT_CATALOG` | **6** (`min: 1`) | **6** (`min: 1`) | High-traffic read katalog B2C & filter |
| 2 | `ReviewPrismaService` | `REVIEW_DATABASE_URL` | `DB_POOL_MAX_REVIEW` | **5** | **2** | Baca ulasan & agregasi rating (di `.env.example` diturunkan ke 2) |
| 3 | `UserPrismaService` | `USER_DATABASE_URL` | `DB_POOL_MAX_USER` | **3** | **3** | Auth, profil, alamat, wilayah, wishlist |
| 4 | `OrderPrismaService` | `ORDER_DATABASE_URL` | `DB_POOL_MAX_ORDER` | **3** | **3** | Cart, checkout, state machine pesanan |
| 5 | `PaymentPrismaService` | `PAYMENT_DATABASE_URL` | `DB_POOL_MAX_PAYMENT` | **3** | **3** | Midtrans Snap, webhook, IRIS payout |
| 6 | `VendorPrismaService` | `VENDOR_DATABASE_URL` | `DB_POOL_MAX_VENDOR` | **3** | **3** | Dashboard B2B, toko, dompet, kurir |
| 7 | `ChatPrismaService` | `CHAT_DATABASE_URL` | `DB_POOL_MAX_CHAT` | **2** | **2** | Room & pesan transaksi real-time |
| 8 | `NotificationPrismaService` | `NOTIFICATION_DATABASE_URL` | `DB_POOL_MAX_NOTIFICATION` | **2** | **2** | Log notifikasi in-app & dispatch |
| 9 | `BlogPrismaService` | `BLOG_DATABASE_URL` | `DB_POOL_MAX_BLOG` | **2** | **2** | CMS artikel editorial & SEO |
| | **Total Teoretis (9 Pool)** | | | **29 maks** | **26 maks** | *(Lihat peringatan duplikasi di bawah!)* |

> [!WARNING] Implementation Note — 1. Duplikasi 5x `UserPrismaService` = 13 Pool Aktif (38 Maks Koneksi)!
> **Temuan Kritis Audit Kode**: `UserPrismaService` tidak dibagikan melalui satu `@Global()` atau `UserModule` export tunggal, melainkan didaftarkan ulang sebagai provider lokal di **5 modul berbeda**:
>
> 1. `src/modules/address/address.module.ts:10`
> 2. `src/modules/auth/auth.module.ts:48`
> 3. `src/modules/regions/regions.module.ts:10`
> 4. `src/modules/user/user.module.ts:26`
> 5. `src/modules/wishlist/wishlist.module.ts:16`
>
> Karena NestJS membuat instance terpisah untuk setiap modul yang mendaftarkan kelas di `providers`, saat aplikasi boot tercipta **5 instance `pg.Pool` terpisah ke `larisin_users`** (`5 × 3 = 15` koneksi maks), bukan 1 pool (`3` koneksi).
>
> **Total koneksi aktual per container (menggunakan `.env.example`)**:
> `15 (5× User) + 6 (Product) + 3 (Order) + 3 (Payment) + 3 (Vendor) + 2 (Chat) + 2 (Notification) + 2 (Blog) + 2 (Review)` = **13 instance `pg.Pool` aktif dengan total hingga 38 koneksi maks** (bukan 9 pool / 26 koneksi).
>
> **Rekomendasi Perbaikan**: Pindahkan `UserPrismaService` ke satu `UserDatabaseModule` (atau ekspor dari `UserModule` saja) dan hapus dari array `providers` pada `AddressModule`, `AuthModule`, `RegionsModule`, serta `WishlistModule`.

> [!WARNING] Implementation Note — 2. Koreksi Drift dari Dokumentasi Legacy
> Dokumentasi lama `docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` mengandung 3 nilai usang yang tidak lagi cocok dengan kode sumber aktual:
>
> 1. Kuota `ProductCatalog` di dokumen lama tertulis nilai lama `4`, padahal baik `product-prisma.service.ts:22` maupun `.env.example:27` memakai **`6`**.
> 2. `idleTimeoutMillis` di dokumen lama tertulis nilai usang `10000` ms (10 detik), padahal kode (`database-pool.helper.ts:48`) dan `.env.example:38` memakai **`30000` ms (30 detik)** agar koneksi hangat tidak terlalu cepat ditutup dan memicu handshake ulang.
> 3. `DB_SLOW_QUERY_THRESHOLD_MS` memiliki fallback **`200` ms** pada `prisma-client.factory.ts:22` (meskipun komentar JSDoc baris 10 menyebut 150 ms), sementara `.env.example:41` mengonfigurasi **`150` ms**.

---

## 4. Slow Query Profiler, Request Profiling & Graceful Shutdown

### 4.1 Slow Query Profiler (`prisma-client.factory.ts:13-43`)

`attachQueryPerformanceLogger()` menempel pada event `$on('query')` Prisma Client:

- Membaca ambang batas dari `DB_SLOW_QUERY_THRESHOLD_MS || options.slowQueryThresholdMs || 200`.
- Jika `duration >= threshold`, mencetak peringatan berwarna kuning/merah ke stdout:

```text
[SLOW QUERY - ProductCatalog] 182ms Target: postgres
Query: SELECT * FROM "Product" WHERE ...
Params: []
```

- Jika `DEBUG_QUERIES=true` dan `NODE_ENV !== 'production'`, seluruh query di bawah ambang batas juga dicetak (`[QUERY - <Module>]`).

### 4.2 Slow Request Profiling (`ResponseInterceptor.ts:88-100`)

Setiap respons HTTP non-streaming mendapatkan:

- Header HTTP `x-response-time: <durationMs>ms`
- Properti `meta.durationMs` di dalam amplop `ApiResponse<T>`
- Log peringatan otomatis jika durasi mencapai `>= 1000` ms:

```text
[SLOW REQUEST] GET /api/v1/products 1142ms (TraceID: req-42)
```

### 4.3 Graceful Shutdown (`src/main.ts:104` & `closePrismaAndPool`)

`src/main.ts:104` memanggil `app.enableShutdownHooks()`. Saat container menerima `SIGTERM` atau `SIGINT` (misalnya saat rolling update Cloud Run atau `docker compose down`), setiap `*PrismaService` memanggil `closePrismaAndPool(this, this.pool, moduleName)` (`prisma-client.factory.ts:49-77`) yang menjalankan `prisma.$disconnect()` dan `pool.end()` secara paralel melalui `Promise.allSettled()`, mencegah kebocoran soket TCP PostgreSQL.

---

## 5. Panduan Scaling Produksi (Cloud SQL / GCP)

### 5.1 Rumus Kapasitas Pool Produksi

Untuk menghitung batas aman `max` per pool di lingkungan produksi (Cloud SQL / Managed PostgreSQL):

```text
# Ideal (setelah duplikasi UserPrismaService diperbaiki → 9 pool per container):
Max Pool Rata-rata per Modul = (max_connections - 20% Buffer) / (Jumlah Container × 9)

# Realita Kode Saat Ini (sebelum duplikasi 5x UserPrismaService diperbaiki → 13 pool per container):
Total Koneksi per Container  = (5 × DB_POOL_MAX_USER) + Σ(8 modul lainnya)
Total Koneksi Cluster        = Total Koneksi per Container × Jumlah Container <= (max_connections × 0.8)
```

### 5.2 Contoh Kalkulasi Produksi

Misalkan server PostgreSQL memiliki `max_connections = 200`, buffer cadangan 20% = `40` koneksi (untuk migrasi, admin, DBeaver) → kapasitas aman = **160 koneksi**, dengan **2 container** NestJS (autoscaling):

- Batas aman per container: `160 / 2 = 80 koneksi`.
- Dengan kondisi kode saat ini (5× pool User):

```bash
DB_POOL_MAX_DEFAULT=5
DB_POOL_MAX_PRODUCT_CATALOG=10
DB_POOL_MAX_USER=4          # 5 instance × 4 = 20 koneksi
DB_POOL_MAX_ORDER=8
DB_POOL_MAX_PAYMENT=8
DB_POOL_MAX_VENDOR=6
DB_POOL_MAX_CHAT=5
DB_POOL_MAX_NOTIFICATION=5
DB_POOL_MAX_BLOG=4
DB_POOL_MAX_REVIEW=6
# Total per container = 20 + 10 + 8 + 8 + 6 + 5 + 5 + 4 + 6 = 72 koneksi (<= 80, AMAN)
```

### 5.3 Rekomendasi Konfigurasi `.env` Lokal / GCP Free Tier

```bash
DB_POOL_MAX_DEFAULT=2
DB_POOL_MIN_DEFAULT=1
DB_POOL_MAX_PRODUCT_CATALOG=6
DB_POOL_MIN_PRODUCT_CATALOG=1
DB_POOL_MAX_USER=3
DB_POOL_MAX_ORDER=3
DB_POOL_MAX_PAYMENT=3
DB_POOL_MAX_VENDOR=3
DB_POOL_MAX_CHAT=2
DB_POOL_MAX_NOTIFICATION=2
DB_POOL_MAX_BLOG=2
DB_POOL_MAX_REVIEW=2
DB_POOL_IDLE_TIMEOUT_MS=30000
DB_POOL_CONNECTION_TIMEOUT_MS=5000
DB_SLOW_QUERY_THRESHOLD_MS=150
DEBUG_QUERIES=false
```

---

## 6. Verifikasi & Benchmarking Lokal

Uji ketahanan concurrency lokal dengan `autocannon` (pastikan port sesuai `.env`, default `8010`):

```bash
npx autocannon -c 40 -d 15s http://localhost:8010/api/v1/products
```

Target verifikasi sehat:

- **p95 / p99 Latency**: `< 200 ms`
- **Non-2xx / Connection Errors**: `0%`
- **PostgreSQL `pg_stat_activity`**: Total koneksi aktif tidak pernah melampaui batas terhitung dan tidak ada koneksi *zombie* tersisa setelah proses dihentikan (`Ctrl+C`).

---

## Referensi Silang

- [ADR-0001: Modular Monolith & Asymmetric DB Pooling](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md)
- [Arsitektur Historis & Hasil Benchmark 2026](../99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md)
- [Runbook Penanganan Pool Exhaustion](../40-security/incident-response-and-operations.md)
