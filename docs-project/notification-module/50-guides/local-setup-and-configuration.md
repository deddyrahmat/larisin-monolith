---
title: Panduan Setup Lokal & Konfigurasi Notification Module
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - scripts/push-schemas.mjs
  - src/main.ts
  - src/prisma/notification/schema.prisma
  - src/modules/notification/repository/notification-prisma.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/auth/internal-auth.guard.ts
---

# Panduan Setup Lokal & Konfigurasi Notification Module

Panduan langkah demi langkah bagi developer baru untuk menjalankan **Notification Module** di dalam **Larisin Monolith** secara lokal (Windows PowerShell maupun Bash/macOS/Linux), mengonfigurasi PostgreSQL, Redis, driver email, serta cara menginspeksi kode OTP selama pengembangan.

---

## 1. Prasyarat Lokal

- **Node.js** >= 22 LTS (proyek menggunakan ESM `"type": "module"`, `@types/node: ^24.0.0`, NestJS 12, Prisma 7).
- **pnpm** (atau `npm`).
- **PostgreSQL** berjalan di `localhost:5433` (sesuai `.env.example`) dengan database `larisin_notifications` sudah dibuat.
- **Redis** berjalan di `localhost:6379` (wajib untuk OTP, idempotency, pub/sub `notif:live:*`, dan `ApiRateLimitGuard`).

---

## 2. Konfigurasi Variabel Lingkungan (`.env`)

Salin `.env.example` menjadi `.env` di direktori `larisin-monolith/`:

### Windows PowerShell

```powershell
Set-Location "c:\Users\deddy\Documents\deddy\project\larisin\larisin-monolith"
Copy-Item .env.example .env
```

### Bash / macOS / Linux

```bash
cd larisin-monolith
cp .env.example .env
```

Pastikan blok variabel berikut terisi dengan benar pada `.env` Anda:

```bash
# Server
PORT=8010
NODE_ENV=development

# Database Notification Module (PostgreSQL terpisah, pool default max 2 koneksi)
NOTIFICATION_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public"
DB_POOL_MAX_NOTIFICATION=2
DB_SLOW_QUERY_THRESHOLD_MS=150

# Redis (Singleton via global RedisModule)
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_TTL=300

# Keamanan OTP & Internal API (JANGAN gunakan nilai default di staging/production!)
OTP_SECRET_SALT=7f9a2b4c6e8d1a3b5c7e9f0a2b4c6d8e1f3a5b7c9d0e2f4a6b8c0d2e4f6a8b0c
INTERNAL_SERVICE_KEY=larisin-internal-svc-secret-key-32chars-2026
ENABLE_EMAIL_OTP=true

# Mailer (Pilih salah satu dari 5 driver — lihat Bagian 4)
MAIL_DRIVER=console
EMAIL_FROM=no-reply@larisin.com
```

> [!IMPORTANT] Keamanan Secret
> Meskipun `OtpService` (`otp.service.ts:69`) dan `InternalAuthGuard` (`internal-auth.guard.ts:22`) memiliki fallback hardcoded jika env kosong, selalu tetapkan `OTP_SECRET_SALT` dan `INTERNAL_SERVICE_KEY` yang kuat (>= 32 karakter acak) di `.env` agar perilaku lokal identik dengan produksi.

---

## 3. Generate Prisma Client & Push Schema Database

Notification Module memiliki schema terisolasi di `src/prisma/notification/schema.prisma` yang men-generate client ke `node_modules/@prisma/client-notification`.

### Windows PowerShell

```powershell
# 1. Buat database larisin_notifications (jika belum ada)
psql -h localhost -p 5433 -U postgres -c "CREATE DATABASE larisin_notifications;"

# 2. Generate seluruh Prisma Client (termasuk @prisma/client-notification)
pnpm run prisma:generate

# 3. Push seluruh schema monolith ke PostgreSQL
node scripts/push-schemas.mjs

# Atau khusus schema Notification Module saja:
$env:PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public"
npx.cmd prisma db push --schema=src/prisma/notification/schema.prisma
```

### Bash / macOS / Linux

```bash
# 1. Buat database larisin_notifications (jika belum ada)
psql -h localhost -p 5433 -U postgres -c "CREATE DATABASE larisin_notifications;"

# 2. Generate seluruh Prisma Client
pnpm run prisma:generate

# 3. Push seluruh schema monolith
node scripts/push-schemas.mjs

# Atau khusus schema Notification Module saja:
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public" \
  npx prisma db push --schema=src/prisma/notification/schema.prisma
```

### Menjalankan Server Development

```powershell
# Windows PowerShell
pnpm run start:dev
```

```bash
# Bash / macOS / Linux
pnpm run start:dev
```

Server berjalan di `http://localhost:8010` dengan global prefix `/api/v1`.

---

## 4. Matriks 5 Driver Email (`MAIL_DRIVER`)

`EmailService` (`src/modules/notification/service/channels/email/email.service.ts`) mendukung **5 nilai `MAIL_DRIVER`** menggunakan `nodemailer` 10:

| `MAIL_DRIVER` | Host SMTP Otomatis | Port Default | `secure` (TLS) | Auth `user` & `pass` | Cocok Untuk |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `console` | *Tidak membuat transporter* | — | — | — | Development offline / CI (log `[CONSOLE EMAIL]` ke terminal). |
| `smtp` *(default)* | `SMTP_HOST` | `SMTP_PORT` (default `587`) | `false` | `user`: `SMTP_USER` / `'smtp'`; `pass`: `SMTP_PASS` *(hati-hati bug override API key di bawah!)* | Mailtrap Sandbox, Mailpit/Mailhog lokal, atau SMTP kustom. |
| `resend` | `smtp.resend.com` | `SMTP_PORT` (default `465`) | `true` | `user`: `SMTP_USER` atau `'resend'`; `pass`: `RESEND_API_KEY` | Staging / Production modern (Resend free tier 100 email/hari). |
| `brevo` | `smtp-relay.brevo.com` | `SMTP_PORT` (default `587`) | `false` | `user`: `SMTP_USER` (login SMTP Brevo); `pass`: `BREVO_API_KEY` | Staging / Production (Brevo free tier 300 email/hari). |
| `sendgrid` | `smtp.sendgrid.net` | `SMTP_PORT` (default `587`) | `false` | `user`: `'apikey'` (fixed); `pass`: `SENDGRID_API_KEY` | Production enterprise. |

> [!WARNING] Implementation Note
> Pada `email.service.ts:26-29,56`, `EmailService` membaca `apiKey = RESEND_API_KEY || BREVO_API_KEY || SENDGRID_API_KEY` dan memakai `pass: apiKey || SMTP_PASS`. Artinya, jika Anda memakai `MAIL_DRIVER=smtp` (misal Mailtrap), **pastikan `RESEND_API_KEY`, `BREVO_API_KEY`, dan `SENDGRID_API_KEY` dikosongkan/dihapus dari `.env`**, kalau tidak autentikasi SMTP Mailtrap akan gagal!

### Lokasi Template Email Handlebars

`EmailTemplateService.getTemplatesDir()` (`email-template.service.ts:119-135`) mencari direktori template dengan urutan:

1. `process.env.EMAIL_TEMPLATES_DIR` (jika disetel).
2. `<cwd>/templates/email` (standar saat dijalankan dari `larisin-monolith/`).
3. Fallback relatif ke `larisin-monolith/templates/email`.

---

## 5. Tiga Cara Menginspeksi Kode OTP Secara Lokal

Saat menguji alur registrasi, login 2FA, reset password, atau withdrawal OTP di lokal, Anda dapat memilih salah satu dari 3 cara berikut:

### Cara 1 — Terminal Log & JSON `devOtp` (Tercepat, Tanpa Internet)

1. Setel `NODE_ENV=development` dan `MAIL_DRIVER=console` di `.env`.
2. Picu pengiriman OTP (lewat UI, `POST /api/v1/auth/register`, atau `POST /api/v1/notifications/otp/send`).
3. Baca langsung kode 6 digit dari:
   - **Log terminal backend**: `[OtpService] [DEV/PREVIEW OTP] Sent OTP for budi@example.com (REGISTRATION): 482910`
   - **JSON Response `data.devOtp`**: otomatis dikembalikan oleh `OtpService.sendOtp()` selama `NODE_ENV !== 'production'`.

### Cara 2 — Mailtrap Email Testing Sandbox (Preview Render HTML Template)

Cocok ketika Anda ingin memeriksa layout visual template Handlebars (`.hbs`), format Rupiah, dan subjek email tanpa mengirim ke inbox asli:

```bash
MAIL_DRIVER=smtp
EMAIL_FROM=no-reply@larisin.com
SMTP_HOST=sandbox.smtp.mailtrap.io
SMTP_PORT=2525
SMTP_USER=<mailtrap-inbox-username>
SMTP_PASS=<mailtrap-inbox-password>
# Pastikan RESEND_API_KEY / BREVO_API_KEY / SENDGRID_API_KEY kosong!
```

### Cara 3 — Resend atau Brevo Free Tier (Uji Kirim Inbox Gmail/Outlook Nyata)

```bash
# Opsi A: Resend
MAIL_DRIVER=resend
EMAIL_FROM="Larisin Dev <onboarding@resend.dev>"
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxx
SMTP_USER=resend
SMTP_PORT=465

# Opsi B: Brevo
MAIL_DRIVER=brevo
EMAIL_FROM=no-reply@domain-terverifikasi.com
SMTP_USER=<brevo-smtp-login@smtp-brevo.com>
BREVO_API_KEY=xsmtpsib-xxxxxxxxxxxxxxxxx
SMTP_PORT=587
```

---

## 6. Status Konfigurasi Firebase Push Notification (FCM)

Di dalam `package.json`, paket `firebase-admin` (`^14.4.0`) sudah terpasang, dan `PushService` (`src/modules/notification/service/channels/push/push.service.ts`) memeriksa `getApps().length > 0 ? getMessaging() : null`.

> [!WARNING] Implementation Note
> Saat ini **belum ada pemanggilan `initializeApp()`** di mana pun di codebase `larisin-monolith`. Anda **tidak perlu** menyetel variabel `FIREBASE_*` untuk menjalankan aplikasi secara lokal — `PushService` hanya akan mencatat peringatan `Firebase Admin SDK is not initialized` saat startup. Jika Anda sedang mengembangkan fitur Push FCM nyata, ikuti langkah inisialisasi di [Panduan Integrasi OTP & Channel](./integrating-otp-and-channels.md).

---

## 7. Verifikasi Cepat (Smoke Test)

Setelah `pnpm run start:dev` aktif, jalankan pengujian cepat endpoint OTP internal:

```powershell
# Windows PowerShell
$headers = @{
  "Content-Type"   = "application/json"
  "x-internal-key" = "larisin-internal-svc-secret-key-32chars-2026"
}
$body = @{
  identifier = "qa-local@larisin.com"
  purpose    = "REGISTRATION"
  name       = "Developer Larisin"
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/notifications/otp/send" `
  -Method Post -Headers $headers -Body $body
```

```bash
# Bash / macOS / Linux
curl -X POST "http://localhost:8010/api/v1/notifications/otp/send" \
  -H "Content-Type: application/json" \
  -H "x-internal-key: larisin-internal-svc-secret-key-32chars-2026" \
  -d '{"identifier":"qa-local@larisin.com","purpose":"REGISTRATION","name":"Developer Larisin"}'
```

Jika sukses, Anda akan mendapatkan HTTP `200 OK` dengan `data.devOtp` berisi 6 digit angka dan baris `[CONSOLE EMAIL]` di terminal (bila `MAIL_DRIVER=console`).

---

## Dokumen Terkait

- [Panduan Pengujian Otomatis & QA Matrix](./testing.md)
- [Menambah Tipe Notifikasi Baru](./adding-a-new-notification-type.md)
- [Kesalahan Umum (Common Pitfalls)](./common-pitfalls.md)
- [Indeks Referensi API](../30-api-reference/README.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
