---
title: Panduan Menambahkan Modul Baru di Larisin Modular Monolith
module: platform-core
doc_type: how-to
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/app.module.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - scripts/push-schemas.mjs
  - scripts/seed/run-all.ts
  - package.json
  - .env.example
---

# Panduan Menambahkan Modul Baru di Larisin Modular Monolith

Panduan ini menggantikan seluruh panduan pembuatan microservice terpisah di masa lalu dengan **resep 8 langkah standar** untuk menambahkan *bounded-context module* baru (misalnya calon `affiliate-module` di masa mendatang) langsung di dalam `larisin-monolith`.

---

## Ringkasan 8 Langkah Scaffolding Modul Baru

```mermaid
flowchart TD
    S1["1. Schema Prisma 7<br/>& Build Scripts"] --> S2["2. <Mod>PrismaService<br/>(Optimized Pool + Shutdown)"]
    S2 --> S3["3. Clean Architecture<br/>Folder Layout"]
    S3 --> S4["4. In-Process Contract<br/>(<MOD>_CONTRACT)"]
    S4 --> S5["5. Domain Events<br/>(EventEmitter2)"]
    S5 --> S6["6. Security, Guard<br/>& FileGateway Wiring"]
    S6 --> S7["7. Idempotent Seeder<br/>(scripts/seed/run-all.ts)"]
    S7 --> S8["8. Dokumentasi Modul<br/>(docs-project/_templates)"]
```

---

## Langkah 1: Buat Schema Prisma 7 Terisolasi & Daftarkan di Skrip

Setiap *bounded context* memiliki database PostgreSQL dan output Prisma Client sendiri agar batas data tetap bersih.

1. Buat berkas `src/prisma/<mod>/schema.prisma` dengan generator output unik (Prisma 7 tidak lagi menaruh `url` di dalam `schema.prisma`; koneksi CLI otomatis diselesaikan oleh `prisma.config.ts`):

```prisma
generator client {
  provider   = "prisma-client-js"
  engineType = "binary"
  output     = "../../../node_modules/@prisma/client-<mod>"
}

datasource db {
  provider = "postgresql"
}
```

2. Tambahkan `<MOD>_DATABASE_URL` dan `DB_POOL_MAX_<MOD>` ke `.env.example` dan `.env` lokal Anda, serta daftarkan pembuatan database `larisin_<mod>s` pada inisialisasi PostgreSQL Docker.
3. Tambahkan perintah `npx prisma generate --schema=src/prisma/<mod>/schema.prisma` ke script `"prisma:generate"` di `package.json`.
4. **Auto-Discovery Prisma 7 CLI (`prisma.config.ts` & `scripts/push-schemas.mjs`)**: Selama variabel environment mengikuti konvensi `<MOD>_DATABASE_URL` (contoh: `src/prisma/affiliate/schema.prisma` → `AFFILIATE_DATABASE_URL`), **tidak perlu lagi mengedit `prisma.config.ts` maupun `scripts/push-schemas.mjs`**. Jalankan langsung:
   - Local dev: `npx prisma db push --schema=src/prisma/<mod>/schema.prisma` atau `node scripts/push-schemas.mjs --only=<mod>`
   - Staging/Produksi: `npx prisma migrate deploy --schema=src/prisma/<mod>/schema.prisma`
   *(Jika nama env berbeda dari nama folder modul — seperti `product-catalog` → `PRODUCT_DATABASE_URL` — tambahkan alias di `PRISMA_SCHEMA_ENV_ALIASES` pada `src/core/database/prisma-config.resolver.ts`.)*

---

## Langkah 2: Buat `<Mod>PrismaService` Berbasis Pool Helper

Buat `src/modules/<mod>/repository/<mod>-prisma.service.ts` dengan memanfaatkan `createOptimizedPgPool`, `attachQueryPerformanceLogger`, dan `closePrismaAndPool` dari `src/core/database/`:

```ts
import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client-<mod>';
import { PrismaPg } from '@prisma/adapter-pg';
import type pg from 'pg';
import {
  createOptimizedPgPool,
  attachQueryPerformanceLogger,
  closePrismaAndPool,
} from '../../../core/database/index.js';

@Injectable()
export class ExamplePrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: pg.Pool;

  constructor() {
    const pool = createOptimizedPgPool({
      moduleName: 'example',
      connectionString: process.env.EXAMPLE_DATABASE_URL,
      defaultMax: 2,
    });
    const adapter = new PrismaPg(pool);
    super({
      adapter,
      log: [{ emit: 'event', level: 'query' }],
    });
    this.pool = pool;
    attachQueryPerformanceLogger(this, { moduleName: 'Example' });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await closePrismaAndPool(this, this.pool, 'Example');
  }
}
```

> [!IMPORTANT]
> Jika suatu modul memiliki beberapa sub-modul internal yang sah mengakses database yang sama, **ekspor `<Mod>PrismaService` sebagai satu singleton** dari satu modul database internal. Jangan pernah mendaftarkan class `<Mod>PrismaService` yang sama di `providers` lebih dari satu NestJS module karena akan menggandakan jumlah `pg.Pool`!

---

## Langkah 3: Susun Struktur Folder Clean Architecture

Ikuti tata letak standar di `src/modules/<mod>/`:

```text
src/modules/<mod>/
├── <mod>.module.ts
├── contract/
│   ├── <mod>.contract.ts        # Symbol/Token <MOD>_CONTRACT & interface I<Mod>Contract
│   └── <mod>-contract.impl.ts   # Implementasi kontrak yang di-export modul
├── controller/
│   └── <mod>.controller.ts      # HTTP routing, Guards, DTO validation
├── dto/
│   └── <mod>.dto.ts             # class-validator DTOs (@IsSafeStorageUrl, dll.)
├── repository/
│   ├── <mod>-prisma.service.ts  # Prisma 7 + pg.Pool
│   └── <mod>.repository.ts      # Query terenkapsulasi (opsional untuk domain kompleks)
├── service/
│   ├── <mod>.service.ts         # Logika bisnis murni & Decimal.js
│   └── <mod>.listener.ts        # @OnEvent(...) handler jika mendengarkan domain event
└── <mod>.service.spec.ts        # Unit test berbasis node:test
```

Daftarkan `<Mod>Module` ke array `imports` pada `src/app.module.ts`.

---

## Langkah 4: Definisikan In-Process Contract (`<MOD>_CONTRACT`)

Modul lain **tidak boleh** mengimpor `<Mod>PrismaService` secara langsung. Ekspor hanya kontrak interface yang sempit dan stabil (contoh pola dari `src/modules/order/contract/order.contract.ts`):

```ts
// src/modules/<mod>/contract/<mod>.contract.ts
export const EXAMPLE_CONTRACT = 'EXAMPLE_CONTRACT';

export interface ExampleSummarySnapshot {
  id: string;
  status: string;
}

export interface IExampleContract {
  getSummaryById(id: string): Promise<ExampleSummarySnapshot | null>;
}
```

Di `<mod>.module.ts`, bind dan ekspor **hanya** token kontrak tersebut:

```ts
providers: [
  ExamplePrismaService,
  ExampleService,
  {
    provide: EXAMPLE_CONTRACT,
    useClass: ExampleContractImpl,
  },
],
exports: [EXAMPLE_CONTRACT],
```

---

## Langkah 5: Desain Domain Events (`EventEmitter2`) Tanpa Orphan Events

Untuk komunikasi asinkron lintas modul:

1. Gunakan penamaan event berpola `<domain>.<entity>.<past_tense_verb>` (contoh: `order.completed`, `vendor.activity.logged`).
2. Definisikan interface TypeScript payload event secara eksplisit di dalam modul penerbit.
3. **Hindari orphan events**: Setiap event yang dipancarkan via `this.eventEmitter.emit(...)` harus didokumentasikan dan memiliki setidaknya satu listener `@OnEvent(...)` yang terverifikasi, atau dicatat jelas bila baru dipersiapkan untuk fase berikutnya.
4. Untuk audit aktivitas toko, selalu gunakan `ShopAuditPublisher` (`src/core/audit/shop-audit.publisher.ts`) daripada memancarkan string event mentah secara manual.

---

## Langkah 6: Pasang Security, RBAC, dan File Gateway Wiring

1. **Autentikasi & Otorisasi**:
   - Impor `AuthModule` jika endpoint memerlukan `JwtAuthGuard` / `OptionalJwtAuthGuard`.
   - Pasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: '<domain>:<verb>', isTenantSpecific: true | false })`.
   - Jika endpoint memerlukan izin baru, tambahkan izin tersebut ke skrip migrasi taksonomi izin (`scripts/migrate/`) dan [Katalog Permission](../../user-module/40-security/permission-catalog.md).
2. **Media Upload Terpisah**:
   - Impor `FileGatewayModule.register('<MOD>_FILE_GATEWAY_TOKEN')` di `<mod>.module.ts` dan tambahkan `<MOD>_FILE_GATEWAY_TOKEN` ke `.env.example`.
   - Gunakan `FileUploaderService.uploadWithPolicy()` + `MediaUploadRateLimiter.enforce(userId)` — **jangan** memakai method legacy `uploadImageFromRequest` / `uploadGenericFileFromRequest`.
   - Lindungi semua kolom URL media di DTO dengan `@IsSafeStorageUrl()`.
3. **Cron / Scheduler**:
   - Jika modul membutuhkan `@Cron(...)`, gunakan decorator `@nestjs/schedule` tanpa memanggil `ScheduleModule.forRoot()` ulang di feature module (konsolidasikan `ScheduleModule.forRoot()` cukup sekali di `AppModule`).

---

## Langkah 7: Buat Idempotent Seeder

1. Tambahkan berkas `scripts/seed/seed-<mod>.ts` yang seluruh operasinya **idempoten** (gunakan `upsert` berbasis deterministic ID yang konsisten lintas database, mis. `prd_v001_001` — jangan mencampur format ber-padding dan tanpa padding).
2. Gunakan `PrismaPg` + `pg.Pool` dan pastikan menutup `await prisma.$disconnect()` serta `await pool.end()` pada blok `finally`.
3. Daftarkan `'seed-<mod>.ts'` pada array `seeds` di `scripts/seed/run-all.ts` sesuai urutan dependensi domain (setelah `seed-user.ts` / `seed-vendor.ts` / `seed-product.ts` jika merujuk ID mereka).

---

## Langkah 8: Buat Dokumentasi Modul di `docs-project/<mod>-module/`

Sebelum PR di-merge, siapkan dokumentasi modul dengan menyalin struktur dari direktori template [`docs-project/_templates/`](../../_templates/module-readme.md):

- `README.md` (berbasis [`module-readme.md`](../../_templates/module-readme.md))
- `00-overview/architecture.md`
- `10-data-model/database-schema.md`
- `20-business-flows/` (berbasis [`business-flow.md`](../../_templates/business-flow.md))
- `30-api-reference/` (berbasis [`api-endpoint.md`](../../_templates/api-endpoint.md))
- `40-security/security-controls.md`
- `90-decisions/` (berbasis [`adr.md`](../../_templates/adr.md))
- `99-history/` (berbasis [`history-record.md`](../../_templates/history-record.md))

---

## Dokumen Terkait

- [Junior Developer Onboarding](./junior-developer-onboarding.md)
- [Testing & Scripts Reference](./testing-and-scripts-reference.md)
- [Common Pitfalls (Bad vs Good)](./common-pitfalls.md)
- [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md)
