---
title: Changelog Vendor Module & Seller Ecosystem
module: vendor-module
doc_type: reference
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/vendor-module/README.md
  - docs-project/vendor-module/MIGRATION-MAP.md
---

# Changelog: Vendor Module & Seller Ecosystem

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `vendor-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.2-Rounding-Hardening] - 2026-12-08

### Changed

- **Zero-Decimal IDR Migration**: Memigrasikan seluruh kolom moneter pada `SellerWallet`, `WalletTransaction`, dan `Withdrawal` dari `DECIMAL(15, 2)` menjadi `DECIMAL(15, 0)`.
- **Strict Integer Guard**: Menegakkan `toIdrInt(..., 'EXACT')` pada `WalletService.addFunds/deductFunds` & `WithdrawalService.createWithdrawal`, serta `@IsInt()` pada `CreateWithdrawalDto.amount`.

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/vendor-module/` (**51 file**) mengikuti standar *Diátaxis* dan *gold-standard* `docs-project/user-module/`.
- Konsolidasi dan pemetaan **41 dokumen legacy** dari `larisin-monolith/docs/` melalui `MIGRATION-MAP.md`.
- Dokumentasi *code-verified* untuk seluruh **57 REST endpoints** (+ shared `MediaController` vendor contexts), **10 tabel Prisma** & **11 enums**, **8 pola Redis keys**, **5 method `IVendorContract`**, **`ShopAuditPublisher`**, **16 emitted events**, **6 listened events**, dan **2 cron jobs**.
- Penambahan dokumen operasional & privasi 2026 `40-security/data-privacy-and-operations.md` (matriks PII KTP/NPWP/rekening sesuai **UU PDP UU No. 27/2022**, SLI/SLO, dan 4 Production Runbooks).
- Penambahan 4 panduan integrasi frontend terpisah (`b2c-seller-onboarding-ux.md`, `b2b-seller-center-workspace.md`, `vendor-media-and-kyc-upload-ux.md`, `wallet-withdrawal-staff-and-promo-ui.md`), 6 ADR lengkap format **MADR 4.0**, dan 6 catatan histori RCA/audit di `99-history/`.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/vendor/` & `scripts/seed/seed-vendor.ts`)**:
  - Menghilangkan seluruh informasi usang era microservice (port `3005`, gRPC `50055`, `vendor.proto`, Kafka/`@EventPattern`, webhook IRIS palsu di `/api/v1/webhooks/iris`, `@larisin/common`, dan Express adapter) serta menyelaraskan ke monolith aktual (**NestJS 12 Fastify**, **Prisma 7**, `PORT=8010`, `VENDOR_DATABASE_URL`, `DB_POOL_MAX_VENDOR=3`).
  - Menyelaraskan amplop respons API ke `ResponseInterceptor` & `GlobalExceptionFilter` (termasuk field opsional `summary` dan bypass `StreamableFile` untuk ekspor XLSX/CSV).
  - Meluruskan aturan finansial aktual: limit bulanan tier `BASIC` **Rp 5.000.000/bulan**, mandatory buffer **Rp 600.000**, minimal withdrawal **Rp 100.000**, batas harian Express anti-smurfing **≤ Rp 10.000.000**, biaya Midtrans IRIS **Rp 5.000**, dan *48-hour bank cooling-off* di `NODE_ENV=production`.
  - Meluruskan kontrak upload media (`15 req/min/user`, 2 MB logo / 5 MB KTP/NPWP/banner, `@IsSafeStorageUrl()`), jadwal `WithdrawalCronService` (`EVERY_HOUR` cek kelipatan 6 jam), serta taksonomi permission v2.5 (`shop:update`, `vendor:approve`, `vendor:verify`, `shop:courier:manage`, `wallet:bank:manage`, `wallet:withdrawal:request`, `wallet:withdrawal:approve`).
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk 10 temuan *technical debt* / keamanan aktual di kode (seperti unguarded `AdminBankAccountController`, stub `resend-otp`, selisih formula `withdrawableBalance`, orphan events, dan belum adanya file `*.spec.ts` di `src/modules/vendor/`).
