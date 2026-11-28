---
title: Peta Migrasi & Verifikasi Dokumen Vendor Module
module: vendor-module
doc_type: reference
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/vendor-module/README.md
  - src/modules/vendor/vendor.module.ts
  - src/prisma/vendor/schema.prisma
  - scripts/seed/seed-vendor.ts
---

# Peta Migrasi & Verifikasi Dokumen: `vendor-module`

> **Tujuan**: Memetakan seluruh **41 dokumen legacy** di `larisin-monolith/docs/` yang berkaitan dengan **Vendor Module** ke struktur terstandarisasi `docs-project/vendor-module/`.
> Setiap entri telah diverifikasi terhadap kode aktual di `src/modules/vendor/`, menghapus sisa era microservice (port `3005`, gRPC `50055`, Kafka, Express) serta menyelesaikan 15 kontradiksi antar dokumen lama.

---

## Matriks Status Pemindahan & Verifikasi Dokumen

| # | Dokumen Legacy (`docs/`) | Dokumen Target (`docs-project/vendor-module/`) | Status | Keterangan & Hasil Verifikasi Kode |
|---|---|---|:---:|---|
| 1 | `vendor-module/README.md` | `README.md` | ✅ Verified | Hapus port `3005`, gRPC, Kong, & broken links; selaraskan ke monolith NestJS 12 + Prisma 7 |
| 2 | `vendor-module/00-overview.md` | `00-overview/architecture.md`<br>`00-overview/glossary.md` | ✅ Verified | Koreksi limit bulanan BASIC ke **Rp 5.000.000/bulan**; tambah C4 Component & request pipeline |
| 3 | `vendor-module/01-database-schema.md` | `10-data-model/erd-and-data-dictionary.md`<br>`10-data-model/redis-keys.md` | ✅ Verified | Tambah 3 tabel yang hilang (`shop_members`, `shop_staff_invitations`, `shop_activity_logs`) + 11 enums + PII UU PDP |
| 4 | `vendor-module/02-business-flows.md` | `20-business-flows/*` (9 file modular) | ✅ Verified | Pecah per alur, hapus klaim multipart register & webhook IRIS palsu, tambah edge cases & concurrency |
| 5 | `vendor-module/03-api-reference.md` | `30-api-reference/*` (9 file modular) | ✅ Verified | Dokumentasikan seluruh **57 endpoints** aktual, amplop `ResponseInterceptor`, cURL, & permission v2.5 |
| 6 | `vendor-module/04-implementation-guide.md` | `50-guides/*` (5 file) | ✅ Verified | Hapus struktur microservice & IRIS internal palsu; luruskan `WithdrawalCronService` (`EVERY_HOUR`) |
| 7 | `vendor-module/05-vendor-discount-and-channel-policy.md` | `20-business-flows/channel-discount-and-cross-module-boundaries.md` | ✅ Verified | Jelaskan kebijakan channel promosi + batas SoC (`ProductCatalogModule` & `OrderModule`) |
| 8 | `vendor-module/06-vendor-staff-and-audit-flow.md` | `20-business-flows/staff-invitations-and-custom-roles.md`<br>`20-business-flows/shop-activity-audit-and-maintenance.md`<br>`30-api-reference/staff-roles-and-audit.md`<br>`40-security/permission-catalog.md` | ✅ Verified | 5 Preset Roles, Dual-Path Activate/Accept, Custom Role Governance, 180d chunked purge cron, & 5 akun staf QA |
| 9 | `vendor-module/fix-filter-vendor.md` | `99-history/2026-admin-vendor-filters-fix.md`<br>`30-api-reference/shops-and-onboarding.md` | ✅ Verified | Diringkas menjadi record histori + kontrak `GET /api/v1/admin/shops` (`summary` counts) |
| 10 | `vendor-module/fix-filter-promo-vendor.md` | `99-history/2026-vendor-wallet-and-promo-filters-fix.md`<br>`60-frontend-integration/wallet-withdrawal-staff-and-promo-ui.md` | ✅ Verified | Record histori & standar `<DataTable>` 3 tab Promotions |
| 11 | `vendor-module/fix-filter-wallet-vendor.md` | `99-history/2026-vendor-wallet-and-promo-filters-fix.md`<br>`30-api-reference/wallet-and-ledger.md`<br>`30-api-reference/withdrawals-and-admin.md` | ✅ Verified | Record histori & kontrak `VendorWalletTransactionQueryDto` + `VendorWithdrawalQueryDto` |
| 12 | `fix-plans/fix-vendor-flow/README.md` & `00-root-cause-analysis.md` | `99-history/2026-b2c-to-b2b-vendor-onboarding-rca.md` | ✅ Verified | Arsip RCA insiden 2026-10-03 (14 RC & 12 security findings) |
| 13 | `fix-plans/fix-vendor-flow/01-target-architecture.md` & `02-backend-fix-plan.md` | `20-business-flows/shop-registration-and-onboarding.md`<br>`90-decisions/ADR-0001-*.md` | ✅ Verified | `VendorOnboardingPolicy`, `ShopPresenter`, `ShopOwnershipGuard`, `VendorRoleReconciler` diverifikasi ke kode |
| 14 | `fix-plans/fix-vendor-flow/03-frontend-b2c-fix-plan.md` | `60-frontend-integration/b2c-seller-onboarding-ux.md` | ✅ Verified | TanStack Query `['seller','onboarding']`, `<SellerCenterEntry>`, anti-collapse error, 5s redirect |
| 15 | `fix-plans/fix-vendor-flow/04-b2b-seller-center-handoff.md` | `60-frontend-integration/b2b-seller-center-workspace.md` | ✅ Verified | Dynamic `useActiveShop`, 6-step `OnboardingChecklist`, `VerifiedShopGuard`, `x-shop-id` |
| 16 | `fix-plans/fix-vendor-flow/05-api-contract.md` & `06-security-hardening.md` & `07-testing-rollout-and-data-fix.md` | `30-api-reference/shops-and-onboarding.md`<br>`40-security/security-controls.md`<br>`99-history/2026-b2c-to-b2b-vendor-onboarding-rca.md` | ✅ Verified | Kontrak API onboarding, security hardening, dan rekap data-fix |
| 17 | `migration-plans/plan-vendor.md` & `perbaikan-microservice/PHASE-0-audit-dan-temuan.md` | `99-history/2026-monolith-migration-vendor-service.md` | ✅ Verified | Histori migrasi `vendor-service` (`3005`/gRPC) → monolith (`VENDOR_CONTRACT`, `EventEmitter2`) |
| 18 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§1 Vendor) & `api-reference-file-gateway.md` | `30-api-reference/vendor-media.md`<br>`60-frontend-integration/vendor-media-and-kyc-upload-ux.md`<br>`90-decisions/ADR-0006-*.md` | ✅ Verified | Kanonik `/media/upload/vendor-onboarding-*`, 15 req/m, Crop-First 1:1 & 16:6, native viewing |
| 19 | `SEEDING_AND_MASTER_DATA_GUIDE.md` (bagian Vendor) | `50-guides/local-setup-and-configuration.md` | ✅ Verified | `scripts/seed/seed-vendor.ts` (30 toko, 7 kurir, wallet, bank, 5 staff, 2 invitations, 5 audit logs) |
| 20 | `PERMISSION_REFERENCE.md` (v2.5) & `rbac-redesign/01..06` (bagian Vendor) | `40-security/permission-catalog.md`<br>`99-history/2026-vendor-rbac-and-portal-segregation.md` | ✅ Verified | 19 Tenant perms + Global vendor/wallet perms, 5 Preset Roles, Strict Portal Segregation |
| 21 | `SECURITY_RATE_LIMITING_2026.md` (bagian Vendor) | `40-security/security-controls.md`<br>`10-data-model/redis-keys.md` | ✅ Verified | `transactional_write` (30/m), `MediaUploadRateLimiter` (15/m/user), RFC 9110 `429` |
| 22 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` & `BENCHMARK_DAN_AUDIT_API_PROBLEM.md` | `00-overview/architecture.md`<br>`10-data-model/erd-and-data-dictionary.md`<br>`40-security/data-privacy-and-operations.md` | ✅ Verified | `VENDOR_DATABASE_URL`, `DB_POOL_MAX_VENDOR=3`, `DB_SLOW_QUERY_THRESHOLD_MS=150` |
| 23 | `payment-module/02`, `03`, `04` (bagian IRIS Disbursement & Webhook) | `20-business-flows/withdrawals-and-iris-payout.md`<br>`30-api-reference/internal-contract-and-events.md`<br>`90-decisions/ADR-0003-*.md` | ✅ Verified | Bridge `payout.initiate`/`queued`/`completed`/`failed` + biaya Rp 5.000 (detail webhook tetap di `payment-module`) |
| 24 | `fix-plans/fixing-auth/02`, `04`, `fixing-auth.md` (bagian Vendor Bank/Withdrawal/SSO) | `20-business-flows/bank-accounts-and-cooling-off.md`<br>`90-decisions/ADR-0004-*.md`<br>`99-history/2026-bank-account-step-up-otp-audit.md` | ✅ Verified | Verifikasi `OtpService` + 48h cooling-off di `BankAccountService` + catatan stub `resend-otp` |
| 25 | `order-module/FINANCIAL_TRANSPARENCY_AND_SUBSIDY_ARCHITECTURE_2026.md` | `20-business-flows/wallet-ledger-and-escrow-settlement.md`<br>`90-decisions/ADR-0002-*.md` | ✅ Verified | Net Payout, 100% platform-funded voucher subsidy, & 5-Step Reconciliation Waterfall |
| 26 | `order-module/PROMO_AND_VOUCHER_SECURITY_ARCHITECTURE_2026.md` & `fix-flow-proses-order.md` | `20-business-flows/channel-discount-and-cross-module-boundaries.md` | 🔗 Cross-Ref Only | Spesifikasi penuh milik `order-module` & `product-catalog-module`; dirujuk pada batas domain |
| 27 | `notification-module/02-notification-catalog.md` (bagian Vendor) | `30-api-reference/internal-contract-and-events.md` | ✅ Verified | Seluruh 16 emitted events & pemetaan ke `NotificationListener` diverifikasi di kode |
| 28 | `affiliate-program-2026/03`, `04`, `05-b2b-host-vendor-admin-guide.md` | *Belum aktif di `src/modules/vendor/`* | ⚪ Planned / Future Scope | Dicatat sebagai roadmap masa depan agar dokumentasi hidup 100% mencerminkan kode aktif |

---

## Status Legenda

- ✅ **Verified**: Telah dimigrasikan, diverifikasi 100% terhadap kode sumber aktual (`src/modules/vendor/` & `scripts/`), dan lolos seluruh validasi otomatis.
- 🔗 **Cross-Ref Only**: Domain utama milik modul lain; `vendor-module` hanya mendokumentasikan titik integrasi dan batas kewenangannya.
- ⚪ **Planned / Future Scope**: Rancangan masa depan yang belum diimplementasikan di kode `src/modules/vendor/` saat ini.
