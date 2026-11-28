---
title: Glosarium Rekayasa Platform Core
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/auth/portal-policy.ts
  - src/core/ws/ws-ack.ts
  - docker-entrypoint.sh
---

# Glosarium Rekayasa Platform Core

Glosarium ini mendefinisikan istilah-istilah arsitektur, infrastruktur, keamanan, dan operasional yang digunakan lintas seluruh modul pada **Larisin Monolith**. Disusun khusus agar *junior developer* hingga *architect* memiliki kosakata yang seragam.

---

## A — D

| Istilah | Definisi dalam Konteks Larisin Monolith |
|---|---|
| **`ApiResponse<T>` Envelope** | Amplop JSON standar yang dihasilkan `ResponseInterceptor` untuk setiap respons HTTP sukses: `{ success, statusCode, message, data, error, meta: { timestamp, path, requestId, durationMs } }`. |
| **Asymmetric DB Pooling** | Strategi alokasi kuota koneksi `pg.Pool` yang berbeda-beda tiap modul sesuai profil beban kerja (mis. `ProductCatalog` mendapat `max=6` sedangkan `Blog` cukup `max=2`), diatur melalui `createOptimizedPgPool()` di `src/core/database/database-pool.helper.ts`. |
| **`AUTO_MIGRATE` / `AUTO_SEED`** | Flag environment pada `docker-entrypoint.sh` untuk menjalankan `prisma db push --accept-data-loss` (9 skema) dan `npx tsx scripts/seed/run-all.ts` secara otomatis saat container `app` boot. Default di `docker-compose.yml`: `AUTO_MIGRATE=true`, `AUTO_SEED=false`. |
| **Blameless Post-Mortem** | Proses analisis pasca-insiden produksi yang berfokus pada kegagalan sistem, proses, dan *guardrail* — bukan menyalahkan individu — untuk menghasilkan *action items* pencegahan berulang. |
| **Bounded Context** | Batas kewenangan domain yang jelas milik satu modul (mis. `OrderModule` hanya mengelola pesanan, bukan stok produk atau saldo dompet vendor). |
| **Bounded FIFO In-Memory Fallback** | Penyimpanan sementara berbasis `Map` dengan batas kapasitas maksimum (`20.000` key di `ApiRateLimitGuard`, `10.000` key di `MediaUploadRateLimiter`) yang menggusur entri tertua secara FIFO (tanpa pernah memanggil `.clear()`) ketika Redis tidak tersedia, agar proteksi tidak pernah *fail-open*. |
| **Chunked Multipart Video Upload** | Mekanisme pemecahan berkas video berukuran `> 10 MB` (hingga batas `50 MB`) menjadi potongan `5 MB` per bagian melalui 4 endpoint multipart File Gateway (`initiate`, `part`, `complete`, `abort`) di `FileUploaderService`. |
| **Database-per-Module** | Pola isolasi data di mana setiap modul domain memiliki skema Prisma, klien `@prisma/client-<module>`, dan database PostgreSQL tersendiri (`larisin_users` s.d. `larisin_chats`) sehingga *cross-database JOIN* dicegah secara fisik. |
| **Decompression Bomb Guard** | Pemeriksaan dimensi piksel gambar (`parseImageDimensions`) langsung dari header biner (`PNG IHDR`, `JPEG SOF`, `WEBP VP8/VP8L/VP8X`) sebelum diteruskan ke storage, menolak gambar melebihi `4096x4096 px`. |
| **Diátaxis Framework** | Kerangka organisasi dokumentasi yang memisahkan empat jenis tulisan: *Explanation* (`00-overview/`, `20-business-flows/`), *Reference* (`10-data-model/`, `30-api-reference/`, `40-security/`), *How-To* (`50-guides/`, `60-frontend-integration/`), serta *ADR/History* (`90-decisions/`, `99-history/`). |

---

## E — M

| Istilah | Definisi dalam Konteks Larisin Monolith |
|---|---|
| **`ErrorCode` (51 Kode)** | Enum terpusat di `src/core/exceptions/error-codes.ts` yang menjadi kontrak kode error mesin-terbaca (*machine-readable*) antara backend dan seluruh klien B2C/B2B/Mobile. |
| **External File Gateway (MinIO)** | Layanan eksternal manajemen object storage MinIO (`FILE_GATEWAY_BASE_URL=http://127.0.0.1:8001/api/v1`) yang menangani penyimpanan fisik, optimasi gambar WebP, dan penggabungan part video; diakses monolith melalui `FileGatewayAdapter` dengan Bearer token per modul. |
| **Fail-Closed vs Fail-Open** | Kebijakan keamanan saat dependensi gagal. Larisin menerapkan **fail-closed** pada rate limiter (jatuh ke in-memory fallback, bukan membiarkan traffic tak terbatas) dan IRIS simulation di production. |
| **FastifyAdapter (`trustProxy`)** | Adaptor HTTP berkinerja tinggi di `src/main.ts` dengan `trustProxy: true` agar `request.ip` membaca IP klien asli di balik reverse proxy (Nginx/Cloudflare) secara aman. |
| **Graceful Shutdown** | Penutupan aplikasi secara tertib melalui `app.enableShutdownHooks()` saat menerima `SIGTERM`/`SIGINT`, memanggil `onModuleDestroy()` dan `closePrismaAndPool()` agar tidak ada soket `pg.Pool` bocor atau transaksi terputus mendadak. |
| **Idempotent Seeding** | Prinsip penulisan skrip seed menggunakan `prisma.<model>.upsert()` sehingga menjalankan `npm run seed` berulang kali menghasilkan keadaan database identik tanpa duplikasi. |
| **In-Process Contract (`*_CONTRACT`)** | Pola *Dependency Inversion* di NestJS tempat modul penyedia mengekspor interface + Symbol token (mis. `ORDER_CONTRACT`, `PRODUCT_CONTRACT`) agar modul lain bisa memanggil layanan lintas-domain tanpa mengimpor `PrismaService` langsung. |
| **Magic-Byte Verification** | Verifikasi keaslian tipe berkas dengan membaca byte awal biner (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `RIFF..WEBP`, `ftypavif`, `%PDF-`) di `verifyFileMagicBytes()`, mencegah pemalsuan ekstensi atau MIME header. |
| **Modular Monolith** | Arsitektur satu proses/deployment yang dibagi menjadi modul-modul terisolasi dengan database, kontrak, dan event masing-masing, siap diekstrak menjadi microservice bila skala membutuhkannya. |

---

## P — Z

| Istilah | Definisi dalam Konteks Larisin Monolith |
|---|---|
| **Polyglot Detection** | Validasi di `verifyFileMagicBytes()` (`media-upload.policy.ts:204-213`) yang menolak berkas apabila header/ekstensi menyatakan PDF tetapi biner sebenarnya gambar (atau sebaliknya), mencegah serangan *polyglot file*. |
| **Portal Segregation (`portal-policy.ts`)** | Pemisahan tegas antara akun **Platform Admin/Staff** vs **Customer/Vendor** (mis. `blockPlatformStaff: true` melarang admin platform mengunggah dokumen onboarding toko melalui `POST /api/v1/media/upload/:context`). |
| **`Retry-After` (RFC 9110)** | Header HTTP standar yang wajib dikirim pada respons `429 Too Many Requests` oleh `ApiRateLimitGuard` dan `GlobalExceptionFilter` untuk memberi tahu klien berapa detik harus menunggu sebelum mencoba ulang. |
| **Safe Storage URL Validator** | Decorator `class-validator` (`src/core/validators/safe-storage-url.validator.ts`) yang memvalidasi agar URL media yang dikirim klien ke payload JSON hanya berasal dari host storage/CDN terpercaya (anti-SSRF & anti-XSS `javascript:`). |
| **Slow Query Profiler** | Listener event `$on('query')` di `attachQueryPerformanceLogger()` yang mencatat query SQL melebihi ambang batas (`DB_SLOW_QUERY_THRESHOLD_MS`: `.env.example` = `150` ms, fallback kode = `200` ms). |
| **Slow Request Alert** | Peringatan otomatis `[SLOW REQUEST]` di `ResponseInterceptor` jika total waktu eksekusi endpoint HTTP mencapai `>= 1000` ms. |
| **Stateless Media Upload** | Pola unggah berkas 2 tahap: klien mengunggah file biner terlebih dahulu ke `POST /api/v1/media/upload/:context` untuk memperoleh `public_url`, lalu mengirimkan `public_url` tersebut dalam payload JSON ke endpoint bisnis (profil/KYC/toko). |
| **Three-Layer Rate Limiting** | Strategi pertahanan berlapis terhadap DDoS & abuse: Layer 1 Edge/Reverse Proxy (Cloudflare/Nginx), Layer 2 Global `ApiRateLimitGuard` (4 tier HTTP), dan Layer 3 Domain-Specific Limiters (`MediaUploadRateLimiter`, OTP cooldown, Login lockout). |
| **Warm Standby Connections (`min`)** | Jumlah minimum koneksi `pg.Pool` (`DB_POOL_MIN_DEFAULT=1`) yang dijaga tetap terbuka untuk menghilangkan latensi *TCP/TLS cold-start handshake* (~200 ms). |
| **`WsAck<T>` Envelope** | Format balasan callback acknowledgement WebSocket terstandarisasi di `src/core/ws/ws-ack.ts`: `{ success: true, data }` atau `{ success: false, error: { code, message, details? } }`. |
| **Zero-Pollution Principle** | Kebijakan bahwa database transaksional (`payments`, `chats`, `notifications`, serta pesanan/cart) dibiarkan bersih saat seeding agar pengujian checkout & webhook Midtrans Sandbox berjalan otentik dari awal. |

---

## Referensi Silang

- [Arsitektur Modular Monolith](./architecture.md)
- [Standar API & 51 ErrorCode](../30-api-reference/README.md)
- [Rate Limiting & Cyber Defense](../40-security/rate-limiting-and-cyber-defense.md)
