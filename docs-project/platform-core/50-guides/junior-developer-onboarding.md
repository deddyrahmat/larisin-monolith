---
title: Panduan Onboarding Junior Developer — Larisin Modular Monolith
module: platform-core
doc_type: how-to
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/error-codes.ts
  - src/core/database/database-pool.helper.ts
  - src/core/guards/permissions.guard.ts
  - package.json
  - .env.example
---

# Panduan Onboarding Junior Developer — Larisin Modular Monolith

Selamat datang di tim engineering **Larisin**! Dokumen ini adalah buku pegangan onboarding modern untuk *Junior Developer* dan anggota tim baru yang menyarikan seluruh prinsip abadi dari kurikulum engineering Larisin ke dalam arsitektur aktual **Larisin Modular Monolith 2026**.

**Tech Stack Aktual (`package.json`):**

- **Runtime & Bahasa**: Node.js (`@types/node` v24) + TypeScript 6 (`"type": "module"` ESM — import lokal wajib memakai akhiran `.js`).
- **Framework HTTP & Realtime**: NestJS 12 (`@nestjs/platform-fastify`), Fastify (`@fastify/cookie`, `@fastify/multipart`), dan Socket.IO (`SocketIoAdapter`).
- **Database & ORM**: PostgreSQL (1 engine, 9 database terisolasi) + Prisma 7 dengan driver adapter `@prisma/adapter-pg` dan `pg.Pool`.
- **Caching & Eventing**: Redis (`ioredis` v6) + in-process `EventEmitter2` (`EventEmitterModule.forRoot({ wildcard: true })`).
- **Presisi Finansial & Kualitas Kode**: `decimal.js`, `class-validator`, `oxlint --type-aware`, `prettier`, dan `node:test`.

---

## 1. Peta Belajar Hari 1–5 (Day 1–5 Learning Path)

Ikuti jalur pembelajaran bertahap berikut agar Anda memahami fondasi platform sebelum mengambil tiket sprint pertama:

```mermaid
flowchart LR
    D1["Hari 1: Setup Lokal<br/>& Arsitektur Monolith"] --> D2["Hari 2: Database Pooling,<br/>Prisma 7 & Seeding"]
    D2 --> D3["Hari 3: HTTP Lifecycle,<br/>Error Contract & Media"]
    D3 --> D4["Hari 4: Security, RBAC<br/>& Rate Limiting"]
    D4 --> D5["Hari 5: Eksplorasi 9 Modul<br/>& Tiket PR Pertama"]
```

### Hari 1 — Arsitektur Monolith & Bootstrap Lokal

1. Pahami batas antar modul dan lapisan `src/core/` melalui [Arsitektur Platform Core](../00-overview/architecture.md) dan [Glosarium Platform](../00-overview/glossary.md).
2. Jalankan infrastruktur Docker lokal (PostgreSQL + Redis), siapkan `.env`, generate 9 Prisma client, push skema, dan seed master data lewat panduan [Fresh Bootstrap & Docker Seeding](../20-business-flows/fresh-bootstrap-and-docker-seeding.md).
3. Pelajari mengapa Larisin memilih Modular Monolith pada [ADR-0001: Modular Monolith & Asymmetric DB Pooling](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md).

### Hari 2 — Isolasi 9 Database, Prisma 7, dan Seeding

1. Pahami cara kerja `createOptimizedPgPool()` dan `attachQueryPerformanceLogger()` di [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md).
2. Pelajari urutan dependensi master data di [Seeding & Master Data](../10-data-model/seeding-and-master-data.md).
3. Verifikasi perintah `npm run prisma:generate`, `npm run typecheck`, dan `npm run seed` melalui [Testing & Scripts Reference](./testing-and-scripts-reference.md).

### Hari 3 — Request Lifecycle, Standardized Response, dan Media Pipeline

1. Pelajari alur `ValidationPipe` → `ResponseInterceptor` → `GlobalExceptionFilter` di [Request Lifecycle & Error Handling](../20-business-flows/request-lifecycle-and-error-handling.md).
2. Pahami pemisahan unggah media (*decoupled upload*) menuju File Gateway MinIO di [Media Upload & File Gateway Pipeline](../20-business-flows/media-upload-and-file-gateway-pipeline.md) dan kontrak endpointnya di [API Reference Platform Core](../30-api-reference/README.md).
3. Baca standar integrasi klien frontend di [Universal Media & API Client Standards](../60-frontend-integration/universal-media-and-api-client-standards.md).

### Hari 4 — Keamanan, RBAC, Rate Limiting, dan Operasional

1. Pahami 3 lapis pertahanan trafik di [Rate Limiting & Cyber Defense](../40-security/rate-limiting-and-cyber-defense.md).
2. Pahami kontrol OWASP, `@IsSafeStorageUrl()`, `PermissionsGuard`, dan daftar utang teknis keamanan saat ini di [Platform Security Controls](../40-security/security-controls.md).
3. Pelajari *Readiness Gate*, *Graceful Shutdown*, dan prosedur insiden di [Incident Response & Operations](../40-security/incident-response-and-operations.md).

### Hari 5 — Peta 9 Modul Domain Aktif & PR Pertama

Jelajahi dokumentasi modul yang menjadi area tugas Anda, lalu pelajari cara menambah modul baru di [Adding a New Monolith Module](./adding-a-new-monolith-module.md) serta hindari jebakan umum di [Common Pitfalls](./common-pitfalls.md):

| Modul Domain | Status | Dokumentasi Resmi |
| :--- | :---: | :--- |
| **User, Auth & IAM** | Aktif | [User Module Docs](../../user-module/README.md) |
| **Vendor, Shop & Wallet** | Aktif | [Vendor Module Docs](../../vendor-module/README.md) |
| **Product Catalog, Category & Banner** | Aktif | [Product Catalog Module Docs](../../product-catalog-module/README.md) |
| **Order, Cart, Voucher & Dispute** | Aktif | [Order Module Docs](../../order-module/README.md) |
| **Payment & Midtrans (Snap + IRIS)** | Aktif | [Payment Module Docs](../../payment-module/README.md) |
| **Notification & OTP** | Aktif | [Notification Module Docs](../../notification-module/README.md) |
| **Chat & Realtime Presence** | Aktif | [Chat Module Docs](../../chat-module/README.md) |
| **Review & Rating** | Aktif | [Review Module Docs](../../review-module/README.md) |
| **Blog & Editorial** | Aktif | [Blog Module Docs](../../blog-module/README.md) |
| **Affiliate Program** | *Planned (RFC v3.0)* | Direktori rencana `docs-project/affiliate-module/` (belum diimplementasikan di `src/`) |

---

## 2. Clean Architecture & Separation of Concerns di Monolith

Setiap modul domain di `src/modules/<module>/` wajib memisahkan tanggung jawab secara ketat agar tetap mudah diuji, dirawat, dan siap diekstrak bila diperlukan:

```mermaid
flowchart LR
    HTTP["HTTP Request / WS Event"] --> Ctrl["controller/<br/>(Validasi DTO, Guard, Routing)"]
    Ctrl --> Svc["service/<br/>(Aturan Bisnis, Decimal.js, Audit)"]
    Svc --> Repo["repository/<br/>(<Mod>PrismaService - DB Sendiri)"]
    Svc --> Contract["contract/<br/>(I<Other>Contract - Sync In-Process)"]
    Svc --> Events["EventEmitter2<br/>(Domain Events Async Lokal)"]
```

- **`controller/`**: Hanya menerima input HTTP/WS, menerapkan guard (`JwtAuthGuard`, `PermissionsGuard`), memvalidasi DTO (`class-validator`), lalu mendelegasikan proses ke service. **Dilarang** menaruh query Prisma atau logika bisnis berat di controller.
- **`service/`**: Pusat aturan bisnis, kalkulasi finansial (`decimal.js`), validasi invariant, pemanggilan kontrak modul lain, dan penerbitan event audit (`ShopAuditPublisher`).
- **`repository/`**: Enkapsulasi `<Mod>PrismaService` dan query spesifik database milik modul itu sendiri.
- **`contract/`**: Interface TypeScript + DI token (`<MOD>_CONTRACT`) sebagai satu-satunya pintu komunikasi sinkron antar modul di dalam memori proses.
- **`EventEmitter2`**: Saluran komunikasi asinkron *decoupled* untuk reaksi lintas modul (contoh: notifikasi, log aktivitas toko `vendor.activity.logged`, sinkronisasi rating).

---

## 3. 10 Golden Rules Larisin Monolith 2026

1. **Zero Direct Cross-Database Access**: Sebuah modul dilarang keras mengimpor `*PrismaService` milik domain lain. Gunakan In-Process Contract (`IUserContract`, `IVendorContract`, `IOrderContract`, dll.) atau `EventEmitter2`.
2. **Satu Singleton Pool per Database**: Jangan mendaftarkan ulang `*PrismaService` yang sama di array `providers` beberapa modul (menghindari duplikasi `pg.Pool`). Ekspor dari satu modul pemilik.
3. **Selalu Gunakan `AppException` + `ErrorCode`**: Lempar subclass `AppException` (`BadRequestAppException`, `NotFoundAppException`, `ForbiddenAppException`, dll.) dari `src/core/exceptions/app.exception.ts` — bukan raw NestJS `BadRequestException` — agar `error.code` di JSON konsisten dan terprediksi.
4. **Biarkan `ResponseInterceptor` Membungkus Envelope HTTP**: Kembalikan payload bersih (atau `{ data, message, meta }`) dari controller; jangan membuat format envelope ad-hoc yang tidak seragam.
5. **Presisi Finansial Wajib `Decimal.js` & `@db.Decimal`**: Jangan pernah menghitung harga, diskon, komisi, saldo wallet, atau biaya transfer menggunakan `number` floating-point mentah.
6. **Decoupled Media Upload & `@IsSafeStorageUrl()`**: Pisahkan unggah file biner melalui `FileUploaderService.uploadWithPolicy()` (File Gateway MinIO), lalu simpan URL tervalidasi `@IsSafeStorageUrl()` pada payload JSON bisnis.
7. **Hormati Strict Portal Segregation**: Endpoint Seller Center (`isTenantSpecific: true`) wajib dilindungi guard yang memeriksa kepemilikan toko dan menolak akses staf internal platform.
8. **Idempoten pada Operasi Kritis**: Checkout, webhook pembayaran Midtrans, disbursement IRIS, dan pendaftaran vendor wajib tahan terhadap request duplikat (`Idempotency-Key` / unique constraint DB).
9. **Impor ESM Berakhiran `.js`**: Karena `package.json` menggunakan `"type": "module"`, seluruh relative import TypeScript wajib diakhiri `.js` (contoh: `import { ErrorCode } from '../exceptions/error-codes.js';`).
10. **Tinggalkan Jejak Audit & Uji Unit**: Setiap mutasi penting pada toko wajib menerbitkan audit via `ShopAuditPublisher`, dan setiap utilitas/guard kritis wajib memiliki unit test berbasis `node:test`.

---

## 4. Pre-Flight Pull Request (PR) Review Checklist

Sebelum membuka PR untuk di-review oleh Senior Engineer / Tech Lead, pastikan seluruh poin berikut sudah Anda centang:

- [ ] **Build & Static Analysis**: `npm run typecheck`, `npm run lint` (`oxlint --type-aware`), dan `npm run build` selesai tanpa error.
- [ ] **Unit Test**: Seluruh file `.spec.ts` yang relevan (minimal 5 file inti di `src/`) lulus dijalankan lewat `node --test` / `npx tsx --test`.
- [ ] **Kontrak API & Error Code**: Respons HTTP mengikuti standar `ResponseInterceptor` dan seluruh cabang error melempar `AppException` dengan `ErrorCode` eksplisit.
- [ ] **DTO & Keamanan Input**: Semua body/query menggunakan DTO `class-validator`, field URL media memakai `@IsSafeStorageUrl()`, dan tidak ada secret atau kredensial yang ter-hardcode.
- [ ] **Database & Performa**: Tidak ada N+1 query, kolom filter baru memiliki `@@index` di schema Prisma, nilai uang memakai `Decimal`, dan tidak ada perubahan destruktif tanpa strategi *Expand and Contract*.
- [ ] **Isolasi Modul**: Tidak ada impor langsung `*PrismaService` lintas domain dan tidak ada duplikasi `ScheduleModule.forRoot()` di feature module.
- [ ] **Dokumentasi Sinkron**: Perubahan endpoint, alur bisnis, env variable (`.env.example`), atau keputusan arsitektur sudah diperbarui di `docs-project/`.

---

## Dokumen Terkait

- [Adding a New Monolith Module](./adding-a-new-monolith-module.md)
- [Testing & Scripts Reference](./testing-and-scripts-reference.md)
- [Common Pitfalls (Bad vs Good)](./common-pitfalls.md)
- [Arsitektur Platform Core](../00-overview/architecture.md)
