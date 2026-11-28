---
title: Panduan Local Setup & Konfigurasi Chat Module
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - src/main.ts
  - src/prisma/chat/schema.prisma
  - src/modules/chat/repository/chat-prisma.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/socket-auth.service.ts
  - scripts/push-schemas.mjs
  - scripts/test-ws.ts
---

# Panduan Local Setup & Konfigurasi Chat Module

Panduan *step-by-step* ini membantu developer menjalankan `ChatModule` di dalam `larisin-monolith` pada mesin lokal (Windows PowerShell maupun macOS/Linux Bash), termasuk konfigurasi database `larisin_chats`, Redis presence, File Gateway, serta verifikasi *smoke test* WebSocket coexistence.

## 1. Prasyarat Lokal

Pastikan layanan berikut sudah berjalan di mesin lokal Anda:

- **Node.js v24+** & npm (lihat `@types/node: ^24.0.0`, TypeScript 6, NestJS 12, Prisma 7.8.0 di `package.json`)
- **PostgreSQL 15+** berjalan di port `5433` (default `.env.example`) dengan database `larisin_chats`, `larisin_orders`, `larisin_users`, dan `larisin_vendors`
- **Redis 6+** berjalan di `localhost:6379` (wajib untuk presence, unread counter, typing indicator, access cache, dan video session)
- **File Gateway Service** (opsional jika hanya menguji chat teks; wajib pada `http://127.0.0.1:8001/api/v1` jika menguji upload lampiran media)

## 2. Variabel Environment untuk `ChatModule`

Salin `.env.example` menjadi `.env` di direktori `larisin-monolith/`, lalu verifikasi variabel kunci berikut:

| Variabel | Contoh Nilai Lokal | Keterangan |
| --- | --- | --- |
| `PORT` | `8010` (fallback `8000` di `src/main.ts:106`) | Port HTTP & Socket.IO monolith |
| `CHAT_DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/larisin_chats?schema=public` | Connection string khusus database `ChatModule` |
| `DB_POOL_MAX_CHAT` | `2` | Batas koneksi `pg.Pool` untuk `ChatPrismaService` (`chat-prisma.service.ts:22`) |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Instance Redis bersama untuk 8 pola key Chat |
| `ONLINE_PRESENCE_TTL` | `30` | TTL (detik) key `online:{userId}` di Redis (`redis.service.ts:70`) |
| `FILE_GATEWAY_BASE_URL` | `http://127.0.0.1:8001/api/v1` | Base URL layanan File Gateway |
| `CHAT_FILE_GATEWAY_TOKEN` | `<bearer-token-file-gateway>` | Token khusus folder `chats/*` (`chat.module.ts:32`) |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:4000` | Whitelist origin untuk B2C storefront & B2B portal |
| `JWT_SECRET` | `<minimal-32-karakter-acak>` | **WAJIB DITAMBAHKAN MANUAL** (lihat peringatan di bawah!) |

> [!CAUTION] Peringatan Kritis — `JWT_SECRET` Tidak Ada di `.env.example` (P1-7)
> File `.env.example` hanya mencantumkan `JWT_PRIVATE_KEY` dan `JWT_PUBLIC_KEY` (sisa konfigurasi RS256 lama), **padahal `JwtAuthGuard` (`jwt-auth.guard.ts:47`) dan `SocketAuthService` (`socket-auth.service.ts:73`) memverifikasi JWT secara HS256 menggunakan `JWT_SECRET`** dengan fallback hardcoded `'larisin-default-jwt-secret-2026'`.
>
> Untuk lokal dan staging/produksi, **selalu tambahkan `JWT_SECRET`** secara eksplisit di `.env` agar cocok dengan `AuthService` penandatangan token!

## 3. Langkah Setup & Menjalankan Server

### Windows (PowerShell)

```powershell
# 1. Masuk ke direktori monolith & salin environment
cd c:\Users\deddy\Documents\deddy\project\larisin\larisin-monolith
Copy-Item .env.example .env

# 2. Pastikan JWT_SECRET ditambahkan ke .env
Add-Content .env "`nJWT_SECRET=larisin-local-dev-jwt-secret-minimum-32-chars"

# 3. Install dependencies & generate semua Prisma client (termasuk @prisma/client-chat)
npm install
npm run prisma:generate

# 4. Push seluruh schema Prisma (termasuk src/prisma/chat/schema.prisma -> larisin_chats)
node scripts/push-schemas.mjs

# 5. (Opsional) Jalankan seeder user/vendor/order (catatan: ChatModule memiliki 0 seeder)
npm run seed

# 6. Jalankan monolith dalam mode watch
npm run start:dev
```

### macOS / Linux (Bash)

```bash
# 1. Masuk ke direktori monolith & salin environment
cd larisin-monolith
cp .env.example .env

# 2. Pastikan JWT_SECRET ditambahkan ke .env
echo 'JWT_SECRET=larisin-local-dev-jwt-secret-minimum-32-chars' >> .env

# 3. Install dependencies & generate Prisma clients
npm install
npm run prisma:generate

# 4. Push schema Prisma ke PostgreSQL
node scripts/push-schemas.mjs

# 5. Jalankan monolith
npm run start:dev
```

Jika hanya ingin memperbarui schema `ChatModule` tanpa menyentuh 8 modul lainnya:

```powershell
# Windows PowerShell — push schema Chat saja
$env:PRISMA_DB_URL = "postgresql://postgres:postgres@localhost:5433/larisin_chats?schema=public"
npx.cmd prisma db push --schema=src/prisma/chat/schema.prisma
npx.cmd prisma generate --schema=src/prisma/chat/schema.prisma
```

```bash
# Bash — push schema Chat saja
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_chats?schema=public" \
  npx prisma db push --schema=src/prisma/chat/schema.prisma
npx prisma generate --schema=src/prisma/chat/schema.prisma
```

## 4. Verifikasi Cepat (REST + WebSocket Coexistence Smoke Test)

### 4.1 Cek Boot Log Server

Saat `npm run start:dev` sukses, Anda harus melihat log berikut:

```text
[RedisService] Redis connected
[SocketIoAdapter] Initialized Socket.IO server on path '/socket.io/' (attached to Fastify HTTP server)
[ChatGateway] ✅ Chat WebSocket Gateway initialized on /socket.io/
Server is running on http://localhost:8010
```

### 4.2 Jalankan Smoke Test WebSocket Coexistence (`scripts/test-ws.ts`)

Skrip `scripts/test-ws.ts` menyalakan instance `NestFastifyApplication` terisolasi di port `9888` untuk memverifikasi tidak ada *upgrade collision* antara gateway chat dan `PaymentGateway` pada path `/socket.io/`:

```powershell
# Windows PowerShell
npx.cmd tsx scripts/test-ws.ts
```

```bash
# macOS / Linux Bash
npx tsx scripts/test-ws.ts
```

Output sukses yang diharapkan:

```text
4. WS Handshake Opened Successfully! (No upgrade collision!)
6. Received ACK for subscribeToOrder: 431[{"success":true,"data":{"orderId":"ord-123"}}]
7. SUCCESS! Verification complete.
```

### 4.3 Cek Endpoint REST Chat dengan JWT Lokal

Login menggunakan akun dev seeded (`seed-user.ts`, password default `Password123!`), lalu panggil `GET /api/v1/chat/unread-summary`:

```bash
curl -X GET "http://localhost:8010/api/v1/chat/unread-summary" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

## Dokumen Terkait

- [Indeks Referensi API](../30-api-reference/README.md)
- [Panduan Testing & Matriks QA](./testing.md)
- [Common Pitfalls (Bad vs Good)](./common-pitfalls.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
