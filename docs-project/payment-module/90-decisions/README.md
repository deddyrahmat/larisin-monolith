---
title: Architectural Decision Records (ADR) — Payment Module
module: payment-module
doc_type: adr-index
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - scripts/seed/run-all.ts
---

# Architectural Decision Records (ADR) — Payment Module

Direktori ini mencatat seluruh keputusan arsitektur signifikan (*Architectural Decision Records*) pada sub-sistem **Payment Module** (Pay-In Midtrans Snap/Core API, Rekonsiliasi, Closed-Loop Refund, Pencairan Midtrans IRIS, dan WebSocket Realtime) di **Larisin Monolith**. Setiap dokumen mengikuti standar **MADR 4.0** (*Markdown Any Decision Records*).

---

## Siklus Hidup ADR (Lifecycle Workflow)

Setiap keputusan arsitektur melewati tahapan status terstruktur berikut agar seluruh konteks bisnis, alternatif yang dipertimbangkan, dan *trade-off* teknis tetap dapat diaudit lintas generasi tim engineer:

```mermaid
flowchart LR
    Proposed["proposed (Draft RFC / Review Tim)"] --> Accepted["accepted (Berlaku di Produksi)"]
    Proposed --> Rejected["rejected (Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated (Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded (Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Immutabilitas Historis**: Dilarang menghapus atau menimpa makna historis ADR yang sudah disetujui. Jika keputusan berubah secara fundamental (misalnya migrasi `PaymentGateway` ke Redis Adapter multi-instance atau penambahan tabel `BuyerWallet`), buat ADR baru (`ADR-0008-...`), ubah status ADR lama menjadi `superseded`, dan tautkan penggantinya.
2. **Struktur MADR 4.0 Wajib**: Setiap ADR wajib memuat lengkap bagian *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (baik **Positive Consequences** maupun **Negative Consequences**), serta *Pros and Cons of the Options*.
3. **Terverifikasi Kode (`source_of_truth`)**: Setiap ADR wajib merujuk pada berkas aktual di `src/` atau `scripts/` dan bersikap transparan terhadap keterbatasan (*technical debt*) yang masih ada pada kode berjalan.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
|---|---|:---:|---|---|
| [ADR-0001](./ADR-0001-authoritative-amount-via-order-contract.md) | Resolusi Nominal Tagihan Otoritatif & Kepemilikan Pesanan via `ORDER_CONTRACT` (Abaikan `dto.amount`) | Accepted | 2026-11-24 | `@team-payment` |
| [ADR-0002](./ADR-0002-facade-and-srp-payment-services.md) | Dekomposisi `PaymentService` Monolitik Menjadi Pola Facade + SRP Domain Services | Accepted | 2026-11-24 | `@team-payment` |
| [ADR-0003](./ADR-0003-fail-closed-iris-mode-and-maker-checker.md) | Mode Midtrans IRIS Eksplisit *Fail-Closed*, Isolasi Kunci Snap/IRIS, Raw-Body SHA-512 & Dual-Control Maker-Checker | Accepted | 2026-11-24 | `@security-team` |
| [ADR-0004](./ADR-0004-closed-loop-refund-and-two-phase-locking.md) | Mesin *Closed-Loop Refund* 2-Fase dengan PostgreSQL `FOR UPDATE` Row Locking & Matriks Alokasi Biaya | Accepted | 2026-11-24 | `@team-payment` |
| [ADR-0005](./ADR-0005-exclusive-payment-module-ownership-of-iris.md) | Kepemilikan Eksklusif Midtrans IRIS & Webhook `/payments/webhook/iris` di `PaymentModule` (Komunikasi Event dengan `VendorModule`) | Accepted | 2026-11-24 | `@team-payment` |
| [ADR-0006](./ADR-0006-eventemitter2-websocket-isolation-from-chat.md) | Penggantian Redis Pub/Sub dengan `EventEmitter2` & Isolasi `PaymentGateway` dari `ChatGateway` pada Shared Namespace `/` | Accepted | 2026-11-24 | `@team-payment` |
| [ADR-0007](./ADR-0007-zero-pollution-seeding-for-payments.md) | Kebijakan *Zero-Pollution Seeding* untuk Basis Data `larisin_payments` | Accepted | 2026-11-24 | `@team-payment` |
