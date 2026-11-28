---
title: "ADR-0002: Dekomposisi PaymentService Monolitik Menjadi Pola Facade + SRP Domain Services"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
---

# ADR-0002: Dekomposisi `PaymentService` Monolitik Menjadi Pola Facade + SRP Domain Services

## Context and Problem Statement

Seiring bertambahnya fitur finansial di `PaymentModule` — mulai dari checkout Snap idempoten, verifikasi webhook SHA-512, FDS `fraud_status` guard, *Active Reconciliation*, *Closed-Loop Refund* dengan row lock `FOR UPDATE`, orkestrasi pencairan Midtrans IRIS, hingga pelaporan & inquiry panel admin — `PaymentService` tumbuh menjadi satu *God Service* yang mencampurkan logika SDK eksternal, pemetaan status, query agregasi admin, transaksi penguncian refund, dan orkestrasi event.

Kondisi *God Service* tersebut menyebabkan tiga risiko nyata:

1. Perubahan pada fitur pelaporan admin berpotensi tidak sengaja mengganggu logika kritis webhook atau refund.
2. Logika pemetaan status Midtrans (`settlement`, `capture + challenge`, `expire`), ekstraksi nomor VA/kartu, serta pengecekan kesesuaian `gross_amount` terduplikasi di beberapa metode dengan risiko inkonsistensi.
3. Junior developer kesulitan mengaudit titik kritis finansial karena seluruh tanggung jawab bertumpuk dalam satu berkas panjang.

---

## Decision Drivers

- **Single Responsibility Principle (SRP)**: Setiap alur finansial kritis harus berdiri dalam service fokus yang dapat diaudit secara independen.
- **Zero Breaking Change untuk Konsumen**: `PaymentController`, `AdminPaymentController`, `PaymentGateway`, dan `PaymentContractImpl` harus tetap bisa memanggil `PaymentService` secara konsisten tanpa merusak DI wiring lintas modul.
- **DRY pada Fungsi Pure Finansial**: Matriks status Midtrans, perbandingan nominal `Decimal`, ekstraksi metadata VA/kartu, dan pemetaan tujuan refund harus memiliki satu sumber kebenaran (*pure utility functions*).
- **Testability**: Fungsi pure dan domain service terpisah jauh lebih mudah diuji unit secara terisolasi.

---

## Considered Options

- **Opsi 1 — Mempertahankan Satu `PaymentService` Besar dengan Helper Private**: Mengelompokkan kode hanya memakai komentar pemisah di dalam satu kelas.
- **Opsi 2 — Memecah Total Tanpa Facade (Controller Menyuntikkan 5 Service Langsung)**: Menghapus `PaymentService` dan memaksa controller serta kontrak bergantung pada banyak provider sekaligus.
- **Opsi 3 — Pola Application Facade (`PaymentService`) + SRP Domain Services + Pure Util**: Mempertahankan `PaymentService` sebagai Facade & orkestrator checkout/IRIS sambil mendelegasikan tanggung jawab khusus ke 4 service terfokus dan 1 modul utilitas murni.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Pola Application Facade (`PaymentService`) + SRP Domain Services + Pure Util**.

Pembagian tanggung jawab aktual di `src/modules/payment/`:

| Komponen | Berkas | Tanggung Jawab Tunggal (SRP) |
|---|---|---|
| **Application Facade** | `service/payment.service.ts` | Checkout Snap (`createPayment`), Redis Idempotency (`createPaymentWithIdempotency`), `canAccessOrderPayment`, orkestrasi event IRIS (`@OnEvent('payout.initiate')`, `handleIrisWebhookCallback`), serta delegasi 100% kompatibel mundur ke domain service lain. |
| **Gateway Adapter** | `service/midtrans.service.ts` | Inisialisasi SDK `midtrans-client` (`Snap` & `Iris`), konfigurasi *fail-closed* IRIS, builder callback URL, verifikasi tanda tangan SHA-512 constant-time (Pay-In & IRIS). |
| **Reconciliation Engine** | `service/payment-reconciliation.service.ts` | Verifikasi webhook Pay-In, FDS `fraud_status` guard, *gross amount* guard, transisi status atomik (`updateMany`), pencatatan `PaymentLog`, dan emisi event pasca-commit. |
| **Refund Engine** | `service/payment-refund.service.ts` | Mesin *Closed-Loop Refund* 2-fase dengan PostgreSQL `FOR UPDATE` row lock untuk jalur manual (`createRefund`), admin (`processRefundForAdmin`), dan pembatalan otomatis (`handleSubOrderCancelledRefund`). |
| **Admin & Batch Reporting** | `service/payment-admin.service.ts` | Query paginasi/filter/sort & KPI admin (`getAllPaymentsForAdmin`, `getAllRefundsForAdmin`), *live gateway inquiry* & rekonsiliasi admin, serta batch summary O(n) (`getPaymentsRefundSummaryByOrderIds`). |
| **Pure Metadata Util** | `utils/midtrans-metadata.util.ts` | Fungsi murni tanpa efek samping: `resolveMidtransPaymentStatus`, `isMidtransSettlementConfirmed`, `isGatewayAmountMatched`, `extractMidtransPaymentMetadata`, `resolveRefundDestinationMeta`, `buildDateRangeFilter`, `mapStatusCounts`. |

### Positive Consequences

- Isolasi domain finansial yang tegas: rekonsiliasi, refund, pelaporan admin, dan integrasi SDK Midtrans dapat diaudit dan dimodifikasi tanpa saling mencemari.
- Eliminasi duplikasi aturan bisnis kritis (FDS `challenge`, toleransi `Decimal < 0.01`, ekstraksi VA/kartu) melalui `midtrans-metadata.util.ts`.
- Seluruh controller (`PaymentController`, `AdminPaymentController`), WebSocket (`PaymentGateway`), dan kontrak lintas modul (`PaymentContractImpl`) tetap bergantung pada satu pintu masuk bersih (`PaymentService`).

### Negative Consequences

- Terdapat lapisan delegasi *pass-through* di `PaymentService` (seperti `getAllPaymentsForAdmin`, `createRefund`, `handleWebhookCallback`) yang sedikit menambah *boilerplate* saat menambah endpoint baru.
- **Implementation Note**: Meskipun dekomposisi SRP telah memudahkan pengujian unit secara arsitektural, saat ini masih terdapat **0 berkas `*.spec.ts`** pada `src/modules/payment/` sehingga manfaat *testability* belum terealisasi menjadi *automated regression suite*.

---

## Pros and Cons of the Options

### Opsi 1: Mempertahankan Satu `PaymentService` Besar dengan Helper Private

- **Good**, karena nol *boilerplate* delegasi antar-kelas dan satu berkas saja yang perlu dibuka.
- **Bad**, karena *cognitive load* tinggi (1.500+ baris jika digabung), batas tanggung jawab kabur, dan risiko regresi lintas fitur sangat besar.

### Opsi 2: Memecah Total Tanpa Facade (Controller Menyuntikkan 5 Service Langsung)

- **Good**, karena tidak ada metode delegasi tipis di kelas Facade.
- **Bad**, karena membocorkan detail internal komposisi service ke `PaymentController`, `AdminPaymentController`, dan modul eksternal yang mengimpor `PaymentService`, sehingga perubahan internal memaksa modifikasi banyak pemanggil.

### Opsi 3: Pola Application Facade (`PaymentService`) + SRP Domain Services + Pure Util

- **Good**, karena menggabungkan kebersihan SRP internal dengan stabilitas antarmuka eksternal (*Facade*) dan *reusability* fungsi pure.
- **Bad**, karena membutuhkan disiplin tim agar tidak menumpuk logika baru langsung di Facade melainkan menempatkannya di domain service yang tepat.
