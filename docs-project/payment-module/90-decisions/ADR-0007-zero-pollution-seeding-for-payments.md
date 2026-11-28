---
title: "ADR-0007: Kebijakan Zero-Pollution Seeding untuk Basis Data larisin_payments"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - scripts/seed/run-all.ts
  - package.json
  - src/prisma/payment/schema.prisma
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-admin.service.ts
---

# ADR-0007: Kebijakan *Zero-Pollution Seeding* untuk Basis Data `larisin_payments`

## Context and Problem Statement

Skrip master seeding `scripts/seed/run-all.ts` (`npm run seed`) mengisi data dasar (*master data baseline*) untuk 7 modul di `larisin-monolith`: `user`, `user-regions`, `vendor`, `product`, `order`, `review`, dan `blog`. Berbeda dari modul lain, basis data **`larisin_payments` sengaja dikecualikan** (tidak ada `seed-payment.ts` pada daftar `seeds`).

Jika pengembang menyisipkan baris `Payment`, `PaymentLog`, atau `Refund` sintetis langsung ke `larisin_payments` dengan `transactionToken` / `transactionId` palsu, akan muncul empat masalah serius saat pengembangan dan QA:

1. **Token Snap & TTL Kedaluwarsa Palsu**: `transactionToken` palsu tidak dikenal oleh server Midtrans Sandbox; ketika QA mengklik "Bayar" atau membuka `ReconcileDrawer`, Midtrans API selalu menolak dengan error `404 Transaction doesn't exist`.
2. **Kegagalan Uji Rekonsiliasi & Webhook Asli**: Pengujian `GET /api/v1/payments/:orderId/status`, `GET /api/v1/admin/payments/:orderId/inquire`, dan webhook SHA-512 dari Midtrans Sandbox memerlukan `orderId` yang benar-benar dibuat melalui `Snap.createTransaction`.
3. **Polusi KPI Finansial Admin**: Karena `PaymentAdminService` menghitung `totalGmv`, `paidCount`, dan `totalRefundAmount` secara global di seluruh tabel `Payment`/`Refund`, data dummy akan mengotori metrik GMV dan menyulitkan verifikasi rekonsiliasi saldo harian.
4. **Simulasi Refund Palsu**: Mencoba menjalankan *Direct Refund* Midtrans terhadap `transactionId` hasil seed selalu gagal di Midtrans Core API dan memicu *silent fallback* ke ledger internal, menutupi perilaku gateway yang sebenarnya.

---

## Decision Drivers

- **Keaslian Uji Midtrans Sandbox**: Setiap transaksi di `larisin_payments` wajib lahir dari alur checkout riil (`POST /api/v1/payments/charge`) agar `snapToken`, `expiresAt`, `vaNumber`, webhook SHA-512, inquiry, dan refund dapat diuji secara otentik terhadap Midtrans Sandbox.
- **Kebersihan Metrik Keuangan & Audit Trail**: Tabel `Payment`, `PaymentLog`, dan `Refund` harus mencerminkan transaksi terverifikasi tanpa polusi angka dummy.
- **Pencegahan False Positive QA**: Menghindari skenario di mana tombol `ReconcileDrawer` atau `MidtransReconcileModal` tampak rusak padahal penyebabnya adalah `transactionId` palsu dari skrip seed.

---

## Considered Options

- **Opsi 1 — Menambahkan `seed-payment.ts` dengan Data Dummy Statis**: Menyisipkan puluhan record `Payment` (`PAID`, `PENDING`, `EXPIRED`) dan `Refund` sintetis ke `larisin_payments`.
- **Opsi 2 — Seeding Payment dengan Memanggil API Midtrans Sandbox Saat `npm run seed`**: Membuat transaksi riil ke Midtrans setiap kali developer menjalankan `npm run seed`.
- **Opsi 3 — Kebijakan *Zero-Pollution Seeding* (Mengecualikan `larisin_payments` dari Master Seed)**: Membiarkan `larisin_payments` bersih pasca-seeding dan memproduksi data pembayaran secara otentik melalui alur checkout + Midtrans Sandbox / simulator webhook.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Kebijakan *Zero-Pollution Seeding***.

Pada `scripts/seed/run-all.ts`, daftar skrip seed hanya memuat 7 modul non-gateway (`seed-user.ts`, `seed-user-regions.ts`, `seed-vendor.ts`, `seed-product.ts`, `seed-order.ts`, `seed-review.ts`, `seed-blog.ts`) dengan pesan penutup eksplisit: `Master Data Baseline is ready for authentic Midtrans Sandbox testing.`

### Positive Consequences

- Seluruh baris pada `larisin_payments` di lingkungan local maupun staging selalu memiliki `snapToken`, `transactionId`, `expiresAt`, dan payload `PaymentLog` yang konsisten dengan Midtrans Sandbox.
- Pengujian fitur kritis — seperti Active Reconciliation (`GET /payments/:orderId/status`), Admin Inquiry (`GET /admin/payments/:orderId/inquire`), Closed-Loop Refund, dan webhook Ngrok — berjalan 100% otentik tanpa gangguan data palsu.
- `npm run seed` tetap cepat, deterministik, dan dapat berjalan *offline* tanpa membutuhkan `MIDTRANS_SERVER_KEY` aktif maupun akses internet.

### Negative Consequences

- Saat membuka halaman admin `/payments` atau `/payments/refunds` tepat setelah `npm run seed` pada instalasi baru, tabel akan tampak kosong (`totalCount: 0`) sampai developer melakukan minimal satu transaksi checkout.
- Pesanan hasil `seed-order.ts` di `larisin_orders` tidak memiliki pasangan baris di `larisin_payments`, sehingga panggilan `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds` untuk pesanan seed lama tidak mengembalikan entri peta (frontend harus menangani `paymentSummary == null` dengan aman).
- **Mitigasi**: Untuk pengujian tampilan tabel admin berisi banyak data, developer cukup melakukan 2–3 checkout di Storefront (menggunakan Midtrans Payment Simulator Sandbox untuk VA/GoPay/QRIS) atau memakai *unit/integration test fixture* terisolasi yang dibersihkan setelah test selesai.

---

## Pros and Cons of the Options

### Opsi 1: Menambahkan `seed-payment.ts` dengan Data Dummy Statis

- **Good**, karena tabel `/payments` dan `/payments/refunds` langsung terlihat penuh sesaat setelah `npm run seed`.
- **Bad**, karena seluruh `transactionId` palsu menyebabkan error 404 pada Midtrans Inquiry/Reconcile/Refund dan mengotori metrik GMV serta `PaymentLog`.

### Opsi 2: Seeding Payment dengan Memanggil API Midtrans Sandbox Saat `npm run seed`

- **Good**, karena menghasilkan `snapToken` asli di Sandbox.
- **Bad**, karena `npm run seed` menjadi lambat, gagal jika *offline* atau kredensial Midtrans belum diisi, rawan *rate limit* Midtrans, dan token Snap hasil seed akan kedaluwarsa setelah 24 jam (`PAYMENT_EXPIRATION_MINUTES=1440`).

### Opsi 3: Kebijakan *Zero-Pollution Seeding*

- **Good**, karena menjaga integritas penuh data finansial, kecepatan `npm run seed`, dan keaslian seluruh skenario uji Midtrans Sandbox.
- **Bad**, karena mengharuskan developer menjalankan alur checkout singkat untuk mengisi data pertama kali di lingkungan lokal.
