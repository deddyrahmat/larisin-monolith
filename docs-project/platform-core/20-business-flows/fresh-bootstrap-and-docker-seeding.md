---
title: Alur Fresh Bootstrap Lingkungan Lokal & Docker Seeding
module: platform-core
doc_type: explanation
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - infra-monolith/docker-compose.yml
  - infra-monolith/init-db.sql
  - Dockerfile
  - docker-entrypoint.sh
  - scripts/push-schemas.mjs
  - scripts/seed/run-all.ts
  - package.json
  - .env.example
  - src/main.ts
---

# Alur Fresh Bootstrap Lingkungan Lokal & Docker Seeding

Dokumen ini menjelaskan alur *end-to-end* untuk menyiapkan **Larisin Monolith** dari kondisi nol (*clean slate*) hingga siap melayani request API dan demo transaksi Midtrans Sandbox, baik melalui mode **Hybrid (Docker Infra + Node Host)** maupun **Full Docker Container**, beserta langkah pemecahan masalah umum.

---

## 1. Ringkasan Eksekutif & Tujuan Alur

Karena Larisin Monolith menggunakan **9 database PostgreSQL terpisah**, **9 Prisma Client hasil generate**, dan **7 skrip seeder berurutan**, urutan *bootstrap* harus dilakukan secara terstruktur agar tidak terjadi kegagalan relasi, koneksi ditolak, atau Prisma Client hilang.

---

## 2. Aktor & Prasyarat

- **Aktor**: Developer Lokal (Windows PowerShell / macOS / Linux) atau CI/CD Staging Runner.
- **Prasyarat**:
  - Docker Desktop / Docker Engine dengan Compose v2.
  - Untuk mode Hybrid (Node di host): Node.js 24 LTS & npm (untuk mode Full Docker, Node.js tidak wajib terpasang di host).
  - Port lokal bebas: `5433` (PostgreSQL host mapping), `6379` (Redis), `8010` (API Monolith), dan opsional `8001` (File Gateway eksternal).

---

## 3. Diagram Alur (*Flowchart*)

```mermaid
flowchart TD
  Start["1. Salin .env.example -> .env<br/>(Cek PORT=8010 & 9 *_DATABASE_URL)"]
  Mode{"Pilih Mode Menjalankan?"}

  subgraph Hybrid["Mode A: Hybrid (Direkomendasikan untuk Dev Harian)"]
    H1["docker compose -f infra-monolith/docker-compose.yml up -d postgres redis"]
    H2["init-db.sql otomatis membuat 9 DB + 9 role svc_*"]
    H3["npm install --legacy-peer-deps<br/>(otomatis jalan postinstall -> npm run prisma:generate)"]
    H4["node scripts/push-schemas.mjs<br/>(Push 9 skema Prisma)"]
    H5["npm run seed<br/>(Jalankan 7 skrip seeder berurutan)"]
    H6["npm run start:dev (port 8010)"]
    H1 --> H2 --> H3 --> H4 --> H5 --> H6
  end

  subgraph FullDocker["Mode B: Full Container (Node 24 LTS di Docker)"]
    D1["docker compose -f infra-monolith/docker-compose.yml up -d --build"]
    D2["docker-entrypoint.sh tunggu pg_isready & redis-cli ping"]
    D3["Cek /app/node_modules/@prisma/client-user<br/>-> prisma:generate bila belum ada"]
    D4["AUTO_MIGRATE=true -> 9x prisma db push --accept-data-loss"]
    D5["AUTO_SEED=true? -> run-all.ts<br/>(Default docker-compose.yml: AUTO_SEED=false)"]
    D6["CMD: npm run start:dev (port 8010)"]
    D1 --> D2 --> D3 --> D4 --> D5 --> D6
  end

  Verify["Verifikasi: GET http://localhost:8010/api/v1<br/>+ Demo Checkout Midtrans Sandbox"]

  Start --> Mode
  Mode -->|"Host Node + Docker Infra"| H1
  Mode -->|"Full Docker"| D1
  H6 --> Verify
  D6 --> Verify
```

---

## 4. Langkah Eksekusi Detail

### 4.1 Mode A — Hybrid (Docker untuk Postgres & Redis, Node.js di Host)

Mode ini memberikan *hot-reload* tercepat dan integrasi IDE/TypeScript terbaik di Windows & macOS:

```bash
# 1. Buat berkas .env lokal
cp .env.example .env

# 2. Nyalakan PostgreSQL 16 (port host 5433 -> container 5432) dan Redis 7 (port 6379)
docker compose -f infra-monolith/docker-compose.yml up -d postgres redis

# 3. Install dependensi (otomatis memicu postinstall -> npm run prisma:generate untuk 9 skema)
npm install --legacy-peer-deps

# 4. Sinkronkan seluruh 9 skema Prisma ke PostgreSQL
node scripts/push-schemas.mjs

# 5. Jalankan full seeding 7 modul master data (~25-40 detik)
npm run seed

# 6. Jalankan aplikasi dalam mode watch
npm run start:dev
```

### 4.2 Mode B — Full Docker Container (`infra-monolith/docker-compose.yml`)

```bash
# 1. Pastikan .env ada (dibaca oleh env_file: ../.env pada service app)
cp .env.example .env

# 2. Build dan jalankan seluruh stack (postgres, redis, app)
docker compose -f infra-monolith/docker-compose.yml up -d --build

# 3. Karena default AUTO_SEED=false di docker-compose.yml, jalankan seed manual sekali:
docker compose -f infra-monolith/docker-compose.yml exec app npm run seed

# 4. Pantau log startup aplikasi
docker compose -f infra-monolith/docker-compose.yml logs -f app
```

> [!NOTE] Perbedaan Jaringan Host vs Container
> Di dalam `infra-monolith/docker-compose.yml:58-68`, service `app` menimpa 9 `*_DATABASE_URL` agar mengarah ke `postgres:5432` dan `REDIS_HOST=redis`, sedangkan `.env.example` mengarah ke `localhost:5433` dan `REDIS_HOST=localhost` untuk eksekusi dari host.

### 4.3 Prosedur Reset Total ke Titik Nol (*Hard Reset*)

Apabila database lokal rusak atau ingin menguji `init-db.sql` dari awal:

```bash
# Hentikan container dan hapus volume postgres-data & redis-data
docker compose -f infra-monolith/docker-compose.yml down -v

# Nyalakan ulang agar init-db.sql membuat ulang 9 DB bersih
docker compose -f infra-monolith/docker-compose.yml up -d postgres redis

# Push ulang skema & seed ulang
node scripts/push-schemas.mjs
npm run seed
```

### 4.4 Verifikasi E2E Midtrans Sandbox Checkout-to-Delivery

1. Pastikan `GET http://localhost:8010/api/v1` mengembalikan `200 OK` dengan `data: "Hello World!"`.
2. Login sebagai pembeli demo `budi.santoso@gmail.com` / `Password123!` (`POST /api/v1/auth/login`).
3. Ambil daftar produk (`GET /api/v1/products`), tambahkan ke keranjang, lalu lakukan checkout dengan voucher `SUPERDEAL2026`.
4. Bayar menggunakan Snap URL/Token di [Midtrans Payment Simulator](https://simulator.sandbox.midtrans.com/).
5. Verifikasi status pesanan berubah menjadi `PROCESSING`, lalu login sebagai `owner.gadgeton@larisin.com` / `Password123!` untuk memproses hingga `PACKED` → `SHIPPED` → `DELIVERED`.

---

## 5. Dampak Data, Header & State

- **PostgreSQL Volume (`postgres-data`)**: `infra-monolith/init-db.sql` hanya berjalan saat volume kosong pertama kali, menciptakan 9 database (`larisin_users` s.d. `larisin_chats`) dan 9 user `svc_*`.
- **Prisma Generated Clients**: `npm run prisma:generate` menghasilkan 9 paket `@prisma/client-<module>` di `node_modules/`.
- **Master Data**: 7 seeder mengisi `60` user, `38` provinsi, `30` toko, `~480` produk, `4` voucher, `8` ulasan, dan `25` artikel blog; sementara `larisin_payments`, `larisin_chats`, dan `larisin_notifications` tetap bersih.

---

## 6. Skenario Error, Edge Cases & Mitigasi (Troubleshooting)

| Gejala Error | Penyebab | Solusi |
|---|---|---|
| `ECONNREFUSED 127.0.0.1:5433` | Container `postgres` belum menyala atau mapping port `5433:5432` gagal. | Jalankan `docker compose -f infra-monolith/docker-compose.yml up -d postgres redis` dan cek status `healthy` via `docker ps`. |
| Windows PowerShell: `npx.ps1 cannot be loaded because running scripts is disabled` | ExecutionPolicy Windows memblokir skrip `.ps1`. | Gunakan `npx.cmd` alih-alih `npx` (mis. `npx.cmd tsx --env-file=.env scripts/seed/run-all.ts`), atau gunakan `npm run seed`. |
| Server berjalan di port `8000` bukan `8010` | Berkas `.env` belum dibuat sehingga `src/main.ts:106` memakai fallback `8000`. | Jalankan `cp .env.example .env` dan pastikan `PORT=8010` terisi. |
| Standalone seed menulis ke DB salah / koneksi ditolak | Menjalankan `npx tsx scripts/seed/seed-vendor.ts` tanpa `--env-file=.env`. | Selalu sertakan `--env-file=.env` atau jalankan lewat `npm run seed -- vendor`. |
| `node scripts/push-schemas.mjs` gagal di 1 skema tetapi CI tetap hijau | `scripts/push-schemas.mjs:44-46` menangkap error dengan `console.error` tanpa `process.exit(1)`. | Periksa output log setiap skema untuk memastikan ke-9 pesan `Successfully pushed ...` muncul! |

> [!WARNING] Implementation Note — Peringatan `--accept-data-loss` pada `docker-entrypoint.sh` & `push-schemas.mjs`
> Baik `docker-entrypoint.sh:40-48` (saat `AUTO_MIGRATE=true`) maupun `scripts/push-schemas.mjs:38` mengeksekusi `prisma db push --accept-data-loss`. Flag ini sangat cocok untuk prototyping lokal, tetapi **berbahaya di produksi** karena dapat menghapus kolom/tabel berisi data nyata. Di environment staging/produksi, setel `AUTO_MIGRATE=false` dan gunakan migrasi SQL terkelola (`prisma migrate deploy`).

---

## 7. Implementasi & Referensi Kode

- Orkestrasi Docker lokal: `infra-monolith/docker-compose.yml`, `infra-monolith/init-db.sql`
- Container image & startup hooks: `Dockerfile`, `docker-entrypoint.sh`
- Schema push & seeder runner: `scripts/push-schemas.mjs`, `scripts/seed/run-all.ts`
- NPM scripts & env template: `package.json`, `.env.example`
- Detail lengkap seed data & 9 audit bug: [`../10-data-model/seeding-and-master-data.md`](../10-data-model/seeding-and-master-data.md)
