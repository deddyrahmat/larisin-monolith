---
title: Changelog Dokumentasi Platform Core
module: platform-core
doc_type: changelog
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/database/database-pool.helper.ts
  - src/core/exceptions/error-codes.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/media/media.controller.ts
  - scripts/seed/run-all.ts
  - infra-monolith/docker-compose.yml
---

# Changelog — Platform Core (`docs-project/platform-core/`)

Format changelog mengikuti standar [Keep a Changelog](https://keepachangelog.com/id-ID/1.1.0/) dengan skema versi rilis dokumentasi tahunan **Larisin Docs-as-Code (`YYYY.N-LTS`)**.

---

## [2026.1-LTS] — 2026-11-28

### Added

- **Restrukturisasi Penuh `platform-core/` (26 Berkas Terverifikasi Kode)**:
  - Menyatukan seluruh fondasi infrastruktur Larisin Monolith (`src/main.ts`, `src/app.module.ts`, 31 berkas `src/core/**`, `src/modules/media/`, 15 skrip `scripts/`, `Dockerfile`, `docker-entrypoint.sh`, `infra-monolith/docker-compose.yml`, `.env.example`, dan `package.json`) ke dalam struktur Diátaxis standar `docs-project/`.
- **Konsolidasi 6 Panduan Root Platform Legacy**:
  - `docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` → [`10-data-model/database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md) & [`90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md`](./90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md).
  - `docs/SEEDING_AND_MASTER_DATA_GUIDE.md` → [`10-data-model/seeding-and-master-data.md`](./10-data-model/seeding-and-master-data.md) & [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md).
  - `docs/api-reference-file-gateway.md` → [`30-api-reference/external-file-gateway-api.md`](./30-api-reference/external-file-gateway-api.md) & [`20-business-flows/media-upload-and-file-gateway-pipeline.md`](./20-business-flows/media-upload-and-file-gateway-pipeline.md).
  - `docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md` → [`30-api-reference/stateless-media-upload-api.md`](./30-api-reference/stateless-media-upload-api.md) & [`60-frontend-integration/universal-media-and-api-client-standards.md`](./60-frontend-integration/universal-media-and-api-client-standards.md).
  - `docs/SECURITY_RATE_LIMITING_2026.md` → [`40-security/rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md) & [`90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md`](./90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md).
  - `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md` → [`99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md).
- **Modernisasi Standar Evergreen `docs/onboarding/`**:
  - Mengubah materi Clean Architecture, PR Checklist, 10 Anti-Patterns, Incident Response, dan panduan menambah modul agar 100% sesuai arsitektur **Modular Monolith** (menggantikan konsep legacy Kong/gRPC/Kafka yang telah diarsipkan).
- **Akuntansi Master 270/270 Berkas Legacy (`MIGRATION-MAP.md`)**:
  - Memetakan 100% dari 270 berkas di `docs/` beserta strategi deduplikasi untuk **9 klaster dokumen duplikat/serupa**.
- **Spesifikasi API Inti & 51 `ErrorCode`**:
  - Menerbitkan [`30-api-reference/README.md`](./30-api-reference/README.md) sebagai SSOT amplop `ApiResponse<T>`, `ErrorResponse`, 51 `ErrorCode`, 10 subclass `AppException`, header standar, dan paginasi.

### Changed (Koreksi Drift Dokumentasi Legacy terhadap Kode Aktual)

- **Port Aplikasi & Base URL File Gateway**:
  - Mengoreksi base URL File Gateway dari `:8000/api/v1` (legacy doc) menjadi `http://127.0.0.1:8001/api/v1` sesuai `.env.example:156`.
  - Mendokumentasikan perbedaan port aplikasi (`8010` di `.env.example` & `docker-compose.yml` vs fallback `8000` di `src/main.ts:106`).
- **Database Pool & Slow Query Threshold**:
  - Memperbarui tabel batas koneksi pool agar selaras dengan kode `defaultMax` (`Product=6`, `Review=5`, `User/Order/Payment/Vendor=3`, `Chat/Notification/Blog=2`) dan `.env.example` (`idleTimeoutMillis` default `30000` ms, bukan nilai lama 10 detik; fallback slow query kode `200` ms vs `.env.example` `150` ms).
- **Jumlah Data Seeding Aktual**:
  - Mengoreksi klaim jumlah data wilayah menjadi fakta aktual `indonesia-regions.json` (`38` provinsi, `38` kabupaten/kota, `49` kecamatan, `31` kelurahan) dan jumlah permission unik `56` (`39` global + `19` tenant dengan 2 overlap).

### Security & Tech Debt Notes Documented

- Mencatat temuan audit kode aktual di `> [!WARNING] Implementation Note` pada dokumen terkait:
  1. Duplikasi registrasi `UserPrismaService` pada 5 modul (`13` `pg.Pool` aktif = 38 maks koneksi).
  2. 9 celah/drift pada skrip seeding & migrasi (`prd_v001_001` vs `prd_v1_001`, fake `roleId`, `--accept-data-loss`, `push-schemas.mjs` exit code 0).
  3. Token fallback `FileGatewayModule.register()` & `MediaController.resolveStorageAdapter()` ke `CHAT_FILE_GATEWAY_TOKEN` / `PRODUCT_FILE_GATEWAY_TOKEN`.
  4. Ketiadaan timeout pada 4 panggilan `fetch` di `FileGatewayAdapter` (`getFileMetadata`, `deleteFile`, `deleteFiles`, `abortMultipartUpload`).
  5. Urutan resolusi kode error di `GlobalExceptionFilter.resolveErrorCode()` yang mengecek `payload.error` sebelum `payload.code`.
  6. Ketiadaan `@fastify/helmet` & `@fastify/compress`, duplikasi `ScheduleModule.forRoot()` di `ReviewModule` & `VendorModule`, serta `ThrottlerModule` terpisah di `NotificationModule`.
