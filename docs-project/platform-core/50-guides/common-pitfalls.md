---
title: Common Pitfalls Platform Core (Bad vs Good)
module: platform-core
doc_type: how-to
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/app.exception.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/core/security/api-rate-limit.guard.ts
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
---

# Common Pitfalls Platform Core (Bad vs Good)

Daftar **12 kesalahan paling sering terjadi** pada lapisan `platform-core` di **Larisin Modular Monolith**, seluruhnya diverifikasi langsung dari pola kode nyata di repositori. Gunakan panduan *Bad vs Good* ini saat menulis fitur baru maupun saat melakukan *code review*.

---

## 1. Menduplikasi `UserPrismaService` di Beberapa Modul (5× Pool Leak)

**Masalah**: Mendaftarkan `UserPrismaService` di array `providers` pada `UserModule`, `AuthModule`, `AddressModule`, `RegionsModule`, dan `WishlistModule` menciptakan **5 instance `pg.Pool` terpisah** menuju database `larisin_users` (`5 × 3 = 15` koneksi max), membuat total monolith membuka **13 pool / 38 koneksi max**.

```ts
// BAD: Membuat pg.Pool baru di setiap modul yang membutuhkan UserPrismaService
@Module({
  providers: [AddressService, UserPrismaService],
})
export class AddressModule {}

// GOOD: Ekspor satu singleton UserPrismaService dari satu modul database dan impor
@Module({
  imports: [UserDatabaseModule],
  providers: [AddressService],
})
export class AddressModule {}
```

---

## 2. Menjalankan `seed-*.ts` Langsung Tanpa `--env-file=.env`

**Masalah**: Skrip seed di `scripts/seed/` menggunakan `process.env.<MOD>_DATABASE_URL` tanpa memuat `dotenv`. Menjalankan `npx tsx scripts/seed/seed-user.ts` langsung tanpa `--env-file=.env` akan diam-diam jatuh ke string fallback `localhost:5433` atau gagal di environment dengan kredensial berbeda.

```bash
# BAD: Variabel .env tidak dimuat ke process.env
npx tsx scripts/seed/seed-vendor.ts

# GOOD: Gunakan npm run seed (dengan filter) atau sertakan --env-file=.env
npm run seed -- vendor
npx tsx --env-file=.env scripts/seed/seed-vendor.ts
```

---

## 3. Menjalankan `push-schemas.mjs` di Produksi atau Memakai `--accept-data-loss` Sembarangan

**Aturan**: `scripts/push-schemas.mjs` telah diperbarui agar:
- Menolak berjalan secara otomatis bila `NODE_ENV === 'production'` (fail-fast `exit 1`).
- Otomatis memindai semua `src/prisma/*/schema.prisma` dan mengandalkan auto-resolver `prisma.config.ts` (`process.env` → fallback `.env`).
- **Tidak lagi memaksa `--accept-data-loss`** secara default (hanya aktif bila flag `--accept-data-loss` diberikan secara eksplisit) serta mengembalikan exit code `1` jika ada skema yang gagal.

```bash
# BAD: Memaksa push skema di produksi
NODE_ENV=production node scripts/push-schemas.mjs

# GOOD: Local dev (semua modul atau 1 modul tertentu)
node scripts/push-schemas.mjs --only=product-catalog
npx prisma db push --schema=src/prisma/product-catalog/schema.prisma

# GOOD: Staging / Produksi wajib menggunakan migrasi SQL terversi (otomatis membaca ORDER_DATABASE_URL dari process.env)
npx prisma migrate deploy --schema=src/prisma/order/schema.prisma
```

---

## 4. Melempar Raw `BadRequestException` NestJS Alih-Alih `AppException`

**Masalah**: `GlobalExceptionFilter.resolveErrorCode()` (`src/core/exceptions/GlobalExceptionFilter.ts:19-24`) memeriksa `payload.error` sebelum `payload.code`. Ketika Anda melempar `new BadRequestException('Stok habis')`, NestJS membentuk `{ statusCode: 400, message: 'Stok habis', error: 'Bad Request' }` sehingga klien menerima `error.code = "Bad Request"` yang merusak pemetaan kode error frontend.

```ts
// BAD: Menghasilkan error.code = "Bad Request" (bukan enum ErrorCode)
throw new BadRequestException('Stok produk tidak mencukupi');

// GOOD: Gunakan AppException + ErrorCode agar kontrak error konsisten
throw new BadRequestAppException(
  'Stok produk tidak mencukupi',
  ErrorCode.BAD_REQUEST,
  { availableStock: 0 },
);
```

---

## 5. Mengasumsikan Global `ApiRateLimitGuard` Membatasi Kuota Berdasarkan `userId`

**Masalah**: Karena `ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD` (`src/app.module.ts:47-50`), guard ini berjalan **sebelum** route-level `@UseGuards(JwtAuthGuard)`. Properti `request.user` selalu `undefined` sehingga key rate limit selalu memakai IP murni (`ratelimit:api:${tier}:ip:${clientIp}`).

```ts
// BAD: Mengira @RateLimitTier('mutation') akan memberi kuota terpisah per user di Wi-Fi kantor
@UseGuards(JwtAuthGuard)
@RateLimitTier('mutation')
@Post('bulk-action')
async bulkAction() { /* masih berbagi kuota IP yang sama */ }

// GOOD: Untuk endpoint berbiaya tinggi per-user (mis. upload media/OTP),
// terapkan limiter per-user setelah JwtAuthGuard (seperti MediaUploadRateLimiter.enforce(user.sub))
```

---

## 6. Memanggil `ScheduleModule.forRoot()` di Dalam Feature Module

**Masalah**: Saat ini `ScheduleModule.forRoot()` dipanggil dua kali di `ReviewModule` (`src/modules/review/review.module.ts:24`) dan `VendorModule` (`src/modules/vendor/vendor.module.ts:46`). Menambahkannya lagi di modul fitur baru memperbesar risiko registrasi scheduler ganda.

```ts
// BAD: Memanggil forRoot() di modul fitur
@Module({
  imports: [ScheduleModule.forRoot()],
})
export class AffiliateModule {}

// GOOD: Panggil ScheduleModule.forRoot() SATU kali di AppModule saja,
// lalu cukup gunakan @Cron(...) di service modul fitur
```

---

## 7. Melupakan Env `<MOD>_FILE_GATEWAY_TOKEN` (Silent Fallback ke Token Chat)

**Masalah**: Di `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25`, jika `tokenEnvKey` tidak ditemukan di `.env`, `FileGatewayModule.register()` diam-diam menggunakan `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN`. Akibatnya, file dari modul baru bisa terunggah menggunakan identitas/bucket milik modul Chat tanpa error startup!

```bash
# BAD: Mendaftarkan FileGatewayModule.register('AFFILIATE_FILE_GATEWAY_TOKEN') tanpa mengisi env-nya

# GOOD: Selalu daftarkan token unik per modul di .env.example & .env produksi,
# dan verifikasi tidak ada ketergantungan pada token milik modul lain
AFFILIATE_FILE_GATEWAY_TOKEN="unique-token-for-affiliate-module"
```

---

## 8. Memanggil Legacy `uploadImageFromRequest` / `uploadGenericFileFromRequest`

**Masalah**: Dua method legacy di `src/core/infrastructure/file-gateway/file-uploader.service.ts:160-245` tidak memeriksa magic-bytes file (rentan spoofing MIME dan SVG XSS), tidak memasang `limits` pada `req.file()`, tidak memvalidasi dimensi piksel, serta melempar raw `BadRequestException`.

```ts
// BAD: Tanpa verifikasi magic-bytes & tanpa stream size limit per policy
return this.fileUploader.uploadImageFromRequest(req, 'products/images');

// GOOD: Gunakan uploadWithPolicy() bersama MediaUploadRateLimiter
await this.uploadRateLimiter.enforce(user.sub);
return this.fileUploader.uploadWithPolicy(req, folder, policy);
```

---

## 9. Memasang `cors: { origin: true }` pada `@WebSocketGateway`

**Masalah**: `ChatGateway` (`src/modules/chat/gateway/chat.gateway.ts:26`) dan `PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts:22`) memasang `cors: { origin: true, credentials: true }`. Konfigurasi ini menimpa allowlist `allowedOrigins` di `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts:93-95,105-107`) sehingga membuka akses WebSocket dari origin sembarang di produksi.

```ts
// BAD: Menimpa kebijakan CORS allowlist terpusat di SocketIoAdapter
@WebSocketGateway({ cors: { origin: true, credentials: true } })

// GOOD: Serahkan konfigurasi CORS sepenuhnya ke SocketIoAdapter (hapus override cors wildcard)
@WebSocketGateway({ path: '/socket.io/', transports: ['polling', 'websocket'] })
```

---

## 10. Mengimpor `NotificationModule` Hanya untuk Mendapatkan `RedisService`

**Masalah**: Meskipun file fisik `redis.service.ts` saat ini berada di `src/modules/notification/service/redis.service.ts`, `RedisModule` sudah terdaftar secara `@Global()` di `src/app.module.ts:28`. Mengimpor `NotificationModule` ke modul lain hanya demi Redis akan menciptakan *circular dependency* (`forwardRef`) dan menggandakan kompleksitas dependensi.

```ts
// BAD: Mengimpor NotificationModule hanya agar bisa inject RedisService
@Module({
  imports: [NotificationModule],
})
export class MyFeatureModule {}

// GOOD: Cukup langsung inject RedisService (sudah tersedia global dari RedisModule)
constructor(private readonly redisService: RedisService) {}
```

---

## 11. Lupa Mengisi `JWT_SECRET` Karena `.env.example` Masih Menampilkan Kunci RSA

**Masalah**: `.env.example` (baris `54–55`) masih mencantumkan `JWT_PRIVATE_KEY` dan `JWT_PUBLIC_KEY` namun **tidak mencantumkan `JWT_SECRET`**. Sementara itu `AuthModule`, `JwtAuthGuard`, `OptionalJwtAuthGuard`, dan `SocketAuthService` seluruhnya memakai HS256 dengan `JWT_SECRET` — dan diam-diam jatuh ke hardcoded string `'larisin-default-jwt-secret-2026'` bila tidak diset!

```bash
# BAD: Hanya menyalin .env.example tanpa menambahkan JWT_SECRET di staging/produksi

# GOOD: Wajib set JWT_SECRET, JWT_REFRESH_SECRET, dan COOKIE_SECRET secara eksplisit (>= 32 char acak)
JWT_SECRET="replace-with-strong-random-32-byte-secret"
JWT_REFRESH_SECRET="replace-with-distinct-random-32-byte-secret"
COOKIE_SECRET="replace-with-distinct-cookie-secret-32-chars"
```

---

## 12. Menulis Cross-DB Seed ID Tanpa Konsistensi Zero-Padding (`prd_v1_001` vs `prd_v001_001`)

**Masalah**: `scripts/seed/seed-product.ts:1528` membentuk ID produk dengan mengambil `shp_vendor_001.replace('shp_vendor_', 'v')` → menghasilkan **`prd_v001_001`**. Namun `scripts/seed/seed-blog.ts:98` dan `scripts/seed/seed-review.ts:22` menuliskan **`prd_v1_001`** (tanpa nol di depan), sehingga produk tersemat di blog dan review tidak cocok dengan ID produk aktual di `larisin_products`.

```ts
// BAD: Format ID tanpa zero-padding tidak cocok dengan seed-product.ts
productId: 'prd_v1_001',

// GOOD: Ikuti konvensi exact ID yang dihasilkan seed-product.ts (3 digit vendor + 3 digit produk)
productId: 'prd_v001_001',
```

---

## Dokumen Terkait

- [Platform Security Controls & Tech Debt Backlog](../40-security/security-controls.md)
- [Junior Developer Onboarding](./junior-developer-onboarding.md)
- [Adding a New Monolith Module](./adding-a-new-monolith-module.md)
- [Testing & Scripts Reference](./testing-and-scripts-reference.md)
