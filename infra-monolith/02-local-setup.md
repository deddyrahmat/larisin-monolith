# 02 — Local Setup Guide (Docker & Node.js 24 LTS)

Panduan lengkap untuk menjalankan arsitektur modular monolith Larisin secara lokal menggunakan Docker Container berbasis **Node.js 24 LTS**.

---

## 📋 Prerequisites (Kebutuhan Sistem)

- **Docker Desktop** (Windows / macOS) atau **Docker Engine + Docker Compose** (Linux)
- **Git**
- *(Opsional)* Node.js 22+ pada host machine hanya jika Anda memilih workflow non-container (Hybrid).

> [!TIP]
> **Container-First Workflow**: Anda **tidak wajib** menginstal Node.js di laptop Anda! Container Docker telah memaketkan runtime resmi **Node.js 24 LTS**, Prisma CLI, dan compiler NestJS secara lengkap.

---

## 1. Salin File Konfigurasi Environment (`.env`)

Dari root direktori `larisin-monolith`:

```bash
cp infra-monolith/.env.example .env
```

Pastikan variabel kredensial dasar terisi, khususnya untuk Mailtrap Sandbox:

```env
SMTP_HOST=sandbox.smtp.mailtrap.io
SMTP_PORT=2525
SMTP_USER=your-mailtrap-user
SMTP_PASS=your-mailtrap-pass
```

---

## 2. Menjalankan Aplikasi dalam Mode Development (Hot-Reload)

### 2.1 Start Seluruh Stack (App + Postgres + Redis)

Jalankan perintah berikut dari folder `larisin-monolith`:

```bash
docker compose -f infra-monolith/docker-compose.yml up -d
```

### 2.2 Pantau Status & Log Aplikasi

```bash
docker compose -f infra-monolith/docker-compose.yml logs -f app
```

**Alur Inisialisasi Otomatis (`docker-entrypoint.sh`):**
1. Probe konektivitas jaringan ke `postgres:5432` hingga siap menerima koneksi.
2. Probe konektivitas jaringan ke `redis:6379` hingga merespons `PONG`.
3. Auto-sync skema Prisma untuk 9 modul database secara atomik.
4. Menjalankan NestJS dalam mode watch (`nest start --watch`).

Saat Anda mengedit kode di folder `src/`, container secara instan mendeteksi perubahan dan melakukan hot-reload (< 1 detik).

---

## 3. Menjalankan Database Seeding di Dalam Docker

Master runner seeding telah dirancang untuk dieksekusi langsung di dalam container aplikasi:

### 3.1 Full Seeding (Seluruh 7 Modul)

```bash
docker compose -f infra-monolith/docker-compose.yml exec app npm run seed
```

*Output yang diharapkan:*
- 60 Akun Realistic (Admin, 30 Vendor Owner, Staff, Pembeli).
- Master Wilayah Indonesia (38 Provinsi, 38 Kota/Kab, 49 Kecamatan, 31 Kelurahan).
- 30 Toko Vendor, Rekening Bank Toko, Kurir Pengiriman, & Audit Log.
- 480 Produk dengan varian warna/ukuran dinamis & banner promosi.
- Konfigurasi Platform (Komisi 2%) & Voucher Resmi.
- Ulasan & Rating Agregat Bayesian.
- 25 Artikel Blog MDX.

### 3.2 Selective Seeding (Modul Tertentu Saja)

Jika Anda hanya ingin memperbarui data modul tertentu tanpa menyentuh modul lain:

```bash
# Contoh 1: Hanya modul wilayah Indonesia
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts regions

# Contoh 2: Hanya modul vendor dan produk
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts vendor product

# Contoh 3: Hanya konfigurasi platform dan voucher
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts order
```

---

## 4. Menjalankan Aplikasi dalam Mode Production

Jika ingin menguji performa production yang terkompilasi murni (tanpa devDependencies dan tanpa file watcher):

```bash
# Build dan jalankan production container
docker compose -f infra-monolith/docker-compose.prod.yml up -d --build

# Pantau log production
docker compose -f infra-monolith/docker-compose.prod.yml logs -f app

# Hentikan stack production
docker compose -f infra-monolith/docker-compose.prod.yml down
```

---

## 5. Verifikasi Healthcheck Endpoint & Database

### 5.1 Test API Monolith dari Terminal Host

```bash
# Uji endpoint banner publik
curl.exe -s http://localhost:8010/api/v1/banners

# Uji endpoint katalog produk
curl.exe -s "http://localhost:8010/api/v1/products?limit=2"
```

### 5.2 Verifikasi PostgreSQL dari Host

Jika Anda menggunakan database client GUI (DBeaver, DataGrip, TablePlus):
- **Host**: `localhost`
- **Port**: `5433` *(Perhatian: Di host memakai port 5433 agar tidak bentrok dengan Postgres lokal)*
- **User**: `postgres`
- **Password**: `postgres`
- **Database**: `larisin_users` / `larisin_vendors` / `larisin_products` / `larisin_orders` dll.

### 5.3 Verifikasi Redis dari Terminal

```bash
docker exec larisin-monolith-redis redis-cli ping
# Output: PONG
```

---

## 6. Perintah Rutin Operasional

| Kebutuhan | Perintah |
|---|---|
| Menghentikan stack dev | `docker compose -f infra-monolith/docker-compose.yml down` |
| Merestart aplikasi | `docker compose -f infra-monolith/docker-compose.yml restart app` |
| Masuk ke terminal container | `docker compose -f infra-monolith/docker-compose.yml exec app sh` |
| Reset database & volume dari nol | `docker compose -f infra-monolith/docker-compose.yml down -v` |
| Manual Prisma Migration Push | `docker compose -f infra-monolith/docker-compose.yml exec app npm run prisma:generate` |
