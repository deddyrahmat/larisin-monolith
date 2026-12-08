---
title: Setup Lokal, Konfigurasi Environment & Seeding Order Module
module: order-module
doc_type: guide
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - .env.example
  - package.json
  - scripts/seed/seed-order.ts
  - scripts/seed/run-all.ts
  - scripts/seed/seed-user.ts
  - src/modules/order/repository/order-prisma.service.ts
  - src/modules/order/service/shipping-gateway.client.ts
  - src/modules/order/service/internal-shipping.service.ts
  - src/modules/order/controller/shipping.controller.ts
  - src/modules/order/controller/voucher.controller.ts
---

# Setup Lokal, Konfigurasi Environment & Seeding Order Module

Panduan langkah demi langkah bagi developer untuk menyiapkan database `larisin_orders`, mengonfigurasi *environment variables*, menjalankan seeding master data (*Zero-Pollution*), dan memverifikasi endpoint `OrderModule` menggunakan *smoke test* cURL maupun Windows PowerShell.

## 1. Prasyarat Infrastruktur Lokal

Sebelum menjalankan aplikasi, pastikan komponen berikut aktif di mesin lokal:

- **Node.js 24+** dan **pnpm** (`package.json` menggunakan ESM `"type": "module"`, NestJS 12 Fastify, TypeScript 6, Prisma 7).
- **PostgreSQL 16** pada port `5433` (sesuai `.env.example`) dengan database `larisin_orders` sudah dibuat (bersama DB modul prasyarat: `larisin_users`, `larisin_vendors`, `larisin_products`, `larisin_payments`).
- **Redis** pada `localhost:6379` (dipakai untuk cache `platform:settings:global` TTL 300 detik dan `ApiRateLimitGuard`).
- **File Gateway** pada `http://127.0.0.1:8001/api/v1` (opsional untuk transaksi biasa, **wajib** jika ingin menguji unggahan foto/video bukti sengketa di `DisputeMediaController`).

---

## 2. Daftar Environment Variables (`OrderModule`)

Salin `.env.example` menjadi `.env` di direktori `larisin-monolith/`, lalu verifikasi variabel-variabel yang digunakan oleh `OrderModule`:

| Variabel Environment | Nilai Default / Contoh (`.env.example`) | Wajib? | Fungsi di `OrderModule` |
| --- | --- | --- | --- |
| `PORT` | `8010` (fallback `8000` di `src/main.ts`) | Ya | Port HTTP server Larisin Monolith (`http://localhost:8010/api/v1`) |
| `ORDER_DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public` | Ya | Connection string dedicated DB PostgreSQL untuk `OrderPrismaService` (`@prisma/adapter-pg`) |
| `DB_POOL_MAX_ORDER` | `3` (fallback `DB_POOL_MAX_DEFAULT=2` atau `3`) | Opsional | Maksimal koneksi pool khusus `OrderPrismaService` (`database-pool.helper.ts`) |
| `DB_POOL_MIN_DEFAULT` | `1` | Opsional | Jumlah koneksi *warm standby* minimal untuk menghilangkan *cold-start* TCP/TLS |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` | Opsional | Ambang batas milidetik untuk mencetak peringatan `[SLOW QUERY - Order]` |
| `DEBUG_QUERIES` | `false` | Opsional | Set `true` sementara di lokal jika ingin mencetak seluruh query SQL Prisma (jangan aktifkan di produksi!) |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Ya | Koneksi `ioredis` untuk cache `platform:settings:global` (TTL 300s) & rate limiting |
| `FILE_GATEWAY_BASE_URL` | `http://127.0.0.1:8001/api/v1` | Opsional (Wajib untuk media dispute) | URL base layanan File Gateway untuk unggah foto/video bukti komplain |
| `ORDER_FILE_GATEWAY_TOKEN` | `"replace-me"` | Opsional (Wajib untuk media dispute) | Token autentikasi modul `OrderModule` ke File Gateway (`FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN')`) |
| `SHIPPING_GATEWAY_BASE_URL` | `https://api.rajaongkir.com/starter` | Opsional (Legacy) | URL API RajaOngkir untuk `ShippingGatewayClient` (hanya dipakai oleh jalur legacy `OrderService`) |
| `SHIPPING_GATEWAY_API_KEY` | `""` | Opsional (Legacy) | API Key RajaOngkir untuk `ShippingGatewayClient` (jalur legacy) |

> [!NOTE] Klarifikasi Konfigurasi Shipping Gateway vs Mock Aktif
> - Seluruh jalur checkout multi-vendor aktif (`ParentOrderService` dan `ShippingService`) menggunakan **`InternalShippingService`** (mesin kalkulasi ongkir deterministik lokal dengan 7 provinsi dan 10 kota mock), sehingga Anda **tidak perlu** memiliki API key RajaOngkir untuk mengembangkan atau menguji checkout multi-toko.
> - Pada dokumen lama, variabel RajaOngkir kadang disebut `RAJAONGKIR_API_KEY` / `RAJAONGKIR_BASE_URL`. Namun kode aktual di `src/modules/order/service/shipping-gateway.client.ts` (baris 5–8) membaca **`SHIPPING_GATEWAY_BASE_URL`** dan **`SHIPPING_GATEWAY_API_KEY`**.

---

## 3. Generate Prisma Client, Push Schema & Seeding

### 3.1 Generate Client & Sinkronisasi Skema DB

Jalankan perintah berikut dari direktori `larisin-monolith/`:

```bash
# 1. Install dependensi
pnpm install

# 2. Generate Prisma Client (termasuk output @prisma/client-order)
pnpm run prisma:generate

# 3. Push seluruh skema monolith dari .env (otomatis memetakan PRISMA_DB_URL untuk prisma.config.ts)
node scripts/push-schemas.mjs

# Atau push khusus skema order di Bash:
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public" \
  npx prisma db push --schema=src/prisma/order/schema.prisma
```

### 3.2 Menjalankan Seeding Master Data

`scripts/seed/run-all.ts` mendukung filter `--only=...` dan otomatis memilih `npx.cmd` di Windows (`process.platform === 'win32'`) atau `npx` di Linux/macOS. Jalankan urutan prasyarat modul agar user, wilayah, toko, produk, dan master data order selaras:

**Linux / macOS / Git Bash:**

```bash
pnpm run seed -- --only=user,regions,vendor,product,order
```

**Windows PowerShell (atau jalankan langsung `seed-order.ts` saja):**

```powershell
# Menjalankan 5 modul prasyarat sekaligus
pnpm run seed -- --only=user,regions,vendor,product,order

# Atau menjalankan seed-order.ts saja (gunakan npx.cmd jika PowerShell memblokir shim npx)
npx.cmd tsx --env-file=.env scripts/seed/seed-order.ts
```

> [!TIP] Tips Windows PowerShell
> Pada sebagian konfigurasi Windows dengan kebijakan eksekusi PowerShell ketat (*ExecutionPolicy*), memanggil `npx` langsung bisa gagal dengan error skrip `.ps1`. Selalu gunakan **`npx.cmd`** saat menjalankan `tsx` atau `prisma` langsung di PowerShell.

---

## 4. Data Hasil Seeding & Prinsip Zero-Pollution (`seed-order.ts`)

### 4.1 Global `PlatformSettings` (`id = 'global'`)

Perhatikan perbedaan halus antara nilai default skema Prisma (`schema.prisma` / `SettingsService`) dengan nilai yang di-*upsert* oleh `scripts/seed/seed-order.ts`:

| Field | Default Schema & `SettingsService` | Nilai Hasil `seed-order.ts` | Keterangan |
| --- | --- | --- | --- |
| `platformName` | `"Larisin B2B Portal"` | `"Larisin B2B & B2C Marketplace"` | Nama portal pada metadata global |
| `contactEmail` | `"b2b-support@larisin.com"` | `"ops@larisin.com"` | Email dukungan operasional |
| `commissionRate` | `2.0` | `2.0` | Persentase komisi platform (`2%` dari subtotal produk, tidak termasuk ongkir) |
| `minWithdrawal` | `100000` | `100000` | Batas minimal pencairan saldo vendor (Rp 100.000) |
| `maintenanceMode` | `false` | `false` | Saklar mode pemeliharaan |
| `maxStaffPerShop` | `20` | `15` | Batas maksimal staf aktif per toko |
| `maxCustomRolesPerShop` | `10` | `5` | Batas maksimal *custom role* per toko |
| `staffInviteExpiryHours` | `72` | `48` | Masa berlaku tautan undangan staf (jam) |
| `shopAuditRetentionDays` | `180` | `180` | Retensi log audit toko (hari) |

### 4.2 Tujuh Voucher Resmi Platform (`vouchers`)

`seed-order.ts` meng-*upsert* 7 voucher aktif (6 `PUBLIC` + 1 `PRIVATE`, semuanya dengan `claimQuota: null` / klaim tak terbatas gaya Shopee) dan otomatis mengklaimkannya (`user_vouchers`, `isUsed = false`) untuk dua akun demo pembeli:

| Kode Voucher | Skema Diskon | Min. Belanja & Basis | Cakupan & Visibilitas | Kuota Pakai | Masa Berlaku |
| --- | --- | --- | --- | --- | --- |
| `GADGETON50K` | Rp 50.000 (`FIXED_AMOUNT`) | Rp 1.000.000 (`ELIGIBLE_ITEMS`) | Kategori `cat_electronics` · `PUBLIC` | `1000` | +180 hari |
| `PROMO100K` | Rp 100.000 (`FIXED_AMOUNT`) | Rp 2.000.000 (`ELIGIBLE_ITEMS`) | Kategori `cat_electronics` · `PUBLIC` | `500` | +180 hari |
| `HEMAT20K` | Rp 20.000 (`FIXED_AMOUNT`) | Rp 150.000 (`ELIGIBLE_ITEMS`) | Semua Produk · `PUBLIC` *(menggantikan `ONGKIRFREE`)* | `2000` | +365 hari |
| `SUPERDEAL2026` | Rp 150.000 (`FIXED_AMOUNT`) | Rp 3.000.000 (`ELIGIBLE_ITEMS`) | Semua Produk · `PUBLIC` | `300` | +180 hari |
| `FLASH15PCT` | 15% s/d Rp 75.000 (`PERCENTAGE`) | Rp 250.000 (`ELIGIBLE_ITEMS`) | Semua Produk · `PUBLIC` | `500` | +180 hari |
| `AUDIO20PCT` | 20% s/d Rp 100.000 (`PERCENTAGE`) | Rp 300.000 (`CART_TOTAL`) | Kategori `cat_sub_audio` · `PUBLIC` | `300` | +180 hari |
| `VIPEXTRA50K` | Rp 50.000 (`FIXED_AMOUNT`) | Rp 500.000 (`ELIGIBLE_ITEMS`) | Semua Produk · `PRIVATE` (kode rahasia) | `100` | +180 hari |

Akun demo pembeli yang telah memiliki voucher resmi tersebut di dompet vouchernya (password semua akun dev: `Password123!`):

- `usr_buyer_001` — `budi.santoso@gmail.com` (Budi Santoso)
- `usr_buyer_002` — `siti.rahma@yahoo.com` (Siti Rahmawati)
- Admin Platform: `usr_admin_001` — `admin@larisin.com` (Pratama Super Admin)

### 4.3 Prinsip Zero-Pollution

> [!IMPORTANT] Mengapa `seed-order.ts` TIDAK Men-seed `Cart`, `ParentOrder`, atau `SubOrder`?
> Mengacu pada `scripts/seed/seed-order.ts` baris 129 (`[Zero-Pollution] Order & Payment tables left completely clean for authentic Midtrans Sandbox testing`):
>
> - Tabel transaksi (`parent_orders`, `sub_orders`, `sub_order_items`, `sub_order_disputes`, `Cart`, `CartItem`) **sengaja dibiarkan kosong** saat seeding.
> - Tujuannya agar pengujian checkout multi-toko, pembayaran Midtrans Sandbox, rekonsiliasi saldo `SellerWallet`, dan metrik GMV dasbor mencerminkan transaksi autentik dari nol tanpa polusi angka fiktif (*orphan order* tanpa record pembayaran Midtrans).

---

## 5. Menjalankan Server & Smoke Test Verifikasi

Jalankan server pengembangan:

```bash
pnpm run start:dev
```

Setelah server aktif pada `http://localhost:8010`, jalankan 2 *smoke test* publik berikut untuk memverifikasi koneksi DB `larisin_orders` dan layanan ongkir multi-toko.

### 5.1 Smoke Test 1: Daftar Voucher Resmi (`GET /api/v1/vouchers`)

**Bash / cURL:**

```bash
curl -s "http://localhost:8010/api/v1/vouchers" | jq '.success, (.data | length), (.data[] | {code, discountAmount, minPurchase})'
```

**Windows PowerShell:**

```powershell
$res = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/vouchers" -Method GET
$res.success
$res.data | Select-Object code, discountAmount, minPurchase, quota | Format-Table
```

### 5.2 Smoke Test 2: Opsi Ongkos Kirim Multi-Toko (`POST /api/v1/shipping/options`)

Contoh berikut menggunakan ID kota mock dari `InternalShippingService` (`153` = Jakarta Selatan, `114` = Bandung, `501` = Yogyakarta):

**Bash / cURL:**

```bash
curl -s -X POST "http://localhost:8010/api/v1/shipping/options" \
  -H "Content-Type: application/json" \
  -d '{
    "destinationCityId": "153",
    "shops": [
      {
        "shopId": "shp_vendor_001",
        "originCityId": "114",
        "weight": 1200
      }
    ]
  }'
```

**Windows PowerShell:**

```powershell
$body = @{
  destinationCityId = "153"
  shops = @(
    @{
      shopId = "shp_vendor_001"
      originCityId = "114"
      weight = 1200
    }
  )
} | ConvertTo-Json -Depth 4

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/shipping/options" `
  -Method POST `
  -ContentType "application/json" `
  -Body $body | ConvertTo-Json -Depth 6
```

Respons sukses harus dibungkus oleh `ResponseInterceptor` dengan `success: true`, `statusCode: 200`, header `x-trace-id` & `x-response-time`, serta daftar layanan kurir `jne`, `pos`, dan `tiki`.

## Referensi Terkait

- [50-guides/testing.md](./testing.md) — Cara menjalankan `node:test` dan QA Testing Matrix.
- [50-guides/common-pitfalls.md](./common-pitfalls.md) — 11 kesalahan umum yang wajib dihindari di `OrderModule`.
- [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md) — Penyetelan pool produksi & runbook operasional.
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
