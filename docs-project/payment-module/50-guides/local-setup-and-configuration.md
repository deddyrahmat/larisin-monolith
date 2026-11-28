---
title: Panduan Setup Lokal & Konfigurasi Payment Module
module: payment-module
doc_type: guide
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - src/main.ts
  - src/modules/payment/repository/payment-prisma.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - scripts/seed/run-all.ts
  - scripts/seed/seed-order.ts
  - package.json
---

# Panduan Setup Lokal & Konfigurasi Payment Module

Panduan ini dirancang untuk developer baru agar bisa menjalankan `PaymentModule` di dalam **Larisin Modular Monolith** (NestJS 12 + Fastify + Prisma 7) dari nol sampai siap menguji checkout Midtrans Snap Sandbox dan simulasi/sandbox payout IRIS dalam waktu kurang dari 15 menit.

## 1. Arsitektur Runtime Lokal

Di arsitektur modular monolith 2026, seluruh modul Larisin (termasuk `PaymentModule`, `OrderModule`, dan `VendorModule`) berjalan dalam **1 proses tunggal NestJS 12 + Fastify** tanpa gateway eksternal terpisah maupun message broker eksternal:

| Komponen | Nilai Default (`.env.example`) | Keterangan |
| --- | --- | --- |
| **HTTP & WebSocket Port** | `PORT=8010` (fallback `8000` di `src/main.ts` L106) | Semua route berada di bawah prefix global `/api/v1` (dan WebSocket di `/socket.io/`) |
| **Database Payment** | `PAYMENT_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_payments?schema=public"` | Database PostgreSQL terisolasi khusus `Payment`, `PaymentLog`, dan `Refund` |
| **Connection Pool** | `DB_POOL_MAX_PAYMENT=3` (`DB_POOL_MIN_DEFAULT=1`) | Asimetris agar hemat koneksi di lokal/Free Tier (`PaymentPrismaService` L19–L23) |
| **Slow Query Logger** | `DB_SLOW_QUERY_THRESHOLD_MS=150` | Mencatat query SQL > 150ms ke stdout |
| **Redis** | `REDIS_HOST=localhost`, `REDIS_PORT=6379` | Untuk idempotency cache `POST /payments/charge` (`300s` TTL) & `ApiRateLimitGuard` |
| **Prisma Client Output** | `@prisma/client-payment` | Dihasilkan dari `src/prisma/payment/schema.prisma` |

## 2. Prasyarat & Langkah Setup Awal

Pastikan Anda sudah memasang **Node.js `>= 20`**, **pnpm**, dan **Docker Desktop** (PostgreSQL port `5433` + Redis port `6379`).

### Langkah 1: Salin `.env.example` ke `.env`

```powershell
# PowerShell (dari root larisin-monolith)
Copy-Item .env.example .env
```

```bash
# Bash / macOS / Linux
cp .env.example .env
```

Pastikan minimal variabel berikut sudah terisi dengan benar di `.env`:

```env
PORT=8010
NODE_ENV=development
FRONTEND_URL=http://localhost:3000

PAYMENT_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_payments?schema=public"
DB_POOL_MAX_PAYMENT=3
DB_SLOW_QUERY_THRESHOLD_MS=150

REDIS_HOST=localhost
REDIS_PORT=6379
```

### Langkah 2: Install Dependensi & Generate Prisma Client

```bash
pnpm install
pnpm run prisma:generate
```

### Langkah 3: Sinkronkan Schema Database `larisin_payments`

Dorong schema Prisma khusus modul payment ke database PostgreSQL lokal Anda:

```bash
# Opsi A (Direkomendasikan): Push seluruh 9 schema monolith dari .env
node scripts/push-schemas.mjs

# Opsi B: Push khusus schema payment (prisma.config.ts membaca PRISMA_DB_URL)
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_payments?schema=public" \
  npx prisma db push --schema=src/prisma/payment/schema.prisma
```

### Langkah 4: Jalankan Seeding Master Data (Zero-Pollution Policy)

```bash
pnpm run seed
```

> [!NOTE] Mengapa `larisin_payments` Sengaja Dibiarkan Kosong Setelah Seeding?
> Jika Anda memeriksa `scripts/seed/run-all.ts`, daftar seed hanya memuat `seed-user`, `seed-user-regions`, `seed-vendor`, `seed-product`, `seed-order` (hanya `PlatformSettings` & `Voucher` master), `seed-review`, dan `seed-blog`. **Tidak ada `seed-payment.ts`!**
>
> Prinsip **Zero-Pollution Seeding** ini disengaja agar setiap baris di `larisin_payments` dan `larisin_orders` merupakan transaksi otentik hasil checkout dan webhook Midtrans Sandbox sungguhan — bukan transaksi palsu dengan `transactionId` fiktif yang tidak dikenali oleh API Midtrans saat Anda menguji *Active Reconciliation* atau *Admin Live Inquire*.

### Langkah 5: Jalankan Server Monolith

```bash
pnpm run start:dev
```

Periksa log startup di terminal. Untuk mode lokal default (`MIDTRANS_IRIS_MODE=simulation`), Anda harus melihat baris log seperti berikut:

```text
[MidtransService] [Midtrans IRIS] Initialized in mode=simulation (isProduction=false, autoApprove=false, hasCreatorKey=false, hasApproverKey=false, hasWebhookSecret=false)
Server is running on http://localhost:8010
```

## 3. Memahami 3 Skenario Konfigurasi Midtrans (`.env.example`)

`MidtransService` (`src/modules/payment/service/midtrans.service.ts`) mendukung pemisahan ketat antara **Pay-In (Snap/Core API)** dan **Disbursement (IRIS)** yang sudah disiapkan lengkap dalam `.env.example` baris 68–146.

| Aspek | Skenario 1: Local Dev (Default) | Skenario 2A: Staging QA (IRIS Simulasi) | Skenario 2B: Local/Staging IRIS Sandbox Riil | Skenario 3: Production (Live Money) |
| --- | --- | --- | --- | --- |
| `MIDTRANS_ENV` | `sandbox` | `sandbox` | `sandbox` | `production` |
| `MIDTRANS_SERVER_KEY` | `SB-Mid-server-...` | `SB-Mid-server-...` | `SB-Mid-server-...` | `Mid-server-...` (bukan `SB-`) |
| `MIDTRANS_CLIENT_KEY` | `SB-Mid-client-...` | `SB-Mid-client-...` | `SB-Mid-client-...` | `Mid-client-...` |
| `PAYMENT_CALLBACK_URL` | `https://<ngrok>/api/v1/payments/webhook` | `https://api-larisin.../api/v1/payments/webhook` | `https://api-larisin.../api/v1/payments/webhook` | `https://api-larisin.../api/v1/payments/webhook` |
| `MIDTRANS_IRIS_MODE` | `simulation` | `simulation` | `sandbox` | `production` (**Wajib!**) |
| `MIDTRANS_IRIS_CREATOR_KEY` | *(kosong)* | *(kosong)* | `IRIS-merchant-sandbox-...` | `IRIS-merchant-production-...` |
| `MIDTRANS_IRIS_AUTO_APPROVE` | `false` | `false` | `true` (atau `false` untuk tes approve manual) | **`false` (Wajib Dual-Control!)** |
| `MIDTRANS_IRIS_APPROVER_KEY` | *(kosong)* | *(kosong)* | `IRIS-merchant-sandbox-approver-...` | *(kosongkan saat auto-approve `false`)* |
| `MIDTRANS_IRIS_MERCHANT_KEY` | *(kosong)* | *(kosong)* | `<sandbox-iris-merchant-key>` | `<production-iris-merchant-key>` |
| `MIDTRANS_IRIS_SIMULATION_OUTCOME` | `completed` atau `failed` | `completed` | *(diabaikan)* | *(diabaikan)* |

### Penjelasan Detail Tiap Skenario

#### Skenario 1 — Local Development (Snap Sandbox + IRIS Simulation)

Pilihan terbaik untuk pengembangan fitur harian. Pembayaran masuk menggunakan **Midtrans Snap Sandbox** asli (dengan kunci `SB-Mid-*`), sedangkan penarikan dana vendor (*payout*) disimulasikan oleh `PaymentService.handlePayoutInitiation()` dengan jeda 1,5 detik:

- Set `MIDTRANS_IRIS_SIMULATION_OUTCOME=completed` untuk menguji alur pencairan berhasil (`payout.completed`).
- Set `MIDTRANS_IRIS_SIMULATION_OUTCOME=failed` untuk menguji alur kegagalan pencairan & pengembalian saldo otomatis ke dompet vendor (`payout.failed`).

#### Skenario 2A & 2B — Staging / Local IRIS Sandbox Riil

- **2A (Staging QA Cepat)**: Menggunakan URL domain staging untuk Snap Sandbox tetapi IRIS tetap di mode `simulation` agar QA dapat menguji penarikan tanpa bergantung pada kuota deposit sandbox IRIS.
- **2B (Tes API Midtrans IRIS Sandbox Sungguhan)**: Mengaktifkan `MIDTRANS_IRIS_MODE=sandbox` dengan kredensial `IRIS-merchant-*` khusus IRIS Sandbox dan mendaftarkan webhook `https://<domain-atau-ngrok>/api/v1/payments/webhook/iris` di Dashboard IRIS Sandbox.

#### Skenario 3 — Production Live Money (Standar Fintech 2026)

`MidtransService` memberlakukan **3 kunci pengaman otomatis (*fail-closed*)** ketika `MIDTRANS_ENV=production`:

1. `MIDTRANS_IRIS_MODE=simulation` otomatis **diblokir** — jika terpasang, `MidtransService` mencatat error `FAIL-CLOSED MISCONFIGURATION` saat startup dan menolak semua payout.
2. `MIDTRANS_SERVER_KEY` berawalan `SB-` **tidak akan pernah** dirutekan ke endpoint Snap Production (`!serverKey.startsWith('SB-')`).
3. Memasang kunci Snap (`Mid-server-*` / `SB-Mid-*`) ke `MIDTRANS_IRIS_CREATOR_KEY` atau `MIDTRANS_IRIS_APPROVER_KEY` langsung ditolak oleh `looksLikeSnapKey()`.

### Variabel Callback & Biaya Tambahan

| Variabel | Default | Fungsi di Kode |
| --- | --- | --- |
| `PAYMENT_SUCCESS_URL` | `${FRONTEND_URL}/payment/success` | Redirect Snap `callbacks.finish` (otomatis ditambah `?orderId=...` oleh `buildSnapCallbacks()`) |
| `PAYMENT_FAILURE_URL` | `${FRONTEND_URL}/payment/failed` | Redirect Snap `callbacks.error` |
| `PAYMENT_PENDING_URL` | `${FRONTEND_URL}/checkout/waiting` | Redirect Snap `callbacks.pending` |
| `PAYMENT_EXPIRATION_MINUTES` | `1440` (24 jam) | Durasi kedaluwarsa transaksi Snap (`expiry.duration`) & kolom `Payment.expiresAt` |
| `MIDTRANS_IRIS_DISBURSEMENT_FEE` | `5000` | Biaya transfer IRIS (Rp 5.000 ditanggung vendor, dipakai saat kalkulasi `netAmount` di `VendorModule`) |

## 4. Smoke Test Verifikasi Lokal (cURL & PowerShell)

Setelah server berjalan di `http://localhost:8010`, jalankan 3 pemeriksaan cepat berikut untuk memastikan routing, interceptor envelope, dan autentikasi `PaymentModule` berjalan normal.

### 4.1 Cek Health Probe Webhook Pay-In & IRIS (Publik, Tanpa Token)

**Bash / Git Bash (cURL)**:

```bash
# 1. Health probe Pay-In Webhook Midtrans
curl -s http://localhost:8010/api/v1/payments/webhook

# 2. Health probe IRIS Payout Webhook Midtrans
curl -s http://localhost:8010/api/v1/payments/webhook/iris
```

**PowerShell (Windows)**:

```powershell
# 1. Health probe Pay-In Webhook Midtrans
Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/webhook" -Method Get | ConvertTo-Json -Depth 5

# 2. Health probe IRIS Payout Webhook Midtrans
Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/webhook/iris" -Method Get | ConvertTo-Json -Depth 5
```

Respons sukses yang diharapkan (dibungkus `ResponseInterceptor`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "status": "ok",
    "provider": "midtrans"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:00:00.000Z",
    "path": "/api/v1/payments/webhook",
    "requestId": "req-1",
    "durationMs": 2
  }
}
```

### 4.2 Login & Cek Daftar Metode Pembayaran (`GET /api/v1/payments/methods`)

Endpoint `GET /api/v1/payments/methods` dilindungi oleh `@UseGuards(JwtAuthGuard)`. Gunakan akun demo hasil seeding (misal `admin@larisin.com` / `Password123!`).

**Bash / Git Bash (cURL)**:

```bash
# Login untuk mendapatkan accessToken
TOKEN=$(curl -s -X POST http://localhost:8010/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@larisin.com","password":"Password123!"}' \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.data?.accessToken || '');")

# Ambil daftar metode pembayaran
curl -s http://localhost:8010/api/v1/payments/methods \
  -H "Authorization: Bearer $TOKEN"
```

**PowerShell (Windows)**:

```powershell
# Login untuk mendapatkan accessToken
$loginBody = @{
  email    = "admin@larisin.com"
  password = "Password123!"
} | ConvertTo-Json

$loginRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/auth/login" `
  -Method Post -ContentType "application/json" -Body $loginBody

$token = $loginRes.data.accessToken

# Ambil daftar metode pembayaran
Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/methods" `
  -Method Get -Headers @{ Authorization = "Bearer $token" } | ConvertTo-Json -Depth 5
```

Respons sukses akan mengembalikan 7 objek metode pembayaran (`gopay`, `qris`, `ovo`, `bca_va`, `mandiri_va`, `bni_va`, `credit_card`) di dalam `data`.

## 5. Langkah Selanjutnya

- Untuk menerima webhook asli dari Midtrans Sandbox ke komputer lokal Anda, lanjutkan ke [Panduan Testing Webhook Lokal dengan Ngrok](./local-webhook-testing-with-ngrok.md).
- Untuk melihat contoh penambahan guard & unit test, lihat [Melindungi Endpoint Payment](./protecting-a-payment-endpoint.md) dan [Panduan Testing](./testing.md).
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
