---
title: Panduan Konfigurasi Lokal & Setup Environment
module: user-module
doc_type: how-to
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - scripts/seed/run-all.ts
  - scripts/seed/seed-user.ts
  - scripts/seed/seed-user-regions.ts
  - src/modules/auth/auth.module.ts
  - src/modules/user/repository/user-prisma.service.ts
  - src/main.ts
---

# Panduan Konfigurasi Lokal & Setup Environment

Panduan *step-by-step* ini membantu developer baru menyiapkan database PostgreSQL, Redis, variabel lingkungan (`.env`), migrasi Prisma, master seed, hingga menjalankan *smoke test* User & IAM Module di mesin lokal (Windows maupun Linux/macOS).

## 1. Prasyarat Sistem

Pastikan perangkat lokal Anda sudah memiliki:

- **Node.js** v22+ (direkomendasikan v24 LTS sesuai `@types/node` di `package.json`).
- **pnpm** sebagai package manager utama workspace.
- **PostgreSQL 16+** berjalan di `localhost:5433` dengan database `larisin_users` sudah dibuat (`CREATE DATABASE larisin_users;`).
- **Redis 7+** berjalan di `localhost:6379`.

## 2. Generate Secret Kriptografi (HS256 & HMAC)

Saat ini `AuthModule`, `JwtAuthGuard`, dan `TokenService` menggunakan **HS256 simetris** (`JWT_SECRET` untuk Access Token 15 menit dan `JWT_REFRESH_SECRET` untuk Refresh Token 30 hari).

> [!NOTE] Mengapa Bukan Key Pair RSA (RS256)?
> Meskipun `.env.example` masih mencantumkan placeholder lama `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`, implementasi runtime aktif di `src/modules/auth/auth.module.ts` dan `src/modules/auth/jwt-auth.guard.ts` membaca **`JWT_SECRET`** (HS256). Anda tidak perlu membuat file `.pem` RSA untuk menjalankan layanan.

Hasilkan nilai acak 256-bit (64 karakter hex) menggunakan salah satu perintah berikut:
Di production, `JWT_SECRET` dan `JWT_REFRESH_SECRET` wajib menggunakan nilai berbeda dan masing-masing minimal 32 byte. Startup akan gagal jika salah satu tidak diatur, terlalu pendek, atau sama. Fallback secret bawaan hanya tersedia untuk lingkungan non-production dan tidak boleh digunakan sebagai konfigurasi production.

### Windows PowerShell (Tanpa OpenSSL)

```powershell
node -e "const c = require('crypto'); ['JWT_SECRET','JWT_REFRESH_SECRET','COOKIE_SECRET','OTP_SECRET_SALT','INTERNAL_ENCRYPTION_KEY'].forEach(k => console.log(k + '=' + c.randomBytes(32).toString('hex')))"
```

### Bash / macOS / Linux (OpenSSL)

```bash
for k in JWT_SECRET JWT_REFRESH_SECRET COOKIE_SECRET OTP_SECRET_SALT INTERNAL_ENCRYPTION_KEY; do
  echo "${k}=$(openssl rand -hex 32)"
done
```

## 3. Konfigurasi File `.env`

Salin `.env.example` menjadi `.env` di root `larisin-monolith`, lalu pastikan seluruh variabel terkait User & IAM Module berikut terisi benar:

```dotenv
# =============================================================================
# Server & Portal URLs
# =============================================================================
PORT=8010
NODE_ENV=development
FRONTEND_URL=http://localhost:3000
STOREFRONT_URL=http://localhost:3000
SITE_URL=http://localhost:3000
B2B_FRONTEND_URL=http://localhost:4000
SELLER_CENTER_URL=http://localhost:4000
CORS_ORIGINS="http://localhost:3000,http://localhost:3001,http://localhost:4000,http://localhost:4001,http://localhost:4002"

# =============================================================================
# PostgreSQL User Module & Connection Pool
# =============================================================================
USER_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public"
DB_POOL_MAX_DEFAULT=2
DB_POOL_MIN_DEFAULT=1
DB_POOL_MAX_USER=3
DB_POOL_IDLE_TIMEOUT_MS=30000
DB_POOL_CONNECTION_TIMEOUT_MS=5000
DB_SLOW_QUERY_THRESHOLD_MS=150
DEBUG_QUERIES=false

# Sumber Data Wilayah (WAJIB DATABASE agar 100% lokal & cepat)
REGION_DATA_SOURCE=DATABASE

# =============================================================================
# Redis (Sesi, Refresh Token Rotation, Lockout, OTP, Rate Limit, Audit)
# =============================================================================
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_TTL=300
ONLINE_PRESENCE_TTL=30

# =============================================================================
# Autentikasi, Kriptografi & Feature Flags
# =============================================================================
JWT_SECRET="tempel-hasil-generate-64-hex-karakter-jwt-secret"
JWT_REFRESH_SECRET="tempel-hasil-generate-64-hex-karakter-refresh-secret"
COOKIE_SECRET="tempel-hasil-generate-64-hex-karakter-cookie-secret"
OTP_SECRET_SALT="tempel-hasil-generate-64-hex-karakter-otp-salt"
INTERNAL_ENCRYPTION_KEY="tempel-hasil-generate-64-hex-karakter-enc-key"

# Default false = registrasi langsung (1-click); set true untuk wajib OTP registrasi
ENABLE_REGISTRATION_OTP=false
# Default false = login password standar; set true untuk wajib 2FA Admin & Vendor
ENFORCE_PRIVILEGED_2FA=false
ENABLE_EMAIL_OTP=true

# =============================================================================
# Rate Limiting Backend (Opsional — sudah memiliki default aman)
# =============================================================================
API_RATE_LIMIT_ENABLED=true
API_RATE_LIMIT_WINDOW_SEC=60
API_RATE_LIMIT_AUTH_MAX=25
API_RATE_LIMIT_TRANSACTIONAL_MAX=30
API_RATE_LIMIT_MUTATION_MAX=90
API_RATE_LIMIT_PUBLIC_READ_MAX=240
REGISTER_RATE_LIMIT_PER_MINUTE=5

# =============================================================================
# File Gateway (Unggah Avatar Profil)
# =============================================================================
FILE_GATEWAY_BASE_URL="http://127.0.0.1:8001/api/v1"
USER_FILE_GATEWAY_TOKEN="replace-with-user-gateway-token"

# =============================================================================
# Mailer (Mailtrap Sandbox untuk pengujian email OTP)
# =============================================================================
MAIL_DRIVER=smtp
EMAIL_FROM=no-reply@larisin.com
SMTP_HOST=sandbox.smtp.mailtrap.io
SMTP_PORT=2525
SMTP_USER="your-mailtrap-username"
SMTP_PASS="your-mailtrap-password"
```

> [!IMPORTANT] Perhatikan Port Default
> File `.env.example` menetapkan `PORT=8010`, sedangkan fallback di `src/main.ts` bila `PORT` kosong adalah `8000`. Pastikan seluruh URL API pada frontend maupun pengujian cURL Anda mengarah ke `http://localhost:8010/api/v1`.

## 4. Instalasi, Generate Prisma Client, Migrasi & Seeding

Jalankan seluruh perintah berikut dari direktori root `larisin-monolith`:

### Langkah 1 — Install Dependensi & Generate Prisma Clients

```bash
pnpm install
pnpm run prisma:generate
```

*(Script `postinstall` di `package.json` juga otomatis memanggil `prisma:generate` untuk seluruh 9 skema modular monolith, termasuk `@prisma/client-user`.)*

### Langkah 2 — Terapkan Skema Database User

Karena `prisma.config.ts` (Prisma 7) membaca koneksi CLI dari `PRISMA_DB_URL`, gunakan `scripts/push-schemas.mjs` untuk mendorong seluruh 9 skema sekaligus atau berikan `PRISMA_DB_URL` secara eksplisit saat menjalankan perintah khusus modul:

```bash
# Opsi A (Direkomendasikan): Push seluruh 9 schema monolith dari .env
node scripts/push-schemas.mjs

# Opsi B: Push khusus schema User Module (Bash)
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public" \
  npx prisma db push --schema=src/prisma/user/schema.prisma
```

### Langkah 3 — Jalankan Master Seeding

Gunakan orkestrator `scripts/seed/run-all.ts` yang mendukung filter selektif agar Anda tidak perlu menunggu seluruh 7 modul selesai saat hanya mengembangkan User Module:

```bash
# Opsi A: Seed KHUSUS User (56 permissions, 8 system roles, 60 dev users) & Wilayah Indonesia
pnpm run seed -- --only=user,regions

# Opsi B: Seed SELURUH 7 modul (user, regions, vendor, product, order, review, blog)
pnpm run seed
```

> [!TIP] Tips Eksekusi di Windows PowerShell
> Di Windows, `scripts/seed/run-all.ts` secara internal sudah menggunakan `npx.cmd` (`process.platform === 'win32' ? 'npx.cmd' : 'npx'`). Jika Anda menjalankan skrip seed secara langsung di PowerShell dan terkena error *Execution Policy* pada `npx.ps1`, gunakan `npx.cmd` secara eksplisit:
>
> ```powershell
> npx.cmd tsx --env-file=.env scripts/seed/run-all.ts --only=user,regions
> ```

### Langkah 4 — Jalankan Server Development

```bash
pnpm run start:dev
```

Jika berhasil, konsol akan menampilkan `Server is running on http://localhost:8010`.

## 5. Daftar Akun QA & Development Siap Pakai

Seluruh akun berikut di-seed oleh `scripts/seed/seed-user.ts` (total 60 akun realistis Indonesia) dengan kata sandi standar dev: **`Password123!`**.

| Email | Role (`primaryRole` / `roleName`) | Tenant (`shopId`) | Kegunaan Pengujian |
| :--- | :--- | :--- | :--- |
| `admin@larisin.com` | `SUPER_ADMIN` (`Super Admin`) | — *(Global)* | Akses penuh Admin Panel (39 global permissions) & uji Strict Portal Segregation (wajib `403` di Seller Center) |
| `ops.lead@larisin.com` | `SUPER_ADMIN` (`Super Admin`) | — *(Global)* | Pengujian persetujuan & verifikasi KYC vendor |
| `owner.gadgeton@larisin.com` | `VENDOR_OWNER` (`Vendor Owner`) | `shp_vendor_001` | Akses penuh Seller Center Gadgeton (19 tenant permissions termasuk `wallet:bank:manage` & `staff:manage`) |
| `owner.istore@larisin.com` | `VENDOR_OWNER` (`Vendor Owner`) | `shp_vendor_002` | Pengujian isolasi lintas toko terhadap `shp_vendor_001` |
| `staff.gadgeton@larisin.com` | `VENDOR_STAFF` (`Admin Toko`) | `shp_vendor_001` | Staf manajerial (15 izin; menu bank & staf diblokir `403`) |
| `gudang.gadgeton@larisin.com` | `VENDOR_STAFF` (`Operasional Gudang`) | `shp_vendor_001` | Staf gudang (6 izin: stok & proses/kirim order) |
| `cs.gadgeton@larisin.com` | `VENDOR_STAFF` (`Layanan Pelanggan`) | `shp_vendor_001` | Staf CS (5 izin: baca produk/order & balas chat) |
| `finance.gadgeton@larisin.com` | `VENDOR_STAFF` (`Keuangan Toko`) | `shp_vendor_001` | Staf keuangan (5 izin: wallet, withdrawal request, report; tidak bisa ubah rekening bank) |
| `staff.istore@larisin.com` | `VENDOR_STAFF` (`Admin Toko`) | `shp_vendor_002` | Verifikasi zero cross-tenant leakage antar staf toko berbeda |
| `budi.santoso@gmail.com` | `CUSTOMER` (`Customer`) | — *(Global)* | Pembeli B2C (profil, buku alamat, wishlist, checkout) |
| `siti.rahma@yahoo.com` | `CUSTOMER` (`Customer`) | — *(Global)* | Pembeli B2C kedua untuk pengujian anti-IDOR antar user |

## 6. Smoke Test Cepat

Pastikan server berjalan di `http://localhost:8010`, lalu jalankan dua pengujian berikut untuk memverifikasi konektivitas PostgreSQL, Redis, serta format Standardized Response Envelope.

### 6.1 Uji Data Wilayah Lokal (`GET /api/v1/regions/provinces`)

```bash
curl -s http://localhost:8010/api/v1/regions/provinces | head -c 400
```

Respons yang diharapkan (`200 OK`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    { "code": "11", "name": "Aceh" },
    { "code": "31", "name": "DKI Jakarta" }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T16:40:00.000Z",
    "path": "/api/v1/regions/provinces",
    "requestId": "req-1",
    "durationMs": 8
  }
}
```

### 6.2 Uji Login & Cookie Sesi (`POST /api/v1/auth/login`)

**Bash / Git Bash:**

```bash
curl -i -X POST http://localhost:8010/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -c cookies.txt \
  -d '{"email":"budi.santoso@gmail.com","password":"Password123!"}'
```

**Windows PowerShell:**

```powershell
Invoke-RestMethod -Method Post `
  -Uri "http://localhost:8010/api/v1/auth/login" `
  -Headers @{ "X-Client-App" = "b2c-storefront" } `
  -ContentType "application/json" `
  -SessionVariable session `
  -Body '{"email":"budi.santoso@gmail.com","password":"Password123!"}'

# Uji sesi aktif menggunakan cookie yang otomatis tersimpan di $session
Invoke-RestMethod -Method Get `
  -Uri "http://localhost:8010/api/v1/auth/session" `
  -Headers @{ "X-Client-App" = "b2c-storefront" } `
  -WebSession $session
```

Pastikan header respons login berisi `Set-Cookie` untuk `lrs_b2c_at`, `lrs_b2c_rt`, dan `lrs_b2c_sid`, serta `GET /api/v1/auth/session` mengembalikan `authenticated: true`.

## Referensi Terkait

- [Panduan Mengamankan Endpoint](./protecting-an-endpoint.md)
- [Panduan Pengujian Otomatis (Unit & QA Matrix)](./testing.md)
- [Kontrol Keamanan & Rate Limiting](../40-security/security-controls.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
