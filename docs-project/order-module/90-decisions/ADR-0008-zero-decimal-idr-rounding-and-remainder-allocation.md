---
title: "ADR-0008: Zero-Decimal IDR Policy, Matriks Arah Pembulatan & Hamilton Remainder Allocation"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/core/domain/idr-money.policy.ts
  - src/modules/order/domain/order-pricing.policy.ts
  - src/modules/order/domain/voucher-allocation.policy.ts
  - src/modules/order/domain/voucher-eligibility.policy.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/voucher.service.ts
  - src/core/services/report-exporter.service.ts
  - src/prisma/order/schema.prisma
  - src/prisma/payment/schema.prisma
  - src/prisma/vendor/schema.prisma
---

# ADR-0008: Zero-Decimal IDR Policy, Matriks Arah Pembulatan & Hamilton Remainder Allocation

## Context and Problem Statement

Dalam sistem e-commerce multi-vendor yang memproses mata uang Rupiah (IDR), selisih pembulatan sebesar Rp 1 atau Rp 2 dapat terjadi ketika:
1. Membagi nilai voucher promo ke beberapa item / toko (`Rp 10.000 / 3 = Rp 3.333,33...`),
2. Menghitung komisi platform berbasis persentase (`adminFee = subtotal * 2.5%`),
3. Menghitung harga produk diskon persentase di B2C vs Backend,
4. Membandingkan tagihan sistem (`ParentOrder.totalAmount`) terhadap `gross_amount` Midtrans, dan
5. Mengekspor laporan keuangan XLSX/CSV atau menghitung saldo `SellerWallet` yang sebelumnya memakai `DECIMAL(12, 2)`, `DECIMAL(15, 2)`, atau `Float`.

Tanpa kebijakan bisnis yang terkunci di level transaksi, laporan rekonsiliasi keuangan mengalami *rounding drift* (selisih antara total detail item/toko dengan induknya), kebocoran margin, serta konflik audit antara Portal Admin, Portal Vendor, dan mutasi Midtrans.

---

## Decision Drivers

- **Zero-Decimal IDR (`Rp 1` Satuan Terkecil):** Seluruh nominal IDR pada transaksi aktif, ledger, wallet, refund, dan ekspor CSV/XLSX wajib disimpan dan ditransmisikan sebagai bilangan bulat IDR (`Decimal(15, 0)` / integer `number`), tanpa pecahan sen.
- **Prinsip Akuntansi `Total Bagian = Total Keseluruhan`:** Selisih alokasi antar-item/toko wajib tepat **Rp 0**.
- **Sinkronisasi Multi-Layer:** Rumus diskon produk di B2C (`@larisin/utils`), Checkout/Voucher Backend, Ledger, Payment Gateway, dan Portal B2B Admin/Vendor harus identik 100%.

---

## Considered Options

- **Opsi 1:** Mempertahankan `DECIMAL(12, 2)` / `Float` di DB dan melakukan pembulatan ad-hoc `Math.round()` di tampilan/ekspor saja.
- **Opsi 2:** Mengunci kebijakan pembulatan terpusat di pure domain (`idr-money.policy.ts`, `order-pricing.policy.ts`, `voucher-allocation.policy.ts`) disertai migrasi skema `Decimal(15, 0)`, **Hamilton Largest Remainder Method**, dan akun penampung teraudit `rounding_adjustment`.

---

## Decision Outcome

Opsi terpilih: **Opsi 2**. Seluruh aturan bisnis dikunci permanen sebagai berikut:

1. **Zero-Decimal Policy (`Decimal(15, 0)`):**
   - Seluruh kolom moneter aktif pada `larisin_orders`, `larisin_payments` (`Payment.amount`, `Refund.amount`, `Payment.gatewayGrossAmount`), dan `larisin_vendors` menggunakan `Decimal(15, 0)` (dengan `PlatformSettings.commissionRate` bertipe `Decimal(5, 2)`).
   - Seluruh DTO mutasi transaksi (`CreateParentOrderDto`, `CreateCartItemDto`, `CreateVoucherDto`, `CreateSubOrderDisputeDto`, `CreatePaymentDto`, `CreateRefundDto`, `CreateAdminRefundDto`, `CreateWithdrawalDto`) menegakkan `@IsInt()`.
   - Ekspor CSV dan XLSX (`ReportExporterService` & `exportToCsv`) wajib mengeluarkan bilangan bulat murni (`cell.numFmt = '"Rp"#,##0'`, CSV tanpa format teks `"Rp..."` untuk kolom `currency`).

2. **Matriks Arah Pembulatan Baku:**
   - **Komisi Platform (`adminFee`):** **`CEIL`** per `SubOrder` (`computePlatformCommission()`, setara Excel `=ROUNDUP(Subtotal * Tarif%, 0)`), demi melindungi margin platform.
   - **Diskon Produk Toko:** **`HALF_UP` pada nominal diskon** (`basePrice - roundHalfUp(basePrice * discountPercent / 100)` via `computeDiscountedUnitPrice()`), identik antara Backend dan B2C `@larisin/utils/idr-pricing`.
   - **Voucher Persentase:** **`FLOOR`** per transaksi (`computePercentageVoucherDiscount()`), *fail-closed* ke Rp 0 jika `maxDiscountAmount` tidak positif.
   - **Refund Buyer:** Mengunci hasil `allocatedDiscount` saat checkout (`buyerPaidAmount = subtotal + shipping - allocatedDiscount`); custom partial refund menggunakan **`FLOOR`**.

3. **Alokasi Sisa (Hamilton Largest Remainder Method):**
   - `allocateProrataIdr()` & `allocateVoucherDiscountProrata()` membagi secara floor lalu membagikan sisa Rp 1 per item berdasarkan pecahan sisa terbesar.
   - *Tie-breaker* deterministik: **`bobot/subtotal terbesar → indeks item terakhir`** (sehingga 3 item × Rp 100.000 dengan voucher Rp 10.000 menghasilkan `[3333, 3333, 3334]`).
   - Diterapkan juga pada pemecahan komisi per item pada Ledger Admin (`getLedgerReports()`).

4. **Akun Penampung `rounding_adjustment` (Non-Double-Count):**
   - `Payment.gatewayGrossAmount` (`Decimal(15,0)?`) dan `Payment.roundingAdjustment` (`Int @default(0)`, bernilai `ROUND_HALF_UP(gatewayGross) - expectedAmount`) disimpan permanen pada `Payment` dan diekspos melalui `PAYMENT_CONTRACT.getPaymentsReconciliationByOrderIds()`.
   - Pada Ledger per `SubOrder`, `gatewayGrossAmount` dan `roundingAdjustment` diatribusikan hanya ke `SubOrder` terakhir dari setiap `ParentOrder` agar penjumlahan `=SUM()` tidak pernah double-count.
   - Rekonsiliasi admin hanya mengizinkan toleransi `1 <= |roundingDifference| <= 2` dengan persetujuan eksplisit (`SETTLE_WITH_ROUNDING_ADJUSTMENT`).

5. **5 Hukum Invarian Akuntansi (`assertOrderAccountingInvariants()`):**
   - `SUM(item.subtotal) === shop.subtotal`
   - `SUM(item.allocatedDiscount) === shop.discountAmount`
   - `SUM(shop.subtotal/shipping/adminFee/discount) === parent.*`
   - `parent.totalAmount + parent.discountAmount === SUM(shop.netPayout) + parent.totalAdminFee`
   - `SUM(shop.buyerPaidAmount) === parent.totalAmount`

### Positive Consequences

- Rekonsiliasi Ledger Admin, Wallet Vendor, Invoice Pembeli, dan CSV/XLSX mencapai keseimbangan **Rp 0** (diverifikasi via property test **10.000 transaksi acak**).
- Hilangnya kebocoran `adminFee` 2% pada tampilan struk/checkout B2C (`grandTotal = subtotal + shipping - voucherDiscount`).

### Negative Consequences

- Perubahan skema `Decimal(12, 2)` / `Float` → `Decimal(15, 0)` mewajibkan eksekusi script audit pre-migrasi `scripts/migrations/2026-zero-decimal-idr-audit.ts` sebelum `prisma db push`.
- **Revisit Trigger:** Jika di masa depan platform mendukung pembayaran multi-mata uang non-IDR (seperti USD/SGD yang menggunakan pecahan sen), kebijakan ini perlu diparameterisasi berdasarkan kode ISO-4217 mata uang.
