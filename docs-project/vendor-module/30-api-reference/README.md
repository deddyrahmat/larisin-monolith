---
title: Panduan Standar & Indeks Referensi API Vendor Module
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/utils/pagination.ts
  - src/core/guards/permissions.guard.ts
  - src/modules/vendor/vendor.module.ts
---

# Referensi API Vendor Module (Larisin Monolith)

Dokumen ini merupakan panduan standar kontrak HTTP/REST untuk seluruh **57 endpoint** yang dimiliki **Vendor Module** (Registrasi & Profil Toko, KYC/Verifikasi, Kurir Toko, Stok Produk, Unggah Media Toko, Staf & Peran Kustom, Audit Trail & Ekspor, Dompet Penjual & Ledger, Penarikan Dana & Approval Admin, serta Rekening Bank), ditambah **1 endpoint kanonik bersama** pada `MediaController` untuk unggah media onboarding, serta kontrak internal antar-modul (*In-Process Contracts*), *Domain Events*, dan *Cron Schedulers*.

Seluruh spesifikasi dalam direktori `30-api-reference/` diverifikasi langsung terhadap kode sumber aktif pada NestJS 12 (Fastify Adapter), Prisma 7 (`@prisma/adapter-pg`, output `@prisma/client-vendor`), TypeScript 6, dan Redis.

---

## Ringkasan Base URL & Konfigurasi Transport

- **Base URL Lokal (`.env.example`)**: `http://localhost:8010/api/v1` (fallback bawaan di `src/main.ts` adalah `PORT=8000` apabila variabel lingkungan `PORT` tidak disetel).
- **Global Prefix**: `/api/v1` (disetel melalui `app.setGlobalPrefix('api/v1')` pada `src/main.ts`).
- **Format Request**: `application/json`, kecuali endpoint unggah media yang menggunakan `multipart/form-data` (batas gateway Fastify 50 MB di `src/main.ts`, lalu dibatasi ketat 2 MB atau 5 MB per konteks di `MediaUploadPolicy`).
- **Global Validation Pipe**: `new ValidationPipe({ whitelist: true, transform: true })`. Properti yang tidak terdeklarasi di DTO otomatis dihapus (*stripped*), dan tipe primitif query/param otomatis ditransformasi.
- **Database Pool**: PostgreSQL `VENDOR_DATABASE_URL` (`larisin_vendors?schema=public`), `DB_POOL_MAX_VENDOR=3`, `DB_SLOW_QUERY_THRESHOLD_MS=150`.
- **Trust Proxy & Cookies**: `FastifyAdapter({ trustProxy: true })` aktif untuk resolusi IP klien yang akurat, dan `@fastify/cookie` aktif (digunakan pada aktivasi undangan staf untuk menulis cookie sesi `b2b-portal`).
- **Strict Portal Segregation**: Akun Admin/Staf Platform (`isPlatformAdminOrStaff`) secara tegas diblokir (`403 Forbidden`) dari membuka toko, melihat status onboarding, mengakses endpoint tenant toko, mengunggah media onboarding, atau menerima undangan staf toko.

---

## Indeks Dokumen API Reference

| No | Dokumen | Cakupan Endpoint / Kontrak | Jumlah Endpoint |
| :--- | :--- | :--- | :--- |
| 1 | [Toko, Onboarding, Kurir & Stok (`shops-and-onboarding.md`)](./shops-and-onboarding.md) | `VendorController` (12), `AdminVendorController` (1), `ProductStockController` (1). Registrasi toko idempotent, status onboarding, KYC, profil publik & pembaruan toko, approval/verifikasi admin, kurir, dan pengecekan stok aktif. | 14 |
| 2 | [Media Onboarding & Toko (`vendor-media.md`)](./vendor-media.md) | `VendorMediaController` (2) + `MediaController` kanonik bersama (4 konteks onboarding: `ktp`, `npwp`, `logo`, `banner`). Pipeline validasi magic-bytes, dimensi 4096x4096px, audit PII, dan rate limit 15 req/menit/user. | 2 (+1 bersama) |
| 3 | [Staf, Peran Kustom & Audit Trail (`staff-roles-and-audit.md`)](./staff-roles-and-audit.md) | `VendorStaffController` (17). Konteks sesi toko (`/vendors/me/context`), undangan staf (verify, activate + cookie `b2b-portal`, accept, resend, revoke), CRUD Custom Role, manajemen anggota staf, riwayat audit log, dan ekspor binary XLSX/CSV. | 17 |
| 4 | [Dompet Penjual & Ledger (`wallet-and-ledger.md`)](./wallet-and-ledger.md) | `WalletController` (3 handler / 6 URL termasuk alias `shop/`). Detail dompet, ringkasan saldo (`bufferBalance: Rp 600.000`, `withdrawableBalance`, tier `BASIC`/`VERIFIED`), dan mutasi ledger terpaginasi. | 3 (6 URL) |
| 5 | [Penarikan Dana & Admin Withdrawal (`withdrawals-and-admin.md`)](./withdrawals-and-admin.md) | `WithdrawalController` (7), `AdminWithdrawalController` (4). Kirim OTP penarikan, pengajuan withdrawal 4 lapis (OTP, tiket tunggal, buffer Rp 600.000, anti-smurfing Rp 10 juta/hari, biaya IRIS Rp 5.000), pembatalan, dan approval/batch/reject admin. | 11 |
| 6 | [Rekening Bank & Admin Bank (`bank-accounts-and-admin.md`)](./bank-accounts-and-admin.md) | `BankAccountController` (7), `AdminBankAccountController` (3). Pendaftaran rekening (maks 3), verifikasi OTP & freeze period 48 jam (0 jam non-prod), set primary, nonaktifkan, change logs, serta endpoint admin (dengan catatan keamanan). | 10 |
| 7 | [Katalog Kode Error (`error-codes.md`)](./error-codes.md) | Katalog lengkap seluruh `error.code` dari `VendorModule`, `OtpService`, `FileUploaderService`, `PermissionsGuard`, `ApiRateLimitGuard`, beserta contoh JSON envelope dan rekomendasi aksi UI. | Referensi |
| 8 | [Kontrak Internal, Event & Cron (`internal-contract-and-events.md`)](./internal-contract-and-events.md) | 5 method `IVendorContract` (`VENDOR_CONTRACT`), `ShopAuditPublisher`, `VendorStaffService`, external contracts (`USER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`), 16 emitted events, 6 listened events, dan 2 cron jobs. | Kontrak & Event |

Total handler REST pada `VendorModule`: **57 endpoint** (60 pola URL termasuk 3 alias `/wallets/shop/:shopId*`), ditambah **1 endpoint bersama** pada `MediaController` (`POST /api/v1/media/upload/:context`).

---

## Standar Header Request & Response

### Request Headers yang Didukung CORS (`src/main.ts`)

| Header | Wajib? | Fungsi di Vendor Module |
| :--- | :--- | :--- |
| `Authorization` | Ya (kecuali endpoint publik) | `Bearer <access_token>` JWT (alternatifnya dibaca dari cookie `HttpOnly` oleh `JwtAuthGuard`). |
| `Content-Type` | Ya (untuk body) | `application/json` untuk JSON payload, atau `multipart/form-data` untuk unggah media. |
| `X-Shop-Id` | Kondisional | Fallback identifikasi tenant di `PermissionsGuard.extractShopId()` jika `shopId` tidak tersedia pada `params.shopId` atau `body.shopId`. |
| `Idempotency-Key` | Opsional | Digunakan oleh `POST /api/v1/vendors/register` untuk deduplikasi pembuatan toko selama 24 jam di Redis (`idem:vendor-register:{ownerId}:{key}`). |
| `X-Client-App` | Opsional | Identifikasi konteks portal (`b2b-portal`, `b2c-storefront`, `admin-panel`) untuk kebijakan sesi & cookie. |
| `X-Trace-Id` / `X-Request-ID` | Opsional | Korelasi trace terdistribusi. Jika `x-trace-id` dikirim klien, `ResponseInterceptor` & `GlobalExceptionFilter` mengembalikannya pada `meta.requestId` dan response header `x-trace-id`. |

### Response Headers yang Diekspos (`exposedHeaders`)

| Header | Pengirim | Keterangan |
| :--- | :--- | :--- |
| `x-trace-id` | `ResponseInterceptor` & `GlobalExceptionFilter` | ID pelacakan permintaan untuk korelasi log backend. |
| `x-response-time` | `ResponseInterceptor` | Durasi eksekusi handler dalam milidetik (contoh: `12ms`). Request `>= 1000ms` dicatat sebagai `[SLOW REQUEST]`. |
| `X-RateLimit-Limit` | `ApiRateLimitGuard` | Kuota maksimum permintaan per jendela waktu (default 60 detik). |
| `X-RateLimit-Remaining` | `ApiRateLimitGuard` | Sisa kuota permintaan pada jendela saat ini. |
| `X-RateLimit-Reset` | `ApiRateLimitGuard` | Unix timestamp (detik) kapan kuota direset. |
| `Retry-After` | `ApiRateLimitGuard` & `GlobalExceptionFilter` | Detik tunggu wajib saat terjadi HTTP `429 Too Many Requests` (standar RFC 9110). |

---

## Standar Response Envelope

Seluruh endpoint REST HTTP dibungkus otomatis oleh `ResponseInterceptor` (respons sukses) dan `GlobalExceptionFilter` (respons error), **kecuali** respons file binary (`StreamableFile` / `Buffer`) dan SSE.

### Envelope Sukses Standar (`ResponseInterceptor`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "shp_clx9k2a100001",
    "name": "Toko Berkah Elektronik"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:15:30.123Z",
    "path": "/api/v1/vendors/shp_clx9k2a100001",
    "requestId": "req-9a41f0b2",
    "durationMs": 12
  }
}
```

### Variasi Envelope Penting di Vendor Module

1. **Objek dengan properti `summary` di level root**: Apabila service mengembalikan `{ data, meta, summary }` (contohnya `GET /api/v1/admin/shops`), `ResponseInterceptor` secara eksplisit menyertakan field `summary` pada level root respons:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [],
  "summary": {
    "pendingReview": 4,
    "activeVerified": 21,
    "suspended": 2,
    "total": 30
  },
  "error": null,
  "meta": {
    "total": 30,
    "page": 1,
    "limit": 20,
    "totalPages": 2,
    "timestamp": "2026-11-24T08:15:30.123Z",
    "path": "/api/v1/admin/shops?page=1&limit=20",
    "requestId": "req-9a41f0b3",
    "durationMs": 18
  }
}
```

2. **Handler yang mengembalikan `{ message, data }` atau `{ success, message, data }`**: Nilai `message` dari handler menimpa default `"Success"`, sedangkan `data` ditempatkan langsung pada `data` tanpa pembungkusan ganda.
3. **Handler yang mengembalikan objek tanpa kunci `data` (contoh `{ message, invitation }` atau `{ items, total, page, limit, totalPages }`)**: Seluruh objek tersebut ditempatkan ke dalam `data`, dan `message` di root tetap `"Success"`. Perhatikan perbedaan bentuk ini pada endpoint `VendorStaffController` (menggunakan `data.items`) vs `WalletController` / `AdminVendorController` (menggunakan `data: [...]` + `meta.{total,page,limit,totalPages}`).
4. **Bypass untuk Binary File (`StreamableFile`)**: Endpoint `GET /api/v1/vendors/:shopId/activity-logs/export` mengembalikan `StreamableFile` berisi buffer XLSX atau CSV. `ResponseInterceptor` mendeteksi `data instanceof StreamableFile` dan **melewati pembungkusan JSON**, sehingga klien menerima stream file mentah dengan header `Content-Type` dan `Content-Disposition: attachment; filename="..."`.

### Envelope Error (`GlobalExceptionFilter`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Minimal penarikan dana adalah Rp 100.000 per transaksi.",
  "data": null,
  "error": {
    "code": "BAD_REQUEST",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T08:16:10.456Z",
    "path": "/api/v1/wallets/withdrawals",
    "requestId": "req-9a41f0b9"
  }
}
```

Aturan penting pada `GlobalExceptionFilter`:

- Jika `AppException` dilempar dengan `ErrorCode`, nilai `error.code` berasal dari `payload.code`.
- Jika `ValidationPipe` menolak DTO, statusnya `400`, `message` menggabungkan seluruh pesan error dengan koma (`, `), dan `error.code` adalah `"Bad Request"` (karena payload bawaan NestJS `BadRequestException` memiliki properti `error: "Bad Request"`, yang dicek lebih dulu oleh `resolveErrorCode()` sebelum fallback `VALIDATION_ERROR`).
- Jika raw NestJS `HttpException('pesan', HttpStatus.CONFLICT)` dilempar (misalnya pada `ProductStockController`), `errorResponse` berupa string sehingga `resolveErrorCode()` jatuh ke pemetaan status HTTP (`"CONFLICT"`).
- Pada `NODE_ENV=production`, stack trace tidak pernah diekspos untuk unhandled error.

---

## Kebijakan Rate Limiting

Vendor Module dilindungi oleh dua lapisan rate limiter terdistribusi berbasis Redis (dengan fallback bounded FIFO in-memory agar tidak pernah *fail-open* saat Redis restart):

### 1. Global Tiered Rate Limiter (`ApiRateLimitGuard`)

Klasifikasi tier dilakukan otomatis oleh `classifyApiRateLimitTier(method, url)` (window default `API_RATE_LIMIT_WINDOW_SEC=60` detik, kunci Redis `ratelimit:api:{tier}:ip:{clientIp}` atau `ratelimit:api:{tier}:u:{userId}:{clientIp}`):

| Tier | Batas Default / Menit | Env Override | Endpoint Vendor Module yang Tercakup |
| :--- | :--- | :--- | :--- |
| `transactional_write` | **30 req/menit** | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` dengan path mengandung `/vendors/register` atau `/withdrawals` (termasuk `/wallets/withdrawals*` dan `/admin/withdrawals*`). |
| `mutation` | **90 req/menit** | `API_RATE_LIMIT_MUTATION_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` lainnya di Vendor Module (update toko, KYC, kurir, media, staf, peran kustom, rekening bank, stok produk). |
| `public_read` | **240 req/menit** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Semua `GET` di Vendor Module (profil publik, onboarding, konteks staf, wallet, riwayat transaksi, audit log, listing admin). |

### 2. Per-User Media Upload Rate Limiter (`MediaUploadRateLimiter`)

Selain `ApiRateLimitGuard` (tier `mutation`), seluruh endpoint unggah media (`POST /api/v1/media/upload/:context`, `POST /api/v1/vendors/onboarding/media/:kind`, dan `POST /api/v1/vendors/:shopId/media/:kind`) juga menegakkan limiter khusus per pengguna:

- **Batas**: **15 unggahan / 60 detik / user** (`UPLOAD_RATE_LIMIT_MAX = 15`, `UPLOAD_RATE_LIMIT_WINDOW_SEC = 60`).
- **Kunci Redis**: `ratelimit:media-upload:{userId}`.
- **Error saat melebihi batas**: HTTP `429 Too Many Requests`, `error.code = "RATE_LIMIT_EXCEEDED"`, header `Retry-After` otomatis dilampirkan.

---

## Standar Paginasi

Vendor Module memiliki dua format paginasi yang berjalan di kode produksi (keduanya didokumentasikan jujur sesuai implementasi masing-masing controller):

1. **Format Standar `createPaginationMeta` (di dalam `meta`)** — Digunakan oleh `GET /api/v1/admin/shops`, `GET /api/v1/wallets/:shopId/transactions`, `GET /api/v1/wallets/withdrawals/shop/:shopId`, dan `GET /api/v1/admin/withdrawals`:
   - `data`: array item hasil query.
   - `meta`: `{ total, page, limit, totalPages, timestamp, path, requestId, durationMs }`.
   - Query params: `page` (default `1`, min `1`), `limit` (default `20`, min `1`, max `100`).

2. **Format Nested `items` (di dalam `data`)** — Digunakan oleh `GET /api/v1/vendors/:shopId/staff` dan `GET /api/v1/vendors/:shopId/activity-logs`:
   - `data`: `{ items: [...], total, page, limit, totalPages }`.
   - `meta`: `{ timestamp, path, requestId, durationMs }`.

---

## Master Indeks Seluruh 57 Endpoint Vendor Module

| # | Method | Path (`/api/v1/...`) | Controller | Auth / Permission | Dokumen |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/vendors/register` | `VendorController` | JWT (non-Admin) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 2 | `GET` | `/vendors/me/onboarding` | `VendorController` | JWT (non-Admin) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 3 | `GET` | `/vendors/me` | `VendorController` | JWT (non-Admin) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 4 | `POST` | `/vendors/me/verification` | `VendorController` | JWT (Owner) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 5 | `GET` | `/vendors/:shopId` | `VendorController` | Publik | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 6 | `PATCH` | `/vendors/:shopId` | `VendorController` | JWT + Ownership + `shop:update` (Tenant) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 7 | `PUT` | `/vendors/:shopId/approve` | `VendorController` | JWT + `vendor:approve` | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 8 | `PUT` | `/vendors/:shopId/verify` | `VendorController` | JWT + `vendor:verify` | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 9 | `DELETE` | `/vendors/:shopId` | `VendorController` | JWT + `vendor:delete` | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 10 | `GET` | `/vendors/:shopId/couriers` | `VendorController` | Publik | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 11 | `POST` | `/vendors/:shopId/couriers` | `VendorController` | JWT + Ownership + `shop:courier:manage` (Tenant) | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 12 | `GET` | `/vendors/:shopId/couriers/active` | `VendorController` | Publik | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 13 | `GET` | `/admin/shops` | `AdminVendorController` | JWT + `vendor:read` | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 14 | `POST` | `/vendor/products/:productId/stock` | `ProductStockController` | JWT | [shops-and-onboarding.md](./shops-and-onboarding.md) |
| 15 | `POST` | `/vendors/onboarding/media/:kind` | `VendorMediaController` | JWT (non-Admin) + Upload 15/m | [vendor-media.md](./vendor-media.md) |
| 16 | `POST` | `/vendors/:shopId/media/:kind` | `VendorMediaController` | JWT + Ownership + Upload 15/m | [vendor-media.md](./vendor-media.md) |
| * | `POST` | `/media/upload/:context` (kanonik bersama) | `MediaController` | JWT (non-Admin utk vendor) + Upload 15/m | [vendor-media.md](./vendor-media.md) |
| 17 | `GET` | `/vendors/me/context` | `VendorStaffController` | JWT (non-Admin) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 18 | `GET` | `/vendors/staff/invitations/verify` | `VendorStaffController` | Publik | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 19 | `POST` | `/vendors/staff/invitations/activate` | `VendorStaffController` | Publik (set cookie `b2b-portal`) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 20 | `POST` | `/vendors/staff/invitations/accept` | `VendorStaffController` | JWT (non-Admin) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 21 | `GET` | `/vendors/:shopId/roles` | `VendorStaffController` | JWT + `shop:read` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 22 | `POST` | `/vendors/:shopId/roles` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 23 | `PATCH` | `/vendors/:shopId/roles/:roleId` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 24 | `DELETE` | `/vendors/:shopId/roles/:roleId` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 25 | `GET` | `/vendors/:shopId/staff` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 26 | `GET` | `/vendors/:shopId/staff/invitations` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 27 | `POST` | `/vendors/:shopId/staff/invitations` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 28 | `POST` | `/vendors/:shopId/staff/invitations/:inviteId/resend` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 29 | `DELETE` | `/vendors/:shopId/staff/invitations/:inviteId` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 30 | `PATCH` | `/vendors/:shopId/staff/:memberId` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 31 | `DELETE` | `/vendors/:shopId/staff/:memberId` | `VendorStaffController` | JWT + `staff:manage` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 32 | `GET` | `/vendors/:shopId/activity-logs` | `VendorStaffController` | JWT + `shop:read` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 33 | `GET` | `/vendors/:shopId/activity-logs/export` | `VendorStaffController` | JWT + `report:read` (Tenant) | [staff-roles-and-audit.md](./staff-roles-and-audit.md) |
| 34 | `GET` | `/wallets/:shopId` (alias: `/wallets/shop/:shopId`) | `WalletController` | JWT + `wallet:read` (Tenant) | [wallet-and-ledger.md](./wallet-and-ledger.md) |
| 35 | `GET` | `/wallets/:shopId/summary` (alias: `/wallets/shop/:shopId/summary`) | `WalletController` | JWT + `wallet:read` (Tenant) | [wallet-and-ledger.md](./wallet-and-ledger.md) |
| 36 | `GET` | `/wallets/:shopId/transactions` (alias: `/wallets/shop/:shopId/transactions`) | `WalletController` | JWT + `wallet:read` (Tenant) | [wallet-and-ledger.md](./wallet-and-ledger.md) |
| 37 | `POST` | `/wallets/withdrawals/otp/send` | `WithdrawalController` | JWT + `wallet:withdrawal:request` (Tenant) | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 38 | `POST` | `/wallets/withdrawals` | `WithdrawalController` | JWT + `wallet:withdrawal:request` (Tenant) | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 39 | `GET` | `/wallets/withdrawals/admin/pending` | `WithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 40 | `GET` | `/wallets/withdrawals/shop/:shopId` | `WithdrawalController` | JWT + `wallet:read` (Tenant) | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 41 | `GET` | `/wallets/withdrawals/:withdrawalId` | `WithdrawalController` | JWT (tanpa `@RequirePermissions`) | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 42 | `PUT` | `/wallets/withdrawals/:withdrawalId/approve` | `WithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 43 | `PUT` | `/wallets/withdrawals/:withdrawalId/cancel` | `WithdrawalController` | JWT (cek owner di service) | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 44 | `GET` | `/admin/withdrawals` | `AdminWithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 45 | `PUT` | `/admin/withdrawals/approve-all` | `AdminWithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 46 | `PUT` | `/admin/withdrawals/:id/approve` | `AdminWithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 47 | `PUT` | `/admin/withdrawals/:id/reject` | `AdminWithdrawalController` | JWT + `wallet:withdrawal:approve` | [withdrawals-and-admin.md](./withdrawals-and-admin.md) |
| 48 | `GET` | `/vendors/:shopId/bank-accounts` | `BankAccountController` | JWT + `wallet:read` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 49 | `GET` | `/vendors/:shopId/bank-accounts/change-logs` | `BankAccountController` | JWT + `wallet:read` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 50 | `POST` | `/vendors/:shopId/bank-accounts` | `BankAccountController` | JWT + `wallet:bank:manage` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 51 | `POST` | `/vendors/:shopId/bank-accounts/:id/verify-otp` | `BankAccountController` | JWT + `wallet:bank:manage` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 52 | `POST` | `/vendors/:shopId/bank-accounts/:id/resend-otp` | `BankAccountController` | JWT + `wallet:bank:manage` (Tenant, stub) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 53 | `PUT` | `/vendors/:shopId/bank-accounts/:id/set-primary` | `BankAccountController` | JWT + `wallet:bank:manage` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 54 | `DELETE` | `/vendors/:shopId/bank-accounts/:id` | `BankAccountController` | JWT + `wallet:bank:manage` (Tenant) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 55 | `GET` | `/admin/shops/:shopId/bank-accounts` | `AdminBankAccountController` | Tidak ada guard (lihat catatan keamanan) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 56 | `GET` | `/admin/shops/bank-accounts/flagged` | `AdminBankAccountController` | Tidak ada guard (lihat catatan keamanan) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |
| 57 | `PUT` | `/admin/shops/:shopId/bank-accounts/:id/block` | `AdminBankAccountController` | Tidak ada guard (lihat catatan keamanan) | [bank-accounts-and-admin.md](./bank-accounts-and-admin.md) |

---

## Dokumen Terkait

- [Referensi API User Module](../../user-module/30-api-reference/README.md) — Standar autentikasi JWT, sesi cookie `b2b-portal`, dan SSO B2C ↔ B2B.
- [Katalog Kode Error Vendor Module](./error-codes.md) — Seluruh `error.code` dan panduan penanganan UI.
- [Kontrak Internal, Event & Cron](./internal-contract-and-events.md) — Integrasi lintas-modul via `IVendorContract` dan `EventEmitter2`.
