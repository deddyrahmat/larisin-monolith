---
title: "Record Histori: Konsolidasi Polyrepo User-Service ke Modular Monolith"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-02-20
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/user.module.ts
  - src/modules/auth/auth.module.ts
  - src/modules/user/contract/user.contract.ts
  - src/modules/auth/contract/auth.contract.ts
  - src/prisma/user/schema.prisma
  - src/modules/media/media.controller.ts
supersedes:
  - docs/migration-plans/plan2-user.md
  - docs/migration-plans/user-service/01-overview.md
  - docs/migration-plans/user-service/02-auth-module.md
  - docs/migration-plans/user-service/03-profile-and-users.md
  - docs/migration-plans/user-service/04-contract-and-wiring.md
---

# Record Histori: Konsolidasi Polyrepo User-Service ke Modular Monolith

## 1. Konteks dan Akar Masalah (RCA)

Pada arsitektur polyrepo awal, `user-service` berjalan sebagai layanan terpisah dengan server gRPC pada port `50051`, broker Apache Kafka untuk *domain events*, dan penyimpanan unggah avatar lokal. Beban operasional mengelola belasan repositori, sinkronisasi `.proto`, dan konsumsi RAM infrastruktur tinggi memperlambat kecepatan iterasi tim serta mempersulit transaksi dan debugging lintas modul.

---

## 2. Solusi dan Refaktor Kunci yang Dilakukan

1. **Konsolidasi Modul dengan Batas Domain Ketat**: Memindahkan seluruh domain identitas ke dalam `larisin-monolith/src/modules/{auth, user, address, regions, wishlist}` sembari mempertahankan pola *Database-per-Module* pada `USER_DATABASE_URL` (`larisin_users?schema=public`, `DB_POOL_MAX_USER=3`) dengan Prisma 7 (`@prisma/adapter-pg`).
2. **Penggantian gRPC dengan In-Process Contracts**: Menggantikan server gRPC port `50051` dengan antarmuka NestJS DI `IUserContract` (`USER_CONTRACT`, 20 method) dan `IAuthContract` (`AUTH_CONTRACT`, 5 method) agar modul lain tetap terisolasi tanpa overhead TCP loopback.
3. **Penggantian Kafka dengan `EventEmitter2`**: Memigrasikan event lokal (`user.created`, `user.registered`, `user.staff_invited`, `security.alert`) ke `@nestjs/event-emitter` in-process untuk memangkas > 2 GB RAM infrastruktur.
4. **Migrasi Media Avatar ke Unified Stateless Media Engine**: Menghapus penyimpanan file lokal dan memindahkan unggah avatar ke `POST /api/v1/media/upload/profile-avatar` (serta alias anti-IDOR `POST /api/v1/users/:userId/media/avatar`) menuju Object Storage/File Gateway dengan validasi `@IsSafeStorageUrl()` pada `PATCH /api/v1/profile/me`.

---

## 3. Verifikasi Hasil

- Seluruh panggilan sinkron lintas modul (`Order`, `Vendor`, `Chat`, `Wishlist`) berjalan via `USER_CONTRACT` dan `AUTH_CONTRACT` tanpa satu pun impor langsung `UserPrismaService` dari luar modul User/Auth. Sementara itu, `NotificationModule` mengonsumsi *domain events* (`EventEmitter2`) secara asinkron dan mengekspor `OtpService` secara langsung ke `AuthModule` & `VendorModule` tanpa menginjeksi `USER_CONTRACT` (lihat [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md)).
- Skema basis data `src/prisma/user/schema.prisma` terisolasi penuh dan seeder `scripts/seed/seed-user.ts` berjalan idempotent.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- [Arsitektur User Module](../00-overview/architecture.md)
- [Kontrak Internal dan Domain Events](../30-api-reference/internal-contract-and-events.md)
- [ADR-0003: In-Process Contract Menggantikan gRPC](../90-decisions/ADR-0003-in-process-contract-replaces-grpc.md)
- [ADR-0004: EventEmitter2 Menggantikan Kafka](../90-decisions/ADR-0004-eventemitter2-replaces-kafka.md)
