# 🚀 Larisin Monolith Infrastructure & Runtime (Node.js 24 LTS)

> **Standard Arsitektur**: Enterprise Modular Monolith (Clean Architecture & Separation of Concerns)  
> **Runtime Environment**: Docker Containerized **Node.js 24 LTS** (`node:24-slim`)  
> **Target Penggunaan**: Local Development (Hot-Reload) & Production-Ready Deployment  

---

## 1. Overview & Filosofi Desain

Infrastruktur ini didesain khusus untuk modular monolith Larisin dengan prinsip:
1. **Zero Host Dependency**: Laptop developer tidak perlu menginstal Node.js versi tertentu. Seluruh stack (Node 24 LTS, PostgreSQL 16, Redis 7) berjalan terisolasi di dalam Docker.
2. **Clean Architecture & Separation of Concerns**: Logika bisnis domain tetap 100% runtime-agnostic. Komunikasi antar-modul berjalan in-process via `@nestjs/event-emitter` (`EventEmitter2`) tanpa broker Kafka eksternal yang boros memori.
3. **Standar Keamanan 2026**: Menggunakan base image `node:24-slim` terbaru yang selalu diperbarui dengan security patches OpenSSL 3.0 dan glibc, dijalankan dengan user non-root (`node`).
4. **Reliable Email & OTP Delivery**: Terhubung langsung ke **Mailtrap Sandbox** (`sandbox.smtp.mailtrap.io:2525`) untuk menangkap email transaksional dan OTP tanpa risiko kebocoran publik maupun beban container mock mail lokal.

---

## 2. Struktur Stack Layanan

| Container Name | Service | Image | Port Host | Port Container | Fungsi |
|---|---|---|---|---|---|
| `larisin-monolith-app` | Monolith App | `infra-monolith-app` (Node 24 LTS) | **`8010`** | `8010` | REST API Engine, Fastify, WebSocket & Scheduled Jobs |
| `larisin-monolith-postgres` | PostgreSQL 16 | `postgres:16-alpine` | **`5433`** | `5432` | Database engine untuk 9 modul terisolasi |
| `larisin-monolith-redis` | Redis 7 | `redis:7-alpine` | **`6379`** | `6379` | Cache distributed, online presence, distributed locks |
| *(External Cloud)* | Mailtrap Sandbox | SaaS SMTP | — | `2525` | Virtual inbox cloud untuk inspeksi email & OTP |

---

## 3. Quick Start — Development Mode (Hot-Reload)

Mode development dilengkapi dengan live file watching (hot-reload), auto-migration skema database, dan toolchain TypeScript.

### Langkah 1: Siapkan Environment Variable
Pastikan file `.env` sudah ada di folder root monolith:
```bash
cp infra-monolith/.env.example .env
```

### Langkah 2: Jalankan Stack Container Development
```bash
cd larisin-monolith
docker compose -f infra-monolith/docker-compose.yml up -d
```

### Langkah 3: Pantau Startup Log
```bash
docker compose -f infra-monolith/docker-compose.yml logs -f app
```
*Entrypoint script akan otomatis:*
- Menunggu PostgreSQL dan Redis hingga berstatus healthy (PONG).
- Melakukan sinkronisasi skema Prisma ke 9 database domain (`larisin_users`, `larisin_vendors`, dll).
- Menjalankan NestJS dalam watch mode (`npm run start:dev`).

API server siap diakses di: **`http://localhost:8010`**

---

## 4. Database Seeding (Master Data Baseline)

Database seeding dapat dijalankan dengan dua cara yang aman dan *idempotent*:

### Cara A: On-Demand Manual Seeding (Direkomendasikan)
Eksekusi langsung perintah seed di dalam container aplikasi:

```bash
# Seed seluruh 7 modul (User, Region, Vendor, Product, Order, Review, Blog)
docker compose -f infra-monolith/docker-compose.yml exec app npm run seed

# Atau selective seeding modul tertentu saja (misal: user dan vendor):
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts user vendor
```

### Cara B: Automated Seeding Saat Booting
Ubah environment variable `AUTO_SEED` menjadi `true` pada `infra-monolith/docker-compose.yml`:
```yaml
environment:
  - AUTO_MIGRATE=true
  - AUTO_SEED=true
```
Saat container pertama kali dinyalakan, entrypoint script akan otomatis mengeksekusi full seeding ke 9 database.

---

## 5. Quick Start — Production Mode

Mode production menggunakan multi-stage build yang sangat efisien:
- Kode TypeScript dikompilasi ke JavaScript murni di stage `builder`.
- Stage runtime `production` dijalankan dengan user non-root `node` tanpa `devDependencies`.
- Zero compiler overhead & minimal image size.

### Build & Jalankan Production Container:
```bash
cd larisin-monolith
docker compose -f infra-monolith/docker-compose.prod.yml up -d --build
```

### Pantau Log Production:
```bash
docker compose -f infra-monolith/docker-compose.prod.yml logs -f app
```

### Hentikan Stack Production:
```bash
docker compose -f infra-monolith/docker-compose.prod.yml down
```

---

## 6. Navigasi Dokumentasi Lengkap

1. [01 — Architecture Overview](./01-architecture.md) — Arsitektur detail, event-driven in-process, dan isolasi database.
2. [02 — Local Setup Guide](./02-local-setup.md) — Panduan mendalam workflow developer, port mapping, dan debugging.
3. [03 — Maintenance & Operations](./03-maintenance.md) — Prosedur backup, reset database, dan health checks.
4. [04 — Troubleshooting Guide](./04-troubleshooting.md) — Penanganan error port collision, Prisma sync, dan Docker caching.
