---
title: Setup Lokal, Konfigurasi Environment & Data Seed Vendor
module: vendor-module
doc_type: guide
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - scripts/seed/run-all.ts
  - scripts/seed/seed-vendor.ts
  - scripts/seed/seed-user.ts
  - src/modules/vendor/repository/vendor-prisma.service.ts
---

# Setup Lokal, Konfigurasi Environment & Data Seed Vendor

Panduan ini membantu developer baru menjalankan `VendorModule` di mesin lokal dari nol hingga lolos *smoke test*, lengkap dengan konfigurasi `.env`, skenario Midtrans IRIS, dan daftar akun QA siap pakai dari skrip seeding.

## 1. Prasyarat Lokal

Pastikan layanan berikut sudah berjalan di mesin lokal Anda:

- **Node.js** v20+ dan **pnpm**
- **PostgreSQL 16+** pada port `5433` (sesuai default `.env.example`) dengan database `larisin_users` dan `larisin_vendors` (serta `larisin_orders` untuk `PlatformSettings`)
- **Redis 7+** pada `localhost:6379` (untuk idempotency key `registerShop`, rate limiting, OTP, dan distributed lock scheduler)
- **File Gateway** pada `http://127.0.0.1:8001/api/v1` (wajib bila menguji upload KTP/NPWP/logo/banner)
- **Mailtrap Sandbox** (opsional, untuk menangkap email OTP penarikan & undangan staf)

## 2. Variabel Environment VendorModule

Salin `.env.example` menjadi `.env`, lalu pastikan variabel berikut terkonfigurasi:

```bash
cp .env.example .env
```

### 2.1 Server, Database & Connection Pool

| Variabel | Default (`.env.example`) | Penjelasan |
| --- | --- | --- |
| `PORT` | `8010` (fallback kode `8000`) | Port HTTP Fastify Larisin Monolith |
| `NODE_ENV` | `development` | Pada selain `production`, verifikasi OTP rekening bank langsung mempromosikan status ke `READY` (`0` jam cooling-off) |
| `VENDOR_DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/larisin_vendors?schema=public` | Koneksi PostgreSQL khusus `VendorModule` (Prisma 7 `@prisma/adapter-pg`) |
| `DB_POOL_MAX_VENDOR` | `3` | Jumlah maksimum koneksi pool `pg` untuk `VendorPrismaService` |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` | Timeout idle koneksi pool (ms) |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` | Timeout perolehan koneksi pool (ms) |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` | Batas log *slow query* PostgreSQL dalam milidetik |
| `DEBUG_QUERIES` | `false` | Ubah ke `true` hanya untuk inspeksi query Prisma saat debugging |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Redis untuk OTP, rate limiter, idempotency, dan lock scheduler |
| `B2B_FRONTEND_URL` | `http://localhost:4000` (fallback di `VendorStaffService`) | Base URL Seller Center untuk membentuk tautan `inviteUrl` (`/accept-invite?token=...`) |

### 2.2 File Gateway (Media KYC & Aset Toko)

| Variabel | Default (`.env.example`) | Penjelasan |
| --- | --- | --- |
| `FILE_GATEWAY_BASE_URL` | `http://127.0.0.1:8001/api/v1` | URL internal service File Gateway / MinIO |
| `VENDOR_FILE_GATEWAY_TOKEN` | `"replace-me"` | Token autentikasi khusus upload aset dan dokumen KYC `VendorModule` |
| `ALLOWED_STORAGE_ORIGINS` | Opsional (comma-separated) | Whitelist origin tambahan untuk validator `@IsSafeStorageUrl()` |

### 2.3 Midtrans IRIS Disbursement (3 Skenario)

Biaya transfer Midtrans IRIS ditanggung vendor dan dipotong otomatis sebelum payload dikirim ke `PaymentModule` (`netAmount = grossAmount - MIDTRANS_IRIS_DISBURSEMENT_FEE`).

| Variabel | Default | Penjelasan |
| --- | --- | --- |
| `MIDTRANS_IRIS_MODE` | `simulation` | `simulation` (QA lokal tanpa API IRIS), `sandbox` (API IRIS Sandbox riil), atau `production` (Live Money; mode `simulation` otomatis fail-closed jika `MIDTRANS_ENV=production`) |
| `MIDTRANS_IRIS_DISBURSEMENT_FEE` | `5000` | Biaya transfer IRIS dalam Rupiah (default `Rp 5.000`) |
| `MIDTRANS_IRIS_SIMULATION_OUTCOME` | `completed` | Khusus mode `simulation`: `completed` (uji sukses) atau `failed` (uji auto-refund 100% gross ke wallet) |
| `MIDTRANS_IRIS_CREATOR_KEY` | Kosong | Dedicated IRIS Creator Key (wajib untuk `sandbox`/`production`; jangan diisi `MIDTRANS_SERVER_KEY` Snap) |
| `MIDTRANS_IRIS_AUTO_APPROVE` | `false` | `true` untuk auto-approve via Approver Key di Sandbox; **wajib `false`** di Production (Dual-Control Finance Portal) |
| `MIDTRANS_IRIS_APPROVER_KEY` | Kosong | Hanya diisi bila `MIDTRANS_IRIS_AUTO_APPROVE=true` |
| `MIDTRANS_IRIS_MERCHANT_KEY` | Kosong | Merchant Key IRIS untuk verifikasi header `iris-signature` (SHA-512) pada webhook `/api/v1/payments/webhook/iris` |

Ringkasan 3 skenario dari `.env.example`:

- **Skenario 1 — Local Dev (Default)**: `MIDTRANS_ENV=sandbox`, `MIDTRANS_IRIS_MODE=simulation`, `MIDTRANS_IRIS_SIMULATION_OUTCOME=completed`. Cocok untuk pengembangan harian tanpa koneksi IRIS eksternal.
- **Skenario 2A / 2B — Staging**: 2A memakai `MIDTRANS_IRIS_MODE=simulation` untuk QA cepat; 2B memakai `MIDTRANS_IRIS_MODE=sandbox` dengan webhook terdaftar di Dashboard IRIS Sandbox (`https://<domain>/api/v1/payments/webhook/iris`).
- **Skenario 3 — Production**: `MIDTRANS_ENV=production`, `MIDTRANS_IRIS_MODE=production`, `MIDTRANS_IRIS_AUTO_APPROVE=false` (Dual-Control wajib aktif).

## 3. Langkah Instalasi, Migrasi & Seeding

Jalankan perintah berikut dari direktori `larisin-monolith/`:

```bash
# 1. Instalasi dependensi (postinstall otomatis menjalankan prisma:generate)
pnpm install

# 2. Generate seluruh Prisma Client (termasuk @prisma/client-vendor)
pnpm run prisma:generate

# 3. Sinkronkan seluruh schema database monolith (termasuk User, Vendor, dan Order)
# Catatan: prisma.config.ts membaca PRISMA_DB_URL; push-schemas.mjs otomatis memetakannya dari .env
node scripts/push-schemas.mjs

# (Opsional) Push khusus schema Vendor saja di Bash:
# PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_vendors?schema=public" npx prisma db push --schema=src/prisma/vendor/schema.prisma

# 4. Jalankan seeding terfilter (User + Regions + Vendor)
pnpm run seed -- --only=user,regions,vendor

# 5. Jalankan server pengembangan (watch mode di port 8010)
pnpm run start:dev
```

> [!TIP] Catatan Khusus Windows PowerShell
> Pada Windows PowerShell (terutama jika *ExecutionPolicy* memblokir skrip `.ps1`), gunakan `npx.cmd` alih-alih `npx` saat menjalankan Prisma atau `tsx` secara langsung (jangan lupa set `$env:PRISMA_DB_URL` untuk Prisma CLI dan `--env-file=.env` untuk `tsx`):
>
> ```powershell
> $env:PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_vendors?schema=public"
> npx.cmd prisma db push --schema=src/prisma/vendor/schema.prisma
> npx.cmd tsx --env-file=.env scripts/seed/run-all.ts --only=user,regions,vendor
> ```

## 4. Akun QA & Fixture Data Siap Pakai (Hasil Seeding)

Seluruh akun hasil `scripts/seed/seed-user.ts` dan `scripts/seed/seed-vendor.ts` menggunakan kata sandi standar: **`Password123!`**.

### 4.1 Akun Platform Admin, Pemilik Toko, Staf & Pembeli

| Kategori | User ID | Email | Role / Peran Toko | Shop ID / Catatan Fixture |
| --- | --- | --- | --- | --- |
| **Platform Admin** | `usr_admin_001` | `admin@larisin.com` | `Super Admin` (`GLOBAL`) | Akses penuh Admin Panel; diblokir dari Seller Center (`403`) |
| **Platform Ops Lead** | `usr_admin_002` | `ops.lead@larisin.com` | `Super Admin` (`GLOBAL`) | Verifikator KYC (`verifiedBy` pada 30 toko seed) |
| **Platform Finance** | `usr_admin_003` | `finance.lead@larisin.com` | `Super Admin` (`GLOBAL`) | Approver withdrawal (`processedBy` pada withdrawal seed) |
| **Vendor Owner #1** | `usr_vendor_001` | `owner.gadgeton@larisin.com` | `Vendor Owner` (`TENANT`) | `shp_vendor_001` — **Gadgeton Flagship Store** (`ACTIVE_VERIFIED`, saldo `Rp 38.500.000`, BCA `8820391001`) |
| **Vendor Owner #2** | `usr_vendor_002` | `owner.istore@larisin.com` | `Vendor Owner` (`TENANT`) | `shp_vendor_002` — **iStore Jakarta Official** (`ACTIVE_VERIFIED`, saldo `Rp 45.200.000`, BCA `8820391002`) |
| **Vendor Owner #3–#30** | `usr_vendor_003`..`030` | `owner.<toko>@larisin.com` | `Vendor Owner` (`TENANT`) | `shp_vendor_003`..`shp_vendor_030` (30 toko `ACTIVE_VERIFIED`, tier wallet `VERIFIED`, 7 kurir aktif) |
| **Staff Admin Toko** | `usr_staff_001` | `staff.gadgeton@larisin.com` | `Admin Toko` | Staf aktif `shp_vendor_001` (15 izin; tanpa `wallet:*` dan `staff:manage`) |
| **Staff Gudang** | `usr_staff_002` | `gudang.gadgeton@larisin.com` | `Operasional Gudang` | Staf aktif `shp_vendor_001` (6 izin; stok & pengiriman) |
| **Staff CS** | `usr_staff_003` | `cs.gadgeton@larisin.com` | `Layanan Pelanggan` | Staf aktif `shp_vendor_001` (5 izin; baca produk/order & chat) |
| **Staff Keuangan** | `usr_staff_004` | `finance.gadgeton@larisin.com` | `Keuangan Toko` | Staf aktif `shp_vendor_001` (5 izin; `wallet:read`, `wallet:withdrawal:request`, tanpa `wallet:bank:manage`) |
| **Staff iStore** | `usr_staff_005` | `staff.istore@larisin.com` | `Admin Toko` | Staf aktif `shp_vendor_002` (untuk uji isolasi lintas toko / anti-IDOR) |
| **Customer (Belum Punya Toko)** | `usr_buyer_001` | `budi.santoso@gmail.com` | `Customer` (`GLOBAL`) | Cocok untuk menguji onboarding `NOT_REGISTERED` → `POST /api/v1/vendors/register` |

### 4.2 Fixture Undangan Staf, Rekening Bank & Log Aktivitas

- **Token Undangan Pending**: `dev-token-invite-gadgeton-001` (untuk `calon.admin@gadgeton.com`, nama `Budi Handoko`, toko `shp_vendor_001`, status `PENDING`, kedaluwarsa +48 jam dari waktu seed). Uji langsung lewat:
  `GET /api/v1/vendors/staff/invitations/verify?token=dev-token-invite-gadgeton-001`
- **Token Undangan Sudah Diterima**: `dev-token-invite-accepted-001` (untuk menguji penolakan token berstatus `ACCEPTED`).
- **Rekening Bank Primary Seed**: Setiap toko `shp_vendor_001..030` memiliki rekening `sba_<shopId>_primary` berstatus awal `ACTIVE` dengan `activeAt = 2026-01-01`. Panggil `GET /api/v1/vendors/shp_vendor_001/bank-accounts` sekali untuk memicu *lazy promotion* (`ACTIVE` → `READY`) sebelum menguji withdrawal.
- **Audit Trail Seed**: `shp_vendor_001` memiliki 5 baris contoh `shop_activity_logs` lintas kategori (`PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `FINANCE`).

## 5. Smoke Test Cepat (cURL & PowerShell)

### 5.1 Menggunakan Bash / cURL

```bash
# 1. Uji endpoint publik toko (tanpa token)
curl -s http://localhost:8010/api/v1/vendors/shp_vendor_001 | jq .

# 2. Login sebagai Vendor Owner Gadgeton
ACCESS_TOKEN=$(curl -s -X POST http://localhost:8010/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner.gadgeton@larisin.com","password":"Password123!"}' \
  | jq -r '.data.accessToken // .data.tokens.accessToken')

# 3. Uji status onboarding & self-healing role
curl -s http://localhost:8010/api/v1/vendors/me/onboarding \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .

# 4. Uji ringkasan dompet (perhatikan bufferBalance 600000 & withdrawableBalance)
curl -s http://localhost:8010/api/v1/wallets/shp_vendor_001/summary \
  -H "Authorization: Bearer $ACCESS_TOKEN" | jq .
```

### 5.2 Menggunakan Windows PowerShell (`Invoke-RestMethod`)

```powershell
# 1. Uji endpoint publik toko
Invoke-RestMethod -Uri "http://localhost:8010/api/v1/vendors/shp_vendor_001" -Method Get | ConvertTo-Json -Depth 5

# 2. Login sebagai Vendor Owner Gadgeton
$loginBody = @{
  email    = "owner.gadgeton@larisin.com"
  password = "Password123!"
} | ConvertTo-Json

$loginRes = Invoke-RestMethod `
  -Uri "http://localhost:8010/api/v1/auth/login" `
  -Method Post `
  -ContentType "application/json" `
  -Body $loginBody

$token = if ($loginRes.data.accessToken) { $loginRes.data.accessToken } else { $loginRes.data.tokens.accessToken }

# 3. Uji status onboarding
$headers = @{ Authorization = "Bearer $token" }
Invoke-RestMethod `
  -Uri "http://localhost:8010/api/v1/vendors/me/onboarding" `
  -Method Get `
  -Headers $headers | ConvertTo-Json -Depth 5
```

## 6. Dokumen Terkait

- [Panduan Melindungi Endpoint Vendor](./protecting-a-vendor-endpoint.md)
- [Panduan Pengujian (Testing) & QA Matrix](./testing.md)
- [Privasi Data, Observabilitas & Production Runbooks](../40-security/data-privacy-and-operations.md)
- [Kesalahan Umum & Anti-Patterns](./common-pitfalls.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
