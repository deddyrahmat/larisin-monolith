---
title: Referensi Testing, Package Scripts, dan Utilitas scripts/
module: platform-core
doc_type: how-to
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - package.json
  - scripts/push-schemas.mjs
  - scripts/test-auth-modular.ts
  - scripts/test-ws.ts
  - scripts/migrate/01-add-order-process-permissions.ts
  - scripts/migrate/02-full-permission-taxonomy.ts
  - scripts/seed/copy-seeds.mjs
  - scripts/seed/run-all.ts
  - scripts/seed/seed-blog.ts
  - scripts/seed/seed-order.ts
  - scripts/seed/seed-product.ts
  - scripts/seed/seed-review.ts
  - scripts/seed/seed-user-regions.ts
  - scripts/seed/seed-user.ts
  - scripts/seed/seed-vendor.ts
  - scripts/seed/fixtures/indonesia-regions.json
  - src/core/guards/permissions.guard.spec.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.spec.ts
  - src/core/security/api-rate-limit.guard.spec.ts
  - src/modules/auth/auth.session.spec.ts
  - src/modules/media/media.controller.spec.ts
---

# Referensi Testing, Package Scripts, dan Utilitas `scripts/`

Dokumen ini menjadi katalog lengkap seluruh perintah `package.json`, cara menjalankan **5 unit test `node:test`** dan **2 skrip uji standalone**, serta inventaris lengkap **seluruh 15 berkas di dalam `larisin-monolith/scripts/`**.

---

## 1. Referensi Lengkap `package.json` Scripts

Seluruh 12 script yang terdaftar di `package.json` (baris `9–22`):

| Perintah `npm run ...` | Eksekusi Aktual di `package.json` | Fungsi & Kapan Digunakan |
| :--- | :--- | :--- |
| `postinstall` | `npm run prisma:generate` | Otomatis dijalankan setelah `npm install` agar 9 Prisma Client selalu tersedia. |
| `prisma:generate` | `npx prisma generate --schema=...` (beruntun untuk 9 schema) | Membangkitkan seluruh 9 `@prisma/client-*` (`user`, `vendor`, `product-catalog`, `order`, `payment`, `blog`, `chat`, `notification`, `review`). |
| `typecheck` | `tsc --noEmit` | Memeriksa seluruh tipe TypeScript tanpa menghasilkan file output `dist/`. Wajib dijalankan sebelum PR. |
| `build` | `npm run prisma:generate && nest build` | Generate 9 Prisma Client lalu kompilasi NestJS ke folder `dist/`. |
| `deploy` | `nest deploy` | Command bawaan NestJS CLI / Mau deployment. |
| `seed` | `npx tsx --env-file=.env scripts/seed/run-all.ts` | Menjalankan orchestrator seeding master data dengan memuat `.env` otomatis. Mendukung filter argumen, mis. `npm run seed -- vendor product`. |
| `format` | `prettier --write "src/**/*.ts" "test/**/*.ts"` | Memformat kode TypeScript menggunakan Prettier. |
| `start` | `nest start` | Menjalankan server monolith satu kali (tanpa hot-reload). |
| `start:dev` | `nest start --watch` | Menjalankan server monolith dalam mode pengembangan dengan file watcher. |
| `start:debug` | `nest start --debug --watch` | Menjalankan server monolith dengan Node inspector aktif untuk debugging. |
| `start:prod` | `node dist/main` | Menjalankan hasil kompilasi produksi di `dist/main.js`. |
| `lint` | `oxlint --type-aware src/ test/` | Menjalankan static analysis cepat berbasis Oxlint dengan *type-aware rules*. |

---

## 2. Menjalankan 5 Unit Test (`node:test`) & 2 Standalone Scripts

Saat ini terdapat **5 berkas unit test `.spec.ts`** di dalam `src/` yang seluruhnya menggunakan runner bawaan Node.js (`import { describe, it } from 'node:test'` dan `node:assert/strict`):

| # | Path Berkas Test | Cakupan Pengujian |
| :-: | :--- | :--- |
| 1 | `src/core/guards/permissions.guard.spec.ts` | Evaluasi `PermissionsGuard` dan *Strict Portal Segregation* (`portal-policy.ts`). |
| 2 | `src/core/infrastructure/file-gateway/media-upload.policy.spec.ts` | Deteksi magic-bytes (JPEG/PNG/WEBP/PDF), penolakan SVG XSS/EXE spoofing, dimensi gambar, dan `isValidSafeStorageUrl()`. |
| 3 | `src/core/security/api-rate-limit.guard.spec.ts` | Klasifikasi 5 tier `ApiRateLimitGuard`, `resolveTrustedClientIp()` anti-spoofing, header `X-RateLimit-*`, dan `Retry-After` pada `GlobalExceptionFilter`. |
| 4 | `src/modules/auth/auth.session.spec.ts` | `GET /api/v1/auth/session` (*Zero-401 Silent Probe*), model 3-cookie B2C/B2B, dan refresh otomatis tanpa DB hit untuk guest. |
| 5 | `src/modules/media/media.controller.spec.ts` | Validasi context upload `MediaController`, anti-IDOR `UserMediaController`, `VendorMediaController`, dan `MediaUploadRateLimiter`. |

### Perintah Menjalankan 5 Unit Test

**Windows (PowerShell):**

```powershell
npx.cmd tsx --test `
  src/core/guards/permissions.guard.spec.ts `
  src/core/infrastructure/file-gateway/media-upload.policy.spec.ts `
  src/core/security/api-rate-limit.guard.spec.ts `
  src/modules/auth/auth.session.spec.ts `
  src/modules/media/media.controller.spec.ts
```

**Linux / macOS (Bash):**

```bash
npx tsx --test \
  src/core/guards/permissions.guard.spec.ts \
  src/core/infrastructure/file-gateway/media-upload.policy.spec.ts \
  src/core/security/api-rate-limit.guard.spec.ts \
  src/modules/auth/auth.session.spec.ts \
  src/modules/media/media.controller.spec.ts
```

### Perintah Menjalankan 2 Skrip Verifikasi Standalone

1. **Verifikasi Modular Auth Suite (`scripts/test-auth-modular.ts`)** — Menguji 11 skenario in-memory (issue token, Refresh Token Rotation, deteksi pencurian token, brute-force lockout 15 menit, seamless registration, duplicate email, rate limit registrasi, translasi `P2002`, alur OTP, dan `IAuthContract`):

```powershell
# Windows (PowerShell)
npx.cmd tsx scripts/test-auth-modular.ts
```

```bash
# Linux / macOS (Bash)
npx tsx scripts/test-auth-modular.ts
```

2. **Verifikasi WebSocket Fastify Upgrade (`scripts/test-ws.ts`)** — Menyalakan `NestFastifyApplication` sementara di port `9888` dengan `SocketIoAdapter`, `PaymentGateway`, dan `MockChatGateway`, lalu menguji handshake WebSocket & ACK `subscribeToOrder`:

```powershell
# Windows (PowerShell)
npx.cmd tsx scripts/test-ws.ts
```

```bash
# Linux / macOS (Bash)
npx tsx scripts/test-ws.ts
```

---

## 3. Katalog Lengkap 15 Berkas di `larisin-monolith/scripts/`

Seluruh berkas yang ada di dalam `scripts/` per `2026-11-28`:

| # | Path Berkas | Kategori | Fungsi Utama & Catatan Penting |
| :-: | :--- | :--- | :--- |
| 1 | `scripts/push-schemas.mjs` | Schema Sync (Dev) | Memindai seluruh `src/prisma/*/schema.prisma` secara otomatis dan menjalankan `prisma db push` (memanfaatkan auto-resolver `prisma.config.ts`). Mendukung `--only=<mod1,mod2>` dan `--accept-data-loss` opt-in, memblokir `NODE_ENV=production`, serta mengembalikan exit code `1` saat gagal. |
| 2 | `scripts/test-auth-modular.ts` | Verification Script | Suite 11 uji fungsional modular Auth menggunakan mock Redis dan mock Prisma (tanpa butuh DB/Redis aktif). |
| 3 | `scripts/test-ws.ts` | Verification Script | Uji integrasi handshake Socket.IO + `SocketIoAdapter` pada Fastify (membutuhkan port `9888` bebas). |
| 4 | `scripts/migrate/01-add-order-process-permissions.ts` | Data Migration | Upsert izin `order:process`, `order:ship`, dan `order:cancel` ke `larisin_users` lalu memasangkannya ke role `Vendor Owner`. Jalankan dengan `npx tsx --env-file=.env ...`. |
| 5 | `scripts/migrate/02-full-permission-taxonomy.ts` | Data Migration | Menyelaraskan seluruh taksonomi Global & Tenant Permissions (39 global + 19 tenant) ke role `Super Admin`, `Customer`, `Vendor Owner`, dan `Vendor Staff`. |
| 6 | `scripts/seed/copy-seeds.mjs` | Legacy Migration Tool | **Usang / Obsolete** — skrip satu kali peninggalan migrasi yang menyalin file seed dari folder sibling `../microservice-larisin` dan menimpa `run-all.ts`. **Jangan dijalankan lagi.** |
| 7 | `scripts/seed/run-all.ts` | Seed Orchestrator | Menjalankan 7 skrip seed berurutan (`user` → `user-regions` → `vendor` → `product` → `order` → `review` → `blog`). Mendukung filter CLI (`--only=user,regions` atau argumen posisi). |
| 8 | `scripts/seed/seed-user.ts` | Module Seeder | Mengisi `larisin_users`: role dasar, permission, akun Super Admin (`INITIAL_ADMIN_EMAIL`), akun buyer, dan akun pemilik vendor. |
| 9 | `scripts/seed/seed-user-regions.ts` | Module Seeder | Memuat fixture `indonesia-regions.json` ke tabel `regions_provinces`, `regions_regencies`, `regions_districts`, dan `regions_villages` di `larisin_users`. |
| 10 | `scripts/seed/seed-vendor.ts` | Module Seeder | Mengisi `larisin_vendors`: data toko (`shp_vendor_001` dst.), kurir toko, dan wallet seller. |
| 11 | `scripts/seed/seed-product.ts` | Module Seeder | Mengisi `larisin_products`: kategori, subkategori, banner promo, dan produk (`prd_v001_001` dst.) beserta varian dan gambar. |
| 12 | `scripts/seed/seed-order.ts` | Module Seeder | Mengisi `larisin_orders`: voucher platform/toko dan data baseline order. |
| 13 | `scripts/seed/seed-review.ts` | Module Seeder | Mengisi `larisin_reviews`: ulasan contoh pembeli beserta balasan penjual. |
| 14 | `scripts/seed/seed-blog.ts` | Module Seeder | Mengisi `larisin_blogs`: kategori artikel, artikel editorial, dan daftar produk tersemat (`productEmbedIds`). |
| 15 | `scripts/seed/fixtures/indonesia-regions.json` | Seed Fixture | Data referensi administratif Indonesia offline yang dibaca oleh `seed-user-regions.ts` (berisi aktual **38 provinsi, 38 kabupaten/kota, 49 kecamatan, dan 31 kelurahan/desa**). |

---

## 4. Catatan Kesenjangan Tooling & CI

> [!WARNING] Implementation Note
> Beberapa kesenjangan tooling yang terverifikasi di repositori saat ini perlu diperhatikan developer:
>
> 1. **Tidak Ada Script `"test"` di `package.json`**: Meskipun terdapat 5 file `.spec.ts` berbasis `node:test`, `package.json` belum mendefinisikan script `"test"`. Jalankan perintah `npx tsx --test ...` pada Bagian 2 secara eksplisit sampai script `"test"` ditambahkan.
> 2. **Tidak Ada Workflow CI (`.github/workflows/`)**: Repositori belum memiliki pipeline CI otomatis untuk menegakkan `typecheck`, `lint`, dan unit test pada setiap Pull Request. Verifikasi manual sebelum PR menjadi tanggung jawab mutlak author dan reviewer.
> 3. **Dual Lockfiles (`pnpm-lock.yaml` dan `package-lock.json`)**: Kedua lockfile berada bersamaan di root `larisin-monolith/`. Jangan mencampur instalasi paket antara `pnpm` dan `npm` tanpa menyelaraskan lockfile agar versi dependensi (terutama Prisma 7 dan NestJS 12) tidak mengalami drift.
> 4. **Skrip Usang `scripts/seed/copy-seeds.mjs`**: Jangan pernah mengeksekusi `copy-seeds.mjs` karena akan mencari direktori legacy `../microservice-larisin` dan **menimpa `scripts/seed/run-all.ts`** dengan template lama yang kehilangan fitur filter CLI!
> 5. **Perilaku `scripts/push-schemas.mjs` & `prisma.config.ts` (Diperbarui 2026-12-05)**: `prisma.config.ts` kini otomatis memetakan `--schema=src/prisma/<mod>/schema.prisma` ke `<MOD>_DATABASE_URL` (`process.env` terlebih dahulu, lalu fallback `.env`; tetap menghormati `PRISMA_DB_URL` bila diset eksplisit). `scripts/push-schemas.mjs` tidak lagi memaksa `--accept-data-loss`, menolak berjalan di `NODE_ENV=production`, dan mengembalikan exit code `1` bila ada kegagalan.

---

## Dokumen Terkait

- [Fresh Bootstrap & Docker Seeding](../20-business-flows/fresh-bootstrap-and-docker-seeding.md)
- [Seeding & Master Data](../10-data-model/seeding-and-master-data.md)
- [Common Pitfalls (Bad vs Good)](./common-pitfalls.md)
- [Platform Security Controls & Tech Debt Backlog](../40-security/security-controls.md)
