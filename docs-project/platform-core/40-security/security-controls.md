---
title: Platform Security Controls dan Tech Debt Backlog (P0–P3)
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/auth/auth.module.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/review/review.module.ts
  - src/modules/vendor/vendor.module.ts
  - scripts/push-schemas.mjs
  - scripts/seed/seed-product.ts
  - scripts/seed/seed-blog.ts
  - scripts/seed/seed-review.ts
  - .env.example
  - package.json
---

# Platform Security Controls dan Tech Debt Backlog (P0–P3)

Dokumen ini merangkum seluruh kontrol keamanan lintas modul (*cross-cutting security controls*) yang aktif pada lapisan `platform-core` di **Larisin Modular Monolith**, sekaligus mendokumentasikan secara jujur **12 temuan utang teknis keamanan dan arsitektur (P0–P3)** yang terverifikasi langsung pada kode sumber saat ini.

---

## 1. Kontrol Keamanan OWASP Lintas Modul yang Aktif

| Area Kontrol | Implementasi Kode Aktual | Cakupan Perlindungan |
| :--- | :--- | :--- |
| **Otorisasi Hibrida & Portal Segregation** | `src/core/guards/permissions.guard.ts` + `src/core/auth/portal-policy.ts` | Memisahkan secara tegas peran internal platform (`SUPER_ADMIN`, `ADMIN`, `CS`, `MARKETING`, dll.) dari rute Seller Center bertipe `isTenantSpecific`, serta mengevaluasi izin global maupun izin per toko (`tenant_permissions[shopId]`). Rincian katalog izin lengkap tersedia di [Katalog Permission User Module](../../user-module/40-security/permission-catalog.md). |
| **Proteksi SSRF / XSS pada URL Media** | `src/core/validators/safe-storage-url.validator.ts` (`@IsSafeStorageUrl()`) | Menolak skema berbahaya (`javascript:`, `vbscript:`, `data:`, `file:`), mencegah *path traversal* (`..`) pada prefiks relatif (`/files/`, `/uploads/`, `/storage/`), dan membatasi URL absolut `http/https` hanya ke origin penyimpanan terpercaya (`ALLOWED_STORAGE_ORIGINS`, `FILE_GATEWAY_*`, `CDN_URL`, MinIO lokal, `cdn.larisin.com`, `cdn.projectsdeddy.my.id`). |
| **Audit Trail Aktivitas Toko** | `src/core/audit/shop-audit.publisher.ts` (`ShopAuditPublisher`) | Menghitung diff state `before`/`after` melalui `computeDiff()` dan memancarkan event non-blocking `vendor.activity.logged` untuk kategori `PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `SHOP`, dan `FINANCE`. |
| **Cookie Signing & Isolasi Sesi** | `@fastify/cookie` (`src/main.ts:32-34`) | Mengaktifkan parsing dan penandatanganan cookie HTTP-only pada Fastify menggunakan `process.env.COOKIE_SECRET` (dengan fallback string dev — lihat temuan P1 #5). |
| **Validasi & Stripping Payload DTO** | `ValidationPipe({ whitelist: true, transform: true })` (`src/main.ts:97`) | Secara otomatis membuang properti tak dikenal dari body/query DTO dan melakukan transformasi tipe sebelum masuk ke handler controller. |
| **CORS HTTP Terkendali** | `app.enableCors(...)` (`src/main.ts:38-95`) | Membatasi origin HTTP pada daftar allowlist gabungan `defaultCorsOrigins` (localhost `3000/3001/4000-4002`) dan variabel env (`CORS_ORIGINS`, `FRONTEND_URL`, `STOREFRONT_URL`, `SITE_URL`, `B2B_FRONTEND_URL`, `SELLER_CENTER_URL`) dengan `credentials: true` serta `exposedHeaders` lengkap (`Retry-After`, `X-RateLimit-*`, `X-Trace-Id`, `X-Request-ID`). |
| **Upload Stream & Magic-Bytes Verification** | `FileUploaderService.uploadWithPolicy()` (`src/core/infrastructure/file-gateway/file-uploader.service.ts:33-155`) | Membatasi ukuran stream di level Fastify Multipart, memeriksa magic-bytes aktual buffer (menolak spoofing MIME dan payload `<svg>` XSS), memvalidasi dimensi piksel gambar, dan menyaring nama file. |
| **Global Distributed Rate Limiting** | `ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) + `MediaUploadRateLimiter` | Menahan brute-force, scraping, dan flood unggah media menggunakan Redis dengan fallback FIFO terbatas. Lihat detail lengkap di [Rate Limiting & Cyber Defense](./rate-limiting-and-cyber-defense.md). |

---

## 2. Alur Evaluasi Otorisasi & Portal Segregation (`PermissionsGuard`)

`PermissionsGuard` membaca metadata `@RequirePermissions(...)` dan menjalankan evaluasi berurutan untuk setiap requirement:

1. **Portal Segregation**: Jika `isTenantSpecific === true` dan `isPlatformAdminOrStaff(effectiveRole, user.global_permissions)` bernilai `true`, akses langsung ditolak (`return false`).
2. **Tenant Scope Check**: Jika `isTenantSpecific === true` dan `shopId` ditemukan di `params.shopId`, `body.shopId`, atau header `x-shop-id`, izin hanya diperiksa pada `tenant_permissions[shopId]` (termasuk wildcard `${domain}:manage` atau `shop:manage`).
3. **Super Admin Bypass**: Jika `isSuperAdminRole(effectiveRole)` (`SUPER_ADMIN` atau `ADMIN`), akses diizinkan.
4. **Global Permission Check**: Memeriksa kecocokan persis di `user.global_permissions` atau super-permission `${domain}:manage` / `${domain}:manage_all`.
5. **Fallback Tenant Scan (BERMASALAH — lihat Temuan P0 #2)**: Memindai `Object.values(tenantPermissions)` untuk melihat apakah user memiliki izin tersebut di toko mana pun.

---

## 3. Verifikasi `SafeStorageUrl` dan Audit Publisher

### Penggunaan `@IsSafeStorageUrl()`

Setiap DTO yang menyimpan referensi media dari hasil unggah terpisah (*decoupled upload*) wajib mendekorasi properti URL dengan `@IsSafeStorageUrl()` (dengan `allowUuid: false` secara default agar UUID `fileId` mentah tidak pernah tersimpan ke kolom URL):

```ts
import { IsOptional, IsString } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class UpdateProfileMediaDto {
  @IsOptional()
  @IsString()
  @IsSafeStorageUrl()
  profileImage?: string;
}
```

### Penggunaan `ShopAuditPublisher`

Setiap mutasi penting pada ruang lingkup toko (harga produk, status pesanan, promosi, staf, penarikan dana) harus memanggil `shopAuditPublisher.emit(...)` dengan `computeDiff(before, after, watchedKeys)` agar hanya field yang benar-benar berubah yang tersimpan di log audit.

---

## 4. Backlog Keamanan dan Tech Debt Platform Core (P0–P3)

> [!WARNING] Implementation Note
> Seluruh **12 temuan** di bawah ini terverifikasi langsung pada kode sumber `larisin-monolith` per `2026-11-28`. Tim engineering wajib menjadikannya acuan prioritas perbaikan sebelum rilis produksi berskala besar.

| # | Prioritas | Temuan & Lokasi Kode (`file:line`) | Dampak Keamanan / Operasional | Remediasi Konkret |
| :-: | :-: | :--- | :--- | :--- |
| **1** | **P0** | **WebSocket CORS Wildcard Override** — `src/core/adapters/socket-io.adapter.ts:93-95,105-107`, `src/modules/chat/gateway/chat.gateway.ts:25-26`, `src/modules/payment/controller/payment.gateway.ts:21-22` | Kedua gateway mendeklarasikan `cors: { origin: true, credentials: true }`. Pada `SocketIoAdapter`, kondisi `(options?.cors as any)?.origin === true` di baris 94 dan spread `...options.cors` di baris 105-107 menimpa validator `allowedOrigins`, sehingga **seluruh domain eksternal dapat membuka koneksi Socket.IO dengan kredensial cookie di produksi** (Cross-Site WebSocket Hijacking). | Hapus properti `cors: { origin: true, ... }` dari `ChatGateway` dan `PaymentGateway`, hapus bypass `origin === '*'` / `origin === true` dan `...options.cors` override di `SocketIoAdapter`, serta pastikan hanya `allowedOrigins` yang diizinkan pada `NODE_ENV=production`. |
| **2** | **P0** | **`PermissionsGuard` Step 5 Cross-Scope Escalation** — `src/core/guards/permissions.guard.ts:108-110` | Pada Step 5, `Object.values(tenantPermissions).some(...)` dieksekusi meskipun `isTenantSpecific` bernilai `false` (endpoint global admin) atau ketika `isTenantSpecific: true` namun `shopId` tidak dikirim. Akibatnya, seorang `Vendor Owner` yang memiliki izin tenant (mis. `promotion:manage` atau `report:read`) pada tokonya sendiri berpotensi melewati pengecekan izin pada endpoint global yang memakai nama izin sama! | Hapus fallback lintas-toko di baris `108-110` untuk endpoint non-tenant (`!isTenantSpecific`), dan wajibkan `return false` (fail-closed) bila `isTenantSpecific === true` tetapi `shopId` tidak ditemukan di request. |
| **3** | **P1** | **`ApiRateLimitGuard` Execution Order (IP-Only Keying)** — `src/app.module.ts:47-50`, `src/core/security/api-rate-limit.guard.ts:180-186` | Karena terdaftar sebagai global `APP_GUARD`, guard selalu berjalan **sebelum** route-level `JwtAuthGuard`. Properti `request.user` selalu `undefined`, sehingga keying per-user (`u:${userId}:${ip}`) menjadi dead code dan seluruh trafik jatuh ke key IP murni (`ip:${clientIp}`), merugikan pengguna di balik NAT/Wi-Fi bersama. | Pertahankan global `ApiRateLimitGuard` sebagai perisai pre-auth berbasis IP, lalu ekstrak token/session secara ringan (atau tambahkan interceptor/guard pasca-auth untuk rute terautentikasi) agar pengguna terverifikasi mendapat kuota per-user terpisah. |
| **4** | **P1** | **Absennya `@fastify/helmet`, `@fastify/compress`, dan `forbidNonWhitelisted`** — `src/main.ts:20-97`, `package.json:23-61` | Server Fastify tidak mengirim header keamanan standar (`X-Content-Type-Options`, `X-Frame-Options`, `Strict-Transport-Security`, `Referrer-Policy`), tidak mengompresi payload JSON besar (`gzip`/`brotli`), dan `ValidationPipe` (`src/main.ts:97`) hanya memakai `whitelist: true` tanpa `forbidNonWhitelisted: true` sehingga properti asing dibuang diam-diam tanpa audit error `400`. | Pasang `@fastify/helmet` dan `@fastify/compress` di `bootstrap()`, serta evaluasi pengaktifan `forbidNonWhitelisted: true` secara bertahap per endpoint DTO setelah memastikan frontend tidak mengirim field usang. |
| **5** | **P1** | **`.env.example` Menghilangkan `JWT_SECRET` + Hardcoded Fallback Secrets** — `.env.example:53-58`, `src/main.ts:33`, `src/modules/auth/auth.module.ts:30-31`, `src/modules/auth/jwt-auth.guard.ts:47-48`, `src/modules/auth/optional-jwt-auth.guard.ts:48-49`, `src/modules/auth/session/socket-auth.service.ts:73-74` | `.env.example` masih mencantumkan `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` peninggalan era RS256 dan tidak mencantumkan `JWT_SECRET`. Sementara itu, kode produksi memakai HS256 dengan fallback hardcoded `'larisin-default-jwt-secret-2026'` dan `'larisin-cookie-secret-2026'`. Jika `JWT_SECRET` lupa diset di produksi, siapapun yang membaca repo dapat memalsukan token `SUPER_ADMIN`! | Tambahkan `JWT_SECRET` ke `.env.example`, hapus placeholder RSA yang menyesatkan, dan terapkan validasi *fail-fast* pada saat startup (`NODE_ENV=production`) agar aplikasi menolak menyala bila `JWT_SECRET`, `JWT_REFRESH_SECRET`, atau `COOKIE_SECRET` kosong/default. |
| **6** | **P1** | **Silent Token Fallback di `FileGatewayModule` & Legacy Unsafe Upload Methods** — `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25`, `src/core/infrastructure/file-gateway/file-uploader.service.ts:160-245` | Jika env token spesifik modul kosong, `FileGatewayModule.register()` diam-diam fallback ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN` (melanggar prinsip *least privilege* lintas bucket/service). Selain itu, method legacy `uploadImageFromRequest()` dan `uploadGenericFileFromRequest()` tidak melakukan pengecekan magic-bytes, tidak membatasi stream di level `req.file({ limits })`, dan memakai raw `BadRequestException`. | Hapus fallback silang ke `CHAT_FILE_GATEWAY_TOKEN`/`PRODUCT_FILE_GATEWAY_TOKEN` (fail-fast jika `tokenEnvKey` kosong), dan migrasikan seluruh pemanggil legacy ke `uploadWithPolicy()` lalu tandai method lama `@deprecated` untuk dihapus. |
| **7** | **P1** | **5× Duplikasi Instance `UserPrismaService` (`13` Pool / `38` Max Conn)** — `src/modules/user/user.module.ts:26`, `src/modules/auth/auth.module.ts:48`, `src/modules/address/address.module.ts:10`, `src/modules/regions/regions.module.ts:10`, `src/modules/wishlist/wishlist.module.ts:16` | Kelima modul mendaftarkan `UserPrismaService` langsung di array `providers` masing-masing tanpa mengimpor singleton dari `UserModule`. Hasilnya tercipta **5 `pg.Pool` terpisah** menuju `larisin_users` (`5 × 3 = 15` koneksi max), membuat total monolith membuka **13 pool / 38 koneksi max** (dengan `.env.example`) padahal target desainnya 9 pool / 26 koneksi max. | Ekspor `UserPrismaService` dari sebuah `UserDatabaseModule` (atau `UserModule`) tunggal dan ganti seluruh pendaftaran ulang di `AuthModule`, `AddressModule`, `RegionsModule`, serta `WishlistModule` dengan `imports`. |
| **8** | **P2** | **Penempatan `RedisService` di Dalam `NotificationModule` & Unhandled Subscriber Errors** — `src/core/infrastructure/redis/redis.module.ts:2`, `src/modules/notification/service/redis.service.ts:21-26` | File `redis.service.ts` masih bermukim di dalam folder domain `src/modules/notification/service/` meskipun di-export secara global oleh `RedisModule` di `src/core/`. Selain itu, listener `.on('error', ...)` hanya dipasang pada `this.client` (baris 24), sedangkan `this.subscriber` (baris 22) tidak memiliki error handler sehingga error koneksi pub/sub dapat memicu `Unhandled 'error' event` yang menjatuhkan proses Node.js. | Pindahkan `RedisService` ke `src/core/infrastructure/redis/redis.service.ts`, tambahkan `this.subscriber.on('error', ...)`, dan gunakan `quit()` saat graceful shutdown. |
| **9** | **P2** | **Duplikasi `ScheduleModule.forRoot()` di Dua Modul Fitur** — `src/modules/review/review.module.ts:24`, `src/modules/vendor/vendor.module.ts:46` | `ScheduleModule.forRoot()` dipanggil dua kali di dalam feature module (`ReviewModule` dan `VendorModule`), bukan sekali di `AppModule`. Pola ini berisiko mendaftarkan scheduler registry ganda atau memicu eksekusi cron tak terduga saat refaktor modul. | Pindahkan `ScheduleModule.forRoot()` satu kali saja ke `AppModule` (`src/app.module.ts`) dan hapus dari `ReviewModule` serta `VendorModule`. |
| **10** | **P2** | **Nol Workflow CI, Absennya Script `"test"`, dan Dual Lockfiles** — `package.json:9-22`, root repo (`pnpm-lock.yaml` + `package-lock.json`, tanpa `.github/workflows/`) | Tidak ada pipeline CI otomatis untuk menjalankan `typecheck`, `lint`, atau unit test sebelum merge; `package.json` tidak memiliki script `"test"` untuk menjalankan 5 file `.spec.ts` (`node:test`); dan keberadaan dua lockfile (`pnpm-lock.yaml` sekaligus `package-lock.json`) berisiko menimbulkan drift versi dependensi antar developer. | Tambahkan script `"test"` di `package.json`, hapus salah satu lockfile (standarisasi satu package manager), dan tambahkan GitHub Actions workflow (`typecheck` + `lint` + `test` + `build`). |
| **11** | **P2** | **Ketidakcocokan Cross-DB Seed ID & `push-schemas.mjs` Destruktif** — `scripts/seed/seed-product.ts:1528`, `scripts/seed/seed-blog.ts:98`, `scripts/seed/seed-review.ts:22`, `scripts/push-schemas.mjs:38,44-46` | `seed-product.ts` membuat ID berformat zero-padded (`prd_v001_001` dari `shp_vendor_001`), sedangkan `seed-blog.ts` dan `seed-review.ts` mereferensikan format tanpa nol (`prd_v1_001`, `prd_v5_001`), memutus relasi cross-DB pada data seed lokal. Selain itu, `scripts/push-schemas.mjs` selalu memaksa flag `--accept-data-loss` dan menelan error (`catch` tanpa `process.exit(1)`), sehingga kegagalan push skema tetap keluar dengan exit code `0`. | Samakan format ID produk seed di `seed-blog.ts` dan `seed-review.ts` ke pola `prd_v001_001`, tambahkan guard `NODE_ENV !== 'production'` dan propagate exit code non-zero di `push-schemas.mjs`, serta gunakan `prisma migrate deploy` di staging/produksi. |
| **12** | **P3** | **Presedensi `payload.error` di `GlobalExceptionFilter` & Drift Port `8000` vs `8010`** — `src/core/exceptions/GlobalExceptionFilter.ts:19-24`, `src/main.ts:106`, `.env.example:4` | `resolveErrorCode()` memeriksa `payload.error` sebelum `payload.code`. Ketika developer melempar exception bawaan NestJS (mis. `new BadRequestException('...')`), NestJS mengisi `{ error: 'Bad Request' }` sehingga `error.code` menjadi string `'Bad Request'` alih-alih `'VALIDATION_ERROR'`/`'BAD_REQUEST'`. Di sisi lain, `src/main.ts` menggunakan port default `8000`, sedangkan `.env.example` menyetel `PORT=8010`. | Balik prioritas di `resolveErrorCode()` agar `payload.code` dicek sebelum `payload.error`, dan standarisasi default `PORT` antara `src/main.ts`, `.env.example`, dan konfigurasi frontend. |

---

## Dokumen Terkait

- [Rate Limiting & Cyber Defense](./rate-limiting-and-cyber-defense.md)
- [Incident Response & Operations Runbook](./incident-response-and-operations.md)
- [Common Pitfalls (Bad vs Good)](../50-guides/common-pitfalls.md)
- [Katalog Permission User Module](../../user-module/40-security/permission-catalog.md)
