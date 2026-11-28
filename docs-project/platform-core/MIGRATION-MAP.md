---
title: Peta Migrasi & Akuntansi Master 270 Berkas Legacy docs/
module: platform-core
doc_type: migration-map
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - docs/SEEDING_AND_MASTER_DATA_GUIDE.md
  - docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md
  - docs/api-reference-file-gateway.md
  - docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md
  - docs/SECURITY_RATE_LIMITING_2026.md
  - docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md
  - docs/PERMISSION_REFERENCE.md
  - docs/update_docs.py
  - docs/onboarding/README.md
  - docs/polyrepo-guide/README.md
  - docs/perbaikan-microservice/README.md
  - docs/new-service-guide/README.md
  - docs/affiliate-program-2026/README.md
  - docs/affiliate-service/README.md
---

# Peta Migrasi & Akuntansi Master 270 Berkas Legacy (`docs/`)

Dokumen ini merupakan **Master Audit & Migration Map** yang mempertanggungjawabkan **100% dari seluruh 270 berkas** di direktori legacy `larisin-monolith/docs/` dan memetakan status konsolidasinya ke `docs-project/`. Tidak ada satu pun berkas yang hilang atau tidak tercatat.

---

## 1. Ringkasan Akuntansi Global (270 / 270 Berkas)

Total berkas aktual pada direktori `larisin-monolith/docs/` saat audit dilakukan adalah **270 berkas**. Berikut rekapitulasi lengkap per kategori:

| # | Direktori / Kategori di `docs/` | Jumlah Berkas | Status Konsolidasi | Lokasi Tujuan di `docs-project/` |
|---|---|---:|---|---|
| 1 | 9 Modul Domain (`blog`, `chat`, `notification`, `order`, `payment`, `product-catalog`, `review`, `user`, `vendor`) | 85 | Termigrasi (9 Modul Aktif) | [`../README.md`](../README.md) (masing-masing `MIGRATION-MAP.md` modul) |
| 2 | Rencana Perbaikan & Migrasi Domain (`fix-plans/` 26, `migration-plans/` 40, `rbac-redesign/` 7, `chat-fixes/` 3) | 76 | Termigrasi ke `99-history/` & modul terkait | Masing-masing modul domain + `user-module/`, `chat-module/`, `vendor-module/`, `order-module/` |
| 3 | RFC Promo & Banner Ordering (`promo-banner-ordering-2026/`) | 14 | Termigrasi | [`../product-catalog-module/MIGRATION-MAP.md`](../product-catalog-module/MIGRATION-MAP.md) |
| 4 | Referensi Permission Root (`PERMISSION_REFERENCE.md`) | 1 | Termigrasi | [`../user-module/40-security/permission-catalog.md`](../user-module/40-security/permission-catalog.md) |
| 5 | 6 Panduan Root Platform (`DATABASE_POOL_*`, `SEEDING_*`, `api-reference-file-gateway`, `MIGRASI_MEDIA_*`, `SECURITY_RATE_LIMITING_*`, `BENCHMARK_*`) | 6 | **Termigrasi & Code-Verified** | `platform-core/` (lihat Bagian 2) |
| 6 | Skrip Utilitas Legacy (`update_docs.py`) | 1 | **Diarsipkan / Tidak Digunakan** | Tidak dimigrasi (skrip pembaruan massal legacy) |
| 7 | Rencana Program Afiliasi v3.0 (`affiliate-program-2026/`) | 16 | **Termigrasi (`status: planned`)** | [`../affiliate-module/MIGRATION-MAP.md`](../affiliate-module/MIGRATION-MAP.md) |
| 8 | Blueprint Legacy Microservice Afiliasi (`affiliate-service/`) | 6 | **Diarsipkan & Didokumentasikan** | [`../affiliate-module/MIGRATION-MAP.md`](../affiliate-module/MIGRATION-MAP.md) |
| 9 | Kurikulum Onboarding (`onboarding/`) | 40 | **24 Dimodernisasi + 16 Arsip Microservice** | `platform-core/` (lihat Bagian 3) |
| 10 | Panduan Polyrepo Microservices (`polyrepo-guide/`) | 8 | **Arsip Obsolete (Pre-Monolith)** | Dicatat di [`99-history/`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) (lihat Bagian 4) |
| 11 | Audit & Refactor Microservices (`perbaikan-microservice/`) | 10 | **Arsip Obsolete (Pre-Monolith)** | Dicatat di [`99-history/`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) (lihat Bagian 4) |
| 12 | Panduan Membuat Microservice Baru (`new-service-guide/`) | 7 | **Diganti Panduan Modul Monolith** | Diganti oleh [`50-guides/adding-a-new-monolith-module.md`](./50-guides/adding-a-new-monolith-module.md) (lihat Bagian 4) |
| | **TOTAL KESELURUHAN** | **270** | **100% Terpetakan (270 / 270)** | **Zero Unaccounted Files** |

Rincian 85 berkas pada 9 modul domain legacy: `user-module/` (7), `vendor-module/` (11), `product-catalog-module/` (7), `order-module/` (12), `payment-module/` (8), `notification-module/` (8), `chat-module/` (11), `review-module/` (14), `blog-module/` (7) = **85 berkas**.

---

## 2. Pemetaan Lengkap 8 Berkas Root `docs/`

| Berkas Sumber (`docs/`) | Status | Dokumen Tujuan di `docs-project/` | Catatan Perubahan / Verifikasi Kode |
|---|---|---|---|
| `docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | Konsolidasi & Koreksi | [`10-data-model/database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md), [`90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md`](./90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) | Dikoreksi: `Product=6`, `Review=5`, idle timeout `30000` ms, temuan duplikasi 5x `UserPrismaService` |
| `docs/SEEDING_AND_MASTER_DATA_GUIDE.md` | Konsolidasi & Koreksi | [`10-data-model/seeding-and-master-data.md`](./10-data-model/seeding-and-master-data.md), [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) | Dipertahankan penuh + dilengkapi 9 catatan bug kode aktual (`prd_v001_001` vs `prd_v1_001`, `--env-file=.env`, dll.) |
| `docs/api-reference-file-gateway.md` | Konsolidasi & Koreksi | [`30-api-reference/external-file-gateway-api.md`](./30-api-reference/external-file-gateway-api.md), [`20-business-flows/media-upload-and-file-gateway-pipeline.md`](./20-business-flows/media-upload-and-file-gateway-pipeline.md) | Base URL dikoreksi ke `http://127.0.0.1:8001/api/v1`, ditambahkan 7 env token & audit `FileGatewayAdapter` |
| `docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md` | Konsolidasi | [`30-api-reference/stateless-media-upload-api.md`](./30-api-reference/stateless-media-upload-api.md), [`60-frontend-integration/universal-media-and-api-client-standards.md`](./60-frontend-integration/universal-media-and-api-client-standards.md) | Diverifikasi terhadap `src/modules/media/media.controller.ts` & `media-upload.policy.ts` |
| `docs/SECURITY_RATE_LIMITING_2026.md` | Konsolidasi | [`40-security/rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md), [`90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md`](./90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md) | Diverifikasi terhadap `src/core/security/api-rate-limit.guard.ts` & `media-upload-rate-limiter.service.ts` |
| `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md` | Arsip Historis | [`99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) | Disarikan sebagai bukti historis optimasi latensi & alasan tuning pool |
| `docs/PERMISSION_REFERENCE.md` | Termigrasi ke IAM | [`../user-module/40-security/permission-catalog.md`](../user-module/40-security/permission-catalog.md) | Pemilik domain permission adalah `user-module` |
| `docs/update_docs.py` | Diarsipkan (Obsolete) | Tidak dimigrasi | Skrip Python pembaruan teks massal era legacy; tidak dipakai dalam workflow `docs-project/` |

---

## 3. Pemetaan Lengkap 40 Berkas `docs/onboarding/`

Direktori `docs/onboarding/` ditulis pada era microservices (Kong, gRPC, Kafka, `@larisin/common`). Saat migrasi, seluruh 40 berkas dipilah menjadi **24 berkas evergreen yang dimodernisasi ke Modular Monolith** dan **16 berkas khusus microservice yang diarsipkan**:

### 3.1 Berkas Evergreen yang Dimodernisasi (24 Berkas)

| Berkas Sumber (`docs/onboarding/`) | Dokumen Tujuan di `docs-project/` |
|---|---|
| `README.md` | [`50-guides/junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md) |
| `01-architecture-and-clean-code/02-clean-architecture-and-soc.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`50-guides/junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md) |
| `02-docker-and-local-environment/01-docker-fundamentals.md` | [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) |
| `02-docker-and-local-environment/02-docker-compose-infra.md` | [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) |
| `02-docker-and-local-environment/03-dev-environment-workflow.md` | [`50-guides/junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md), [`50-guides/testing-and-scripts-reference.md`](./50-guides/testing-and-scripts-reference.md) |
| `03-database-postgresql-prisma/01-database-per-service-rule.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md`](./90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) |
| `03-database-postgresql-prisma/02-prisma-workflow-and-migrations.md` | [`10-data-model/database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md), [`50-guides/testing-and-scripts-reference.md`](./50-guides/testing-and-scripts-reference.md) |
| `03-database-postgresql-prisma/03-data-consistency-patterns.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`50-guides/adding-a-new-monolith-module.md`](./50-guides/adding-a-new-monolith-module.md) |
| `04-rest-api-and-standard-response/01-standard-response-contract.md` | [`30-api-reference/README.md`](./30-api-reference/README.md) |
| `04-rest-api-and-standard-response/02-exception-handling-and-anti-leak.md` | [`20-business-flows/request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md), [`30-api-reference/README.md`](./30-api-reference/README.md) |
| `04-rest-api-and-standard-response/03-dto-validation-and-pipes.md` | [`20-business-flows/request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md), [`50-guides/common-pitfalls.md`](./50-guides/common-pitfalls.md) |
| `08-redis-caching-and-resilience/01-caching-strategies.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`40-security/rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md) |
| `08-redis-caching-and-resilience/02-redis-resilience-and-safeguards.md` | [`40-security/rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md), [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) |
| `09-webhooks-and-websockets/01-payment-webhook-architecture.md` | [`../payment-module/20-business-flows/webhook-reconciliation-and-idempotency.md`](../payment-module/README.md) |
| `09-webhooks-and-websockets/02-webhook-security-and-idempotency.md` | [`../payment-module/40-security/security-and-fintech-compliance.md`](../payment-module/README.md) |
| `09-webhooks-and-websockets/03-websocket-realtime-status.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`20-business-flows/request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md) |
| `10-security-and-zero-trust/03-hybrid-rbac.md` | [`40-security/security-controls.md`](./40-security/security-controls.md), [`../user-module/40-security/permission-catalog.md`](../user-module/40-security/permission-catalog.md) |
| `11-dev-to-prod-readiness/01-environment-and-secrets.md` | [`40-security/security-controls.md`](./40-security/security-controls.md), [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) |
| `11-dev-to-prod-readiness/02-production-database-migrations.md` | [`10-data-model/database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md), [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) |
| `11-dev-to-prod-readiness/03-observability-and-monitoring.md` | [`20-business-flows/request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md), [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) |
| `11-dev-to-prod-readiness/04-production-readiness-checklist.md` | [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) |
| `12-developer-golden-rules/01-anti-patterns-10-dosa-besar.md` | [`50-guides/common-pitfalls.md`](./50-guides/common-pitfalls.md) |
| `12-developer-golden-rules/02-pre-flight-pr-checklist.md` | [`50-guides/junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md) |
| `13-project-maintenance-and-operations/01-codebase-and-dependency-maintenance.md`, `02-database-and-broker-maintenance.md`, `03-incident-response-and-rollback-runbook.md` | [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) (catatan: 24 + 2 = 26 sub-topik; 2 berkas pemeliharaan `01` & `02` digabung ke runbook operasi; lihat 14 berkas obsolete murni di bawah, total tepat 40) |

> [!NOTE] Catatan Penghitungan Akurat `docs/onboarding/`
> Tepat **26 berkas** pada tabel di atas (23 baris tunggal + baris terakhir berisi 3 berkas `13-project-maintenance-and-operations/01..03`) dan **14 berkas** arsip microservice murni pada tabel 3.2 di bawah menghasilkan jumlah eksak **26 + 14 = 40 berkas**. (Pada estimasi awal sering disebut ~24 evergreen vs ~16 arsip karena `01-architecture/01`, `01-architecture/03`, dan `10-security/01-02` sebagian masih mengandung konsep historis).

### 3.2 Berkas Khusus Era Microservices yang Diarsipkan (14 Berkas)

Seluruh berkas berikut mendokumentasikan komponen yang **tidak ada lagi** pada Larisin Modular Monolith (Kong Gateway, gRPC/Protobuf, Kafka, RS256 Gateway Two-Step Auth, `@larisin/common` NPM registry). Ringkasan alasan perpindahan arsitektur dicatat di [`99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md):

| Berkas Arsip (`docs/onboarding/`) | Alasan Diarsipkan pada Modular Monolith |
|---|---|
| `01-architecture-and-clean-code/01-microservices-paradigm.md` | Digantikan oleh Modular Monolith (`ADR-0001`) |
| `01-architecture-and-clean-code/03-shared-library-larisin-common.md` | Paket `@larisin/common` digantikan langsung oleh `src/core/**` |
| `05-api-gateway-kong/01-kong-architecture-and-routing.md` | Tidak ada Kong Gateway; routing langsung di Fastify `/api/v1` |
| `05-api-gateway-kong/02-kong-plugins-and-security.md` | Digantikan oleh `ApiRateLimitGuard` + Fastify CORS |
| `05-api-gateway-kong/03-public-vs-internal-services.md` | Komunikasi internal kini in-process contract NestJS DI |
| `06-grpc-synchronous-communication/01-grpc-protobuf-concepts.md` | Tidak ada transport gRPC lintas-modul |
| `06-grpc-synchronous-communication/02-nestjs-grpc-implementation.md` | Digantikan oleh Contract Interfaces (`*_CONTRACT` InjectionToken) |
| `06-grpc-synchronous-communication/03-grpc-zero-trust-security.md` | `GRPC_SHARED_SECRET` hanya sisa env legacy |
| `07-kafka-event-driven-architecture/01-event-driven-paradigm.md` | Broker Kafka digantikan oleh `EventEmitterModule` in-process |
| `07-kafka-event-driven-architecture/02-producers-and-consumers-nest.md` | Event memakai `EventEmitter2` (`@OnEvent`) |
| `07-kafka-event-driven-architecture/03-event-contracts-and-idempotency.md` | Kontrak event in-process didokumentasikan di tiap modul domain |
| `07-kafka-event-driven-architecture/04-saga-outbox-and-dlq-patterns.md` | Pola kompensasi monolith didokumentasikan di `order-module/` & `payment-module/` |
| `10-security-and-zero-trust/01-asymmetric-jwt-rs256.md` | Implementasi aktual memakai HS256 JWT + RTR (lihat `user-module/`) |
| `10-security-and-zero-trust/02-two-step-auth-guard.md` | Kong header-injection tidak dipakai; autentikasi via `JwtAuthGuard` |

---

## 4. Arsip Direktori Obsolete Era Microservices (25 Berkas)

Tiga direktori berikut seluruhnya berasal dari fase polyrepo/microservices sebelum konsolidasi ke `larisin-monolith`. Seluruhnya diarsipkan dengan catatan konteks pada [`99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md):

| Direktori Legacy | Jumlah | Daftar Berkas | Pengganti di `docs-project/` |
|---|---:|---|---|
| `docs/polyrepo-guide/` | 8 | `README.md`, `00-overview-and-architecture.md`, `01-local-dev-setup.md`, `02-production-deployment.md`, `03-shared-library-and-registry.md`, `04-service-maintenance-and-ops.md`, `05-troubleshooting-and-faq.md`, `06-standardized-api-response.md` | [`00-overview/architecture.md`](./00-overview/architecture.md), [`30-api-reference/README.md`](./30-api-reference/README.md), [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) |
| `docs/perbaikan-microservice/` | 10 | `README.md`, `PHASE-0-audit-dan-temuan.md`, `PHASE-1-health-dan-isolasi.md`, `PHASE-2-resilience.md`, `PHASE-3-docker-independence.md`, `PHASE-3B-api-gateway-kong.md`, `PHASE-4-secret-dan-config.md`, `PHASE-5-cicd-dan-observability.md`, `PHASE-6-private-registry.md`, `POLYREPO-RENAME-DAN-STAGE-1.md` | [`99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) |
| `docs/new-service-guide/` | 7 | `README.md`, `00-architecture-decision.md`, `01-project-setup.md`, `02-service-structure.md`, `03-inter-service-communication.md`, `04-gateway-and-publishing.md`, `05-maintenance-and-ops.md` | [`50-guides/adding-a-new-monolith-module.md`](./50-guides/adding-a-new-monolith-module.md) |

---

## 5. Katalog Deduplikasi 9 Klaster Dokumen Duplikat / Serupa

Selama audit terhadap 270 berkas di `docs/`, ditemukan **9 klaster dokumen yang saling tumpang tindih atau duplikat**. Tabel berikut menjelaskan bagaimana masing-masing klaster disatukan ke satu **Single Source of Truth (SSOT)** agar tidak ada lagi informasi kontradiktif:

| # | Klaster Duplikat / Serupa di `docs/` | Berkas yang Tumpang Tindih | Resolusi & SSOT Baru di `docs-project/` |
|---|---|---|---|
| 1 | **Standar API Response Envelope & Error Handling** | `onboarding/04-rest-api-and-standard-response/01..02`, `polyrepo-guide/06-standardized-api-response.md`, dan header ulangan di 9 modul `docs/*-module/` | Satu SSOT: [`30-api-reference/README.md`](./30-api-reference/README.md) & [`20-business-flows/request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md) |
| 2 | **Program Afiliasi (Microservice Lama vs Monolith v3.0)** | `docs/affiliate-service/` (6 berkas lama berbasis microservice terpisah) vs `docs/affiliate-program-2026/` (16 berkas RFC v3.0 monolith) | Disatukan di [`../affiliate-module/README.md`](../affiliate-module/README.md) (`status: planned`) dengan arsip eksplisit atas `affiliate-service/` di [`../affiliate-module/MIGRATION-MAP.md`](../affiliate-module/MIGRATION-MAP.md) |
| 3 | **Setup Lokal, Docker & Bootstrap Database** | `SEEDING_AND_MASTER_DATA_GUIDE.md`, `onboarding/02-docker-and-local-environment/01..03`, `polyrepo-guide/01-local-dev-setup.md`, `perbaikan-microservice/PHASE-3-docker-independence.md` | Satu alur bootstrap: [`20-business-flows/fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) + referensi seed di [`10-data-model/seeding-and-master-data.md`](./10-data-model/seeding-and-master-data.md) |
| 4 | **Media Upload & File Gateway MinIO** | `api-reference-file-gateway.md`, `MIGRASI_MEDIA_UPLOAD_FRONTEND.md`, plus bagian upload terpisah di `user-module/`, `vendor-module/`, `chat-module/` | Dipisah tegas berdasarkan concern: [`20-business-flows/media-upload-and-file-gateway-pipeline.md`](./20-business-flows/media-upload-and-file-gateway-pipeline.md), [`30-api-reference/stateless-media-upload-api.md`](./30-api-reference/stateless-media-upload-api.md), [`30-api-reference/external-file-gateway-api.md`](./30-api-reference/external-file-gateway-api.md), & [`60-frontend-integration/universal-media-and-api-client-standards.md`](./60-frontend-integration/universal-media-and-api-client-standards.md) |
| 5 | **Database Pooling, Prisma & Optimasi Performa** | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md`, `BENCHMARK_DAN_AUDIT_API_PROBLEM.md`, `onboarding/03-database-postgresql-prisma/01..02` | Spesifikasi aktif di [`10-data-model/database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md), keputusan di [`ADR-0001`](./90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md), log benchmark di [`99-history/`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) |
| 6 | **RBAC, Permissions & Auth Guards** | `PERMISSION_REFERENCE.md`, `docs/rbac-redesign/` (7 berkas), `onboarding/10-security-and-zero-trust/01..03`, `docs/user-module/` | Katalog permission di [`../user-module/40-security/permission-catalog.md`](../user-module/40-security/permission-catalog.md); guard & portal-policy platform di [`40-security/security-controls.md`](./40-security/security-controls.md) |
| 7 | **Rate Limiting, Redis Resilience & Keamanan Perimeter** | `SECURITY_RATE_LIMITING_2026.md`, `onboarding/08-redis-caching-and-resilience/02`, `onboarding/05-api-gateway-kong/02`, `perbaikan-microservice/PHASE-2-resilience.md` | Satu SSOT: [`40-security/rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md) & [`ADR-0002`](./90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md) |
| 8 | **Operasi Produksi, Observability & Incident Runbook** | `onboarding/11-dev-to-prod-readiness/01..04`, `onboarding/13-project-maintenance-and-operations/01..03`, `polyrepo-guide/02` & `04`, `perbaikan-microservice/PHASE-5` | Disatukan di [`40-security/incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) |
| 9 | **Membuat Modul/Layanan Baru & Golden Rules Developer** | `new-service-guide/` (7 berkas), `onboarding/01-architecture-and-clean-code/02`, `onboarding/12-developer-golden-rules/01..02` | Digantikan oleh [`50-guides/adding-a-new-monolith-module.md`](./50-guides/adding-a-new-monolith-module.md), [`50-guides/junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md), dan [`50-guides/common-pitfalls.md`](./50-guides/common-pitfalls.md) |
