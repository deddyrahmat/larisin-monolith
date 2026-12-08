---
title: Hardening Zero-Decimal IDR, Hamilton Remainder Allocation & Rekonsiliasi Transaksi (2026)
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/core/domain/idr-money.policy.ts
  - src/modules/order/domain/order-pricing.policy.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - scripts/migrations/2026-zero-decimal-idr-audit.ts
---

# Record Histori: Zero-Decimal IDR & Transaction Rounding Hardening (2026)

## Ringkasan Inisiatif

Menghilangkan seluruh *rounding drift* (selisih Rp 1–2) serta ketidaksesuaian antar-modul pada proses checkout, alokasi voucher prorata, perhitungan komisi, refund, wallet vendor, rekonsiliasi payment gateway, serta ekspor laporan keuangan CSV/XLSX.

## Akar Masalah yang Diselesaikan

1. Skema database moneter masih memakai `DECIMAL(12, 2)`, `DECIMAL(15, 2)`, dan `Float` (`Payment.amount`, `Refund.amount`, `PlatformSettings.commissionRate`), yang memungkinkan pecahan desimal masuk ke ledger.
2. Kalkulasi diskon produk di B2C (`Math.round`), `validateVoucherForCart` (unrounded `Decimal`), dan `createParentOrder` berbeda, disertai kebocoran kalkulasi `adminFee` 2% di halaman checkout & riwayat order B2C.
3. Tidak adanya kolom penampung `gatewayGrossAmount` & `roundingAdjustment` pada `Payment`, serta `totalRoundingAdjustment` dan kolom CSV/XLSX belum seragam integer murni.

## Tindakan & Verifikasi

- Mengimplementasikan [ADR-0008](../90-decisions/ADR-0008-zero-decimal-idr-rounding-and-remainder-allocation.md) di Backend (`larisin-monolith`) serta B2C/B2B (`microfrontend-gadgeton`).
- Menjalankan `scripts/migrations/2026-zero-decimal-idr-audit.ts --apply` (membersihkan 29 baris pecahan legacy pada DB lokal Docker) lalu `prisma db push` untuk 3 schema (`order`, `payment`, `vendor`) dan regenerasi Prisma Client.
- Memverifikasi 32 unit tests (termasuk **10.000 transaksi acak** property test), `tsc --noEmit`, `oxlint --type-aware`, `nest build`, serta type-check B2C & B2B tanpa error.
