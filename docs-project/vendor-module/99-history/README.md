---
title: Record Histori Audit, Insiden, dan Perbaikan — Vendor Module
module: vendor-module
doc_type: history-index
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/core/auth/portal-policy.ts
---

# Record Histori Audit, Insiden, dan Perbaikan — Vendor Module

Direktori ini mengarsipkan ringkasan *Root Cause Analysis (RCA)*, audit keamanan, keputusan remediasi, dan hasil verifikasi historis pada sub-sistem **Vendor Module & Seller Ecosystem** di Larisin Monolith. Seluruh dokumen di sini bersifat **catatan historis (*point-in-time archive*)** — untuk kontrak API dan panduan implementasi yang berlaku saat ini, selalu rujuk tautan *Living Documentation* pada tabel di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Insiden / Inisiatif | Ruang Lingkup & Sumber Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
|---|---|---|:---:|---|
| [2026-monolith-migration-vendor-service.md](./2026-monolith-migration-vendor-service.md) | 2026-02 | Konsolidasi polyrepo `vendor-service` (port `3005`, gRPC `50055`) ke `larisin-monolith`, penghapusan `axios`/gRPC/`console.log`, aktivasi `USER_CONTRACT`, `VENDOR_CONTRACT`, `EventEmitter2`, dan `VENDOR_DATABASE_URL` (`docs/migration-plans/plan-vendor.md`) | Resolved | [Arsitektur Vendor Module](../00-overview/architecture.md), [Kontrak & Events](../30-api-reference/internal-contract-and-events.md) |
| [2026-b2c-to-b2b-vendor-onboarding-rca.md](./2026-b2c-to-b2b-vendor-onboarding-rca.md) | 2026-10-03 | Forensik insiden `suci_testing@gmail.com` / `rumah.com` tersimpan di `usr_admin_001`, 14 root causes (`RC-01..14`), 12 temuan keamanan (`S-01..12`), dan remediasi `VendorOnboardingPolicy`, `ShopPresenter`, `ShopOwnershipGuard`, `VendorRoleReconciler` (`docs/fix-plans/fix-vendor-flow/00..07`) | Resolved (sebagian hardening S-05 di backlog) | [B2C Seller Onboarding UX](../60-frontend-integration/b2c-seller-onboarding-ux.md), [ADR-0001](../90-decisions/ADR-0001-hybrid-shop-tiers-and-onboarding-state-machine.md) |
| [2026-admin-vendor-filters-fix.md](./2026-admin-vendor-filters-fix.md) | 2026-10 | Perbaikan `/api/v1/admin/shops` tanpa paginasi, *dead search UI* di `VendorApprovalPage`, pemotongan 20 baris di `/api/v1/admin/withdrawals`, dan penambahan top-level `summary` badge (`docs/vendor-module/fix-filter-vendor.md`) | Resolved | [B2B Seller Center & Admin Workspace](../60-frontend-integration/b2b-seller-center-workspace.md), [API Withdrawals & Admin](../30-api-reference/withdrawals-and-admin.md) |
| [2026-vendor-wallet-and-promo-filters-fix.md](./2026-vendor-wallet-and-promo-filters-fix.md) | 2026-10 | Perbaikan pemotongan 20 baris pada mutasi Wallet Ledger & Riwayat Penarikan (`VendorWalletTransactionQueryDto`, `VendorWithdrawalQueryDto`, klik Sub-Order ID) serta perbaikan 3-tab Promosi Vendor (`docs/vendor-module/fix-filter-wallet-vendor.md`, `fix-filter-promo-vendor.md`) | Resolved | [Wallet, Withdrawal, Staff & Promo UI](../60-frontend-integration/wallet-withdrawal-staff-and-promo-ui.md), [API Wallet & Ledger](../30-api-reference/wallet-and-ledger.md) |
| [2026-bank-account-step-up-otp-audit.md](./2026-bank-account-step-up-otp-audit.md) | 2026-05 | Audit penggantian simulasi `otp !== '123456'` di `bank-account.service.ts` dengan `OtpService` riil + 48h cooling-off (`docs/fix-plans/fixing-auth/04-critical-operations-step-up-otp.md`), termasuk catatan stub `resend-otp` dan guard admin | Partially Resolved (backlog `resend-otp` & `AdminBankAccountController`) | [API Bank Accounts & Admin](../30-api-reference/bank-accounts-and-admin.md), [ADR-0004](../90-decisions/ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md) |
| [2026-vendor-rbac-and-portal-segregation.md](./2026-vendor-rbac-and-portal-segregation.md) | 2026-09-30 & 2026-11-13 | Audit `PermissionsGuard` non-aktif, standardisasi rename permission vendor (`shop:approve` → `vendor:approve`, `vendor:update` → `shop:update`, `wallet:withdraw` → `wallet:withdrawal:request`), 5 preset role vendor, dan kebijakan Strict Portal Segregation (`docs/rbac-redesign/01,03`) | Resolved | [Katalog Permission](../40-security/permission-catalog.md), [ADR-0005](../90-decisions/ADR-0005-multi-tenant-staff-subaccounts-and-pg-audit-logs.md) |
