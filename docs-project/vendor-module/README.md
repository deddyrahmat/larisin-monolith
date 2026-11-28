---
title: Vendor Module & Seller Ecosystem
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/repository/vendor-prisma.service.ts
  - src/prisma/vendor/schema.prisma
  - src/modules/media/media.controller.ts
  - src/core/audit/shop-audit.publisher.ts
---

# Vendor Module & Seller Ecosystem

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Clean Architecture & Fintech Ledger)
> **Subsystem**: `src/modules/vendor/` (36 file, 10 controllers) + Vendor Onboarding Media di `src/modules/media/`
> **Base Rute**: `/api/v1/` | **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_vendors` (`VENDOR_DATABASE_URL`, Prisma Schema `src/prisma/vendor/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Vendor Module** adalah pusat pengelolaan ekosistem penjual (*merchant*) pada **Larisin Monolith**. Modul ini bertanggung jawab atas siklus hidup pendaftaran dan verifikasi KYC toko (*hybrid tier* `ACTIVE_BASIC` → `ACTIVE_VERIFIED`; *catatan kode aktual*: upgrade `SellerWallet` bersifat satu arah tanpa downgrade otomatis saat `REJECT`/`SUSPENDED`, lihat [Alur KYC](./20-business-flows/kyc-verification-and-admin-review.md) & [Security Backlog](./40-security/security-controls.md)), pengaturan profil toko dan kurir pengiriman, manajemen sub-akun staf toko beserta peran kustom per-toko dan jejak audit aktivitas (*180-day rolling audit trail*), akuntansi dompet penjual (*Double-Entry Ledger* berbasis `Decimal(15,2)` dengan *pessimistic row lock*), pengelolaan rekening bank toko dengan *48-hour cooling-off*, serta mesin penarikan dana 4 lapis (*4-Layer Withdrawal Security Engine*) yang mendelegasikan eksekusi transfer Midtrans IRIS ke `PaymentModule`.

Sesuai prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini **tidak** menyimpan data katalog produk/diskon/banner (`ProductCatalogModule`), voucher/pesanan/dashboard order (`OrderModule`), maupun klien HTTP & webhook Midtrans IRIS (`PaymentModule`). Seluruh interaksi lintas modul dilakukan secara terkontrol melalui `VENDOR_CONTRACT`, `ShopAuditPublisher`, `USER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, dan `EventEmitter2`.

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph VendorModule ["Vendor Module (Seller Bounded Context)"]
        SHOP["Shop & Onboarding<br/>(Register, OnboardingPolicy, KYC, Admin Review)"]
        PROFILE["Profile, Couriers & Stock Lock<br/>(Shop Settings, 7 Couriers, Active Stock Check)"]
        MEDIA["Vendor Media<br/>(KTP, NPWP, Logo, Banner via File Gateway)"]
        STAFF["Staff, Custom Roles & Audit<br/>(5 Preset Roles, Invitations, 180d Activity Log)"]
        WALLET["Seller Wallet & Ledger<br/>(Decimal 15,2, FOR UPDATE, Escrow Settlement)"]
        BANK["Shop Bank Accounts<br/>(Max 3, Step-Up OTP, 48h Cooling-Off, ChangeLog)"]
        WD["Withdrawals & SLA Cron<br/>(4-Layer Engine, Buffer 600k, Express <= 10jt)"]
    end

    CLIENT["Storefront B2C / Portal B2B / Admin Panel"] -->|"HTTPS /api/v1/*"| VendorModule
    VendorModule -->|"USER_CONTRACT (Role Sync, Custom Roles, Staff User)"| USER["User & Auth Module"]
    VendorModule -->|"PLATFORM_SETTINGS_CONTRACT (Quotas, Retention)"| ORDER["Order Module"]
    ORDER -->|"Event: suborder.completed"| VendorModule
    VendorModule -->|"Event: stock.check-active-orders (emitAsync)"| ORDER
    VendorModule -->|"Event: payout.initiate"| PAY["Payment Module (Midtrans IRIS)"]
    PAY -->|"Event: payout.queued / completed / failed"| VendorModule
    VendorModule -->|"OtpService & Events (vendor.*, user.staff_invited)"| NOTIF["Notification Module"]
    PROD["Product Catalog Module"] -->|"In-Process DI (VENDOR_CONTRACT & ShopAuditPublisher)"| VendorModule
    CHAT["Chat Module"] -->|"In-Process DI (VENDOR_CONTRACT.getShopById saja)"| VendorModule
    VendorModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_vendors")]
    VendorModule -->|"ioredis (Idempotency, Lock, OTP, Rate Limit)"| REDIS[("Redis DB 0")]
    MEDIA -->|"VENDOR_FILE_GATEWAY_TOKEN"| FG["File Gateway Service :8001"]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Shop, Onboarding & KYC** | `VendorController`, `AdminVendorController`, `VendorOnboardingPolicy`, `VendorRoleReconciler` | Registrasi toko (`Idempotency-Key`), state machine onboarding, submit KYC, review/approve/verify/suspend oleh Admin |
| **Store Profile, Couriers & Stock Lock** | `VendorController`, `ProductStockController`, `ShopOwnershipGuard` | Pembaruan profil toko, konfigurasi 7 kurir pengiriman, proteksi stok habis saat ada pesanan aktif (`409 Conflict`) |
| **Vendor Media Upload** | `VendorMediaController`, `MediaController` (`vendor-onboarding-*`) | Upload stateless KTP/NPWP/logo/banner dengan verifikasi magic-bytes, batas dimensi `4096×4096`, dan limit 15 req/menit/user |
| **Staff, Custom Roles & Audit Trail** | `VendorStaffController`, `VendorStaffService`, `ShopAuditPublisher`, `VendorMaintenanceScheduler` | 5 preset role, custom role terisolasi per toko, undangan dual-path (aktivasi/terima), audit log 180 hari + export XLSX/CSV |
| **Seller Wallet & Escrow Settlement** | `WalletController`, `WalletService`, `VendorEventHandler` | Akuntansi double-entry `Decimal(15,2)`, row locking `FOR UPDATE`, pencairan escrow dari `suborder.completed` |
| **Shop Bank Accounts** | `BankAccountController`, `AdminBankAccountController`, `BankAccountService` | Maks 3 rekening aktif, Step-Up OTP, *48-hour cooling-off* di production, change-log audit, flagging/blocking admin |
| **Withdrawals & IRIS Orchestration** | `WithdrawalController`, `AdminWithdrawalController`, `WithdrawalService`, `WithdrawalCronService` | 4-Layer Withdrawal Engine (OTP, 1 tiket aktif, buffer Rp 600rb / BASIC Rp 5jt, express ≤ Rp 10jt), delegasi Midtrans IRIS ke `PaymentModule` |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Vendor Module & Seller Ecosystem
Framework: NestJS 12 (Fastify Adapter) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Database: PostgreSQL 16 (Dedicated DB: larisin_vendors, Schema: public)
Database Env & Pool: VENDOR_DATABASE_URL (DB_POOL_MAX_VENDOR=3, DB_SLOW_QUERY_THRESHOLD_MS=150)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-vendor)
Relational Models: 10 Tables, 11 Enums (Monetary Precision: Decimal(15, 2))
In-Memory Store: Redis DB 0 (Idempotency, Maintenance Lock, Rate Limit, OTP)
Financial Policies (Code-Verified):
  - Mandatory Operational Buffer: Rp 600.000
  - Minimum Withdrawal: Rp 100.000
  - BASIC Wallet Monthly Limit: Rp 5.000.000 (VERIFIED: Unlimited / null; catatan: upgrade tier satu arah tanpa downgrade saat REJECT/SUSPENDED & monthlyWithdrawnAmount belum di-increment)
  - Daily Express Anti-Smurfing Threshold: <= Rp 10.000.000 (Auto PROCESSING) | > Rp 10.000.000 (PENDING_REVIEW)
  - Midtrans IRIS Disbursement Fee: Rp 5.000 (MIDTRANS_IRIS_DISBURSEMENT_FEE, borne by vendor)
  - Bank Account Cooling-Off: 48 Jam (NODE_ENV=production)
Inter-Module Communication:
  - Exported Sync: VENDOR_CONTRACT (5 methods), ShopAuditPublisher, VendorStaffService
  - Consumed Sync: USER_CONTRACT, PLATFORM_SETTINGS_CONTRACT
  - Async Events: 16 Emitted Events (2 orphan: admin.withdrawal_sla_reminder, product-stock-depleted), 6 Listened Events (EventEmitter2)
  - Scheduled Jobs: WithdrawalCronService (Hourly SLA), VendorMaintenanceScheduler (02:30 Daily)
Standard Response: ResponseInterceptor & GlobalExceptionFilter (StreamableFile bypass untuk export)
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `vendor-module` dan menguji data toko bawaan di mesin lokal:

1. Pastikan `.env` sudah memuat `VENDOR_DATABASE_URL`, `USER_DATABASE_URL`, `REDIS_HOST`, `VENDOR_FILE_GATEWAY_TOKEN`, dan `MIDTRANS_IRIS_MODE=simulation`.
2. Jalankan instalasi, generate Prisma Client, seeding master data (`user`, `regions`, `vendor`), dan jalankan server:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm run seed -- --only=user,regions,vendor
pnpm run start:dev
```

3. Verifikasi profil toko publik hasil seeding (`shp_vendor_001`):

```bash
curl -s http://localhost:8010/api/v1/vendors/shp_vendor_001 | head -c 300
```

Panduan konfigurasi lengkap (termasuk 3 skenario `MIDTRANS_IRIS_*`, daftar 30 toko & 5 akun staf QA, serta perintah PowerShell Windows) tersedia di [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md).

---

## 5. Panduan Jalur Membaca (Reader Pathways)

- **Backend & Junior Developer**:
  1. [00-overview/architecture.md](./00-overview/architecture.md) dan [00-overview/glossary.md](./00-overview/glossary.md) untuk memahami arsitektur & istilah fintech/vendor.
  2. [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) dan [10-data-model/redis-keys.md](./10-data-model/redis-keys.md).
  3. [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) → [50-guides/protecting-a-vendor-endpoint.md](./50-guides/protecting-a-vendor-endpoint.md) → [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md).

- **Frontend & Mobile Developer**:
  1. [30-api-reference/README.md](./30-api-reference/README.md) dan [30-api-reference/error-codes.md](./30-api-reference/error-codes.md).
  2. Katalog endpoint sesuai fitur: [shops-and-onboarding.md](./30-api-reference/shops-and-onboarding.md), [vendor-media.md](./30-api-reference/vendor-media.md), [staff-roles-and-audit.md](./30-api-reference/staff-roles-and-audit.md), [wallet-and-ledger.md](./30-api-reference/wallet-and-ledger.md), [withdrawals-and-admin.md](./30-api-reference/withdrawals-and-admin.md), [bank-accounts-and-admin.md](./30-api-reference/bank-accounts-and-admin.md).
  3. Seluruh panduan UI/UX di [60-frontend-integration/](./60-frontend-integration/).

- **QA & Automated Tester**:
  1. [20-business-flows/](./20-business-flows/) untuk seluruh skenario *happy path*, *edge cases*, dan *concurrency*.
  2. [40-security/security-controls.md](./40-security/security-controls.md) untuk rate limit, anti-smurfing, dan *security backlog*.
  3. [50-guides/testing.md](./50-guides/testing.md) untuk template `node:test` dan matriks skenario QA.

- **Security Engineer, Finance Ops, SRE & Tech Lead**:
  1. [40-security/permission-catalog.md](./40-security/permission-catalog.md) dan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) (UU PDP & 4 Production Runbooks).
  2. [90-decisions/README.md](./90-decisions/README.md) dan [99-history/README.md](./99-history/README.md).

---

## 6. Indeks Dokumen Lengkap (51 File)

```text
vendor-module/
├── README.md                                        # Halaman ini
├── CHANGELOG.md                                     # Log perubahan spesifikasi modul
├── MIGRATION-MAP.md                                 # Peta audit 41 dokumen legacy dari docs/
├── 00-overview/                                     # [Explanation] Arsitektur & glosarium
│   ├── architecture.md
│   └── glossary.md
├── 10-data-model/                                   # [Reference] Prisma ERD, Kamus Data & Redis Keys
│   ├── erd-and-data-dictionary.md
│   └── redis-keys.md
├── 20-business-flows/                               # [Explanation] 9 Alur Bisnis & Sequence Diagrams
│   ├── shop-registration-and-onboarding.md
│   ├── kyc-verification-and-admin-review.md
│   ├── store-profile-media-and-couriers.md
│   ├── staff-invitations-and-custom-roles.md
│   ├── shop-activity-audit-and-maintenance.md
│   ├── wallet-ledger-and-escrow-settlement.md
│   ├── bank-accounts-and-cooling-off.md
│   ├── withdrawals-and-iris-payout.md
│   └── channel-discount-and-cross-module-boundaries.md
├── 30-api-reference/                                # [Reference] 57 REST Endpoints, Errors & Contracts
│   ├── README.md
│   ├── shops-and-onboarding.md
│   ├── vendor-media.md
│   ├── staff-roles-and-audit.md
│   ├── wallet-and-ledger.md
│   ├── withdrawals-and-admin.md
│   ├── bank-accounts-and-admin.md
│   ├── error-codes.md
│   └── internal-contract-and-events.md
├── 40-security/                                     # [Reference] RBAC, Kontrol Keamanan, UU PDP & Ops
│   ├── permission-catalog.md
│   ├── security-controls.md
│   └── data-privacy-and-operations.md
├── 50-guides/                                       # [How-To] 5 Panduan Praktis Developer Junior/Mid
│   ├── local-setup-and-configuration.md
│   ├── protecting-a-vendor-endpoint.md
│   ├── adding-a-shop-activity-audit.md
│   ├── testing.md
│   └── common-pitfalls.md
├── 60-frontend-integration/                         # [How-To] 4 Kontrak Integrasi UI/UX B2C & B2B
│   ├── b2c-seller-onboarding-ux.md
│   ├── b2b-seller-center-workspace.md
│   ├── vendor-media-and-kyc-upload-ux.md
│   └── wallet-withdrawal-staff-and-promo-ui.md
├── 90-decisions/                                    # [ADR] 6 Architectural Decision Records (MADR 4.0)
│   ├── README.md
│   └── ADR-0001..0006
└── 99-history/                                      # [History] 6 Catatan Audit, RCA & Perbaikan Lampau
    ├── README.md
    └── 2026-*.md
```
