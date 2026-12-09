---
title: Architectural Decision Records (ADR) — Order Module
module: order-module
doc_type: adr-index
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/prisma/order/schema.prisma
  - scripts/seed/seed-order.ts
---

# Architectural Decision Records (ADR) — Order Module

Direktori ini menyimpan seluruh **Architectural Decision Records (ADR)** yang membentuk desain arsitektur **Order Module & Multi-Vendor Commerce Engine** di Larisin Monolith. Seluruh keputusan mengikuti format baku **MADR 4.0** (*Markdown Any Decision Records*) agar junior maupun senior developer memahami konteks, opsi yang ditolak, konsekuensi positif maupun negatif, serta pemicu peninjauan ulang (*revisit triggers*).

---

## Siklus Hidup ADR (Lifecycle Workflow)

```mermaid
flowchart LR
    Proposed["proposed (RFC / Diskusi Tim)"] --> Accepted["accepted (Berlaku di Produksi)"]
    Proposed --> Rejected["rejected (Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated (Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded (Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Immutabilitas Historis**: Jangan menghapus atau mengganti nama file ADR lama. Jika keputusan berubah secara fundamental (misalnya migrasi dari *lazy SLA evaluation* ke *distributed cron scheduler* atau menambahkan `Idempotency-Key` persisten di Redis/PostgreSQL), buat ADR baru (`ADR-0008-...`), tandai ADR terkait sebagai `superseded`, dan tautkan penggantinya.
2. **Standar MADR 4.0 Lengkap**: Setiap ADR wajib memuat bagian *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (**Positive Consequences** dan **Negative Consequences**), serta *Pros and Cons of the Options*.
3. **Verifikasi Berbasis Kode (`source_of_truth`)**: Setiap ADR wajib mencantumkan file aktual di `src/` atau `scripts/` yang mengimplementasikan keputusan tersebut, disertai catatan jujur (*Implementation Note*) apabila terdapat *technical debt* pada kode berjalan.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
|---|---|:---:|---|---|
| [ADR-0001](./ADR-0001-multi-vendor-parent-suborder-split-and-snapshots.md) | Pemecahan Multi-Vendor 1 `ParentOrder` + N `SubOrder`, Single Shipment Package & Immutable Snapshots | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0002](./ADR-0002-granular-packed-status-and-b2c-presentation-merge.md) | Status Granular `PACKED` di Database & Penggabungan Visual Khusus Presentasi B2C | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0003](./ADR-0003-platform-funded-voucher-subsidy-and-suborder-gmv-ssot.md) | Subsidi Voucher 100% Platform, `sub_orders` sebagai GMV SSOT & Paritas 5-Step Waterfall | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0004](./ADR-0004-force-login-cart-and-zero-pollution-seeding.md) | Force-Login Cart, Wajib `clearCart()` saat Logout & Zero-Pollution Master Seeding | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0005](./ADR-0005-zero-polling-reactive-sync-and-infinite-scroll.md) | Eliminasi Background Polling, Sinkronisasi Reaktif 4-Tier & B2C Hybrid Infinite Scroll | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0006](./ADR-0006-phase-based-cancellation-and-7day-dispute-escrow.md) | Pembatalan Berbasis Fase, Closed-Loop Refund Delegation & Proteksi Sengketa Escrow 7 Hari | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0007](./ADR-0007-decoupled-dispute-media-and-hybrid-suborder-rbac.md) | Decoupled Dispute Media via File Gateway & Hybrid SubOrder RBAC | Accepted | 2026-11-24 | `@team-order` |
| [ADR-0008](./ADR-0008-zero-decimal-idr-rounding-and-remainder-allocation.md) | Zero-Decimal IDR Policy, Matriks Arah Pembulatan & Hamilton Remainder Allocation | Accepted | 2026-12-08 | `@team-order` |
| [ADR-0009](./ADR-0009-cart-availability-state-machine-and-non-destructive-lifecycle.md) | Cart Availability State Machine, Non-Destructive Evaluate-on-Read & Variant Identity | Accepted | 2026-12-08 | `@team-order` |
