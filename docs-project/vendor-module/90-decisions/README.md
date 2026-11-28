---
title: Architectural Decision Records (ADR) — Vendor Module
module: vendor-module
doc_type: adr-index
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
---

# Architectural Decision Records (ADR) — Vendor Module

Direktori ini mencatat keputusan-keputusan arsitektur signifikan (*Architectural Decision Records*) pada sub-sistem **Vendor Module & Seller Ecosystem** di Larisin Monolith. Seluruh dokumen mengikuti standar **MADR 4.0** (*Markdown Any Decision Records*).

---

## Siklus Hidup ADR (Lifecycle Workflow)

Setiap keputusan arsitektur melewati tahapan status berikut agar riwayat keputusan dan *trade-off* teknis dapat diaudit tanpa menghapus konteks historis:

```mermaid
flowchart LR
    Proposed["proposed (Draft RFC / Diskusi Tim)"] --> Accepted["accepted (Berlaku di Produksi)"]
    Proposed --> Rejected["rejected (Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated (Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded (Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Immutabilitas Historis**: Jangan menghapus atau mengganti nama file ADR lama. Jika keputusan berubah secara fundamental (misalnya memindahkan *audit log* dari PostgreSQL ke ClickHouse atau mengganti *pessimistic lock* dengan arsitektur ledger berbasis event-sourcing penuh), buat ADR baru (`ADR-0007-...`), ubah status ADR lama menjadi `superseded`, dan cantumkan tautan ke penggantinya.
2. **Wajib MADR 4.0 Lengkap**: Setiap ADR wajib memuat *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (mencakup **Positive Consequences** dan **Negative Consequences**), serta *Pros and Cons of the Options*.
3. **Terverifikasi Kode (`source_of_truth`)**: Setiap ADR wajib mencantumkan file aktual di `src/` yang menjalankan keputusan tersebut, termasuk *Implementation Note* transparan bila masih ada *technical debt* di kode berjalan.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
|---|---|:---:|---|---|
| [ADR-0001](./ADR-0001-hybrid-shop-tiers-and-onboarding-state-machine.md) | Model Hybrid Shop Tiers (`ACTIVE_BASIC` → `ACTIVE_VERIFIED`), Onboarding State Machine Terpusat & Role Reconciler | Accepted | 2026-11-24 | `@team-vendor` |
| [ADR-0002](./ADR-0002-double-entry-wallet-ledger-and-pessimistic-locking.md) | Double-Entry Immutable Wallet Ledger (`Decimal(15,2)`), Pessimistic Row Locking & Preservasi Subsidi Voucher Platform | Accepted | 2026-11-24 | `@team-vendor` |
| [ADR-0003](./ADR-0003-four-layer-withdrawal-engine-and-iris-delegation.md) | Mesin Penarikan Dana 4 Lapis & Pendelegasian Eksekusi Midtrans IRIS ke `PaymentModule` via `EventEmitter2` | Accepted | 2026-11-24 | `@team-vendor` |
| [ADR-0004](./ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md) | Entitas Khusus `ShopBankAccount`, Step-Up OTP via `OtpService` & Masa Pengamanan Cooling-Off 48 Jam | Accepted | 2026-11-24 | `@security-team` |
| [ADR-0005](./ADR-0005-multi-tenant-staff-subaccounts-and-pg-audit-logs.md) | Sub-Akun Staf Multi-Tenant (Double-Job), Strict Portal Segregation & Audit Log 180 Hari di PostgreSQL | Accepted | 2026-11-24 | `@team-vendor` |
| [ADR-0006](./ADR-0006-decoupled-stateless-vendor-media-and-native-viewing.md) | Decoupled Stateless Vendor Media Upload, Magic-Bytes Policy & Native Browser Document Viewing | Accepted | 2026-11-24 | `@team-vendor` |
