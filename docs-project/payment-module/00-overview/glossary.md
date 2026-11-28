---
title: Glosarium Payment Module, Midtrans Snap & IRIS
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/prisma/payment/schema.prisma
---

# Glosarium Payment Module, Midtrans Snap & IRIS

Kamus ini menjelaskan **25 istilah kunci** yang sering muncul pada kode, dokumen arsitektur, dan operasional harian `payment-module` dengan bahasa sederhana agar *junior developer* dapat memahami konteks finansial dan keamanan secara cepat.

---

## 1. Istilah Gateway & Pembayaran Masuk (*Pay-In*)

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Midtrans Snap** | Halaman/popup pembayaran siap pakai (*In-Page Drop-in*) dari Midtrans yang menampilkan berbagai kanal pembayaran (VA, QRIS, e-Wallet, kartu kredit) menggunakan `snapToken` atau `redirectUrl`. | `src/modules/payment/service/midtrans.service.ts` (`createTransaction`) |
| **Midtrans Core API** | API server-to-server Midtrans tanpa UI, digunakan di Larisin untuk mengecek status transaksi (`checkTransactionStatus`) dan melakukan pengembalian dana langsung (*Direct Refund*). | `src/modules/payment/service/midtrans.service.ts` (`checkTransactionStatus`, `refundTransaction`) |
| **Authoritative Order Amount** | Prinsip keamanan di mana nominal tagihan **wajib diambil dari `OrderModule`** melalui `ORDER_CONTRACT.getOrderById(orderId)` dan **tidak pernah** mempercayai field `dto.amount` yang dikirim oleh browser. | `src/modules/payment/service/payment.service.ts` (`createPayment`) |
| **Charge Idempotency** | Mekanisme mencegah pembuatan transaksi Midtrans ganda akibat pembeli mengklik tombol "Bayar" berkali-kali, memakai kombinasi `Idempotency-Key` pada Redis (`idemp:payment:res:*` 300 detik, `idemp:payment:lock:*` 15 detik) dan `inFlightCharges` Map in-process. | `src/modules/payment/service/payment.service.ts` (`createPaymentWithIdempotency`) |
| **In-Flight Request Coalescing** | Teknik menggabungkan beberapa permintaan identik yang tiba bersamaan dalam satu proses Node.js agar berbagi satu `Promise` yang sama di memori (`inFlightCharges`) sehingga hanya satu panggilan API ke Midtrans yang terjadi. | `src/modules/payment/service/payment.service.ts` (`inFlightCharges`) |
| **Synthetic Webhook Probe** | Webhook uji coba otomatis dari Midtrans Dashboard dengan awalan `order_id` berupa `payment_notif_test_*` yang langsung dibalas `200 OK` oleh sistem tanpa menyentuh tabel `Payment`. | `src/modules/payment/service/payment-reconciliation.service.ts` (`handleWebhook`) |

---

## 2. Istilah Keamanan Webhook & Rekonsiliasi

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **SHA-512 Constant-Time Signature** | Verifikasi tanda tangan kriptografi menggunakan `crypto.timingSafeEqual()` agar penyerang tidak dapat menebak karakter hash berdasarkan perbedaan waktu komputasi (*timing attack*). | `src/modules/payment/service/midtrans.service.ts` (`verifySignatureKey`, `verifyIrisSignature`) |
| **Gross Amount Decimal Guard** | Pemeriksaan integritas nominal antara `gross_amount` pada payload webhook Midtrans terhadap `Payment.amount` di database memakai `Decimal.js` dengan toleransi selisih mutlak `< 0.01`. Jika selisih melebihi batas, sistem mencatat `amount_mismatch_alert`. | `src/modules/payment/utils/midtrans-metadata.util.ts` (`isGatewayAmountMatched`), `payment-reconciliation.service.ts` |
| **FDS (*Fraud Detection System*)** | Mesin deteksi penipuan kartu kredit dari Midtrans yang mengembalikan `fraud_status`: `accept` (lulus → `PAID`), `challenge` (ditahan → tetap `PENDING` menunggu tinjauan manual), atau `deny` (ditolak → `FAILED`). | `src/modules/payment/utils/midtrans-metadata.util.ts` (`resolveMidtransPaymentStatus`, `isMidtransSettlementConfirmed`) |
| **Atomic Conditional Reconciliation** | Pembaruan status pembayaran menggunakan `prisma.payment.updateMany({ where: { id, status: { notIn: ['PAID', 'REFUNDED'] } } })` agar dua webhook paralel tidak pernah mengeksekusi pelunasan ganda (*double settlement*). | `src/modules/payment/service/payment-reconciliation.service.ts` (`applyReconciledStatus`) |
| **Active Gateway Reconciliation** | Mekanisme tarik aktif (*pull*) saat pembeli atau frontend memanggil `GET /api/v1/payments/:orderId/status`; jika status lokal belum final, backend langsung bertanya ke Midtrans Core API dan menyinkronkan status terbaru. | `src/modules/payment/service/payment-reconciliation.service.ts` (`checkPaymentStatus`) |
| **Live Gateway Inquiry** | Fitur admin (`GET /api/v1/admin/payments/:orderId/inquire`) yang membandingkan data lokal vs respon langsung Midtrans tanpa mengubah database, lalu menghasilkan `matchStatus` dan `recommendedAction`. | `src/modules/payment/service/payment-admin.service.ts` (`inquirePaymentFromGateway`) |
| **Zero-Trust Manual Reconcile** | Rekonsiliasi manual oleh admin (`POST /api/v1/admin/payments/:orderId/reconcile`) yang **tetap** memverifikasi ulang status asli dan nominal langsung ke Midtrans (tidak sekadar percaya input admin), serta mewajibkan catatan audit (`notes`). | `src/modules/payment/service/payment-reconciliation.service.ts` (`manualReconcilePayment`) |
| **PaymentLog Lossless Audit** | Pencatatan seluruh peristiwa siklus hidup pembayaran, payload mentah webhook (`rawData`), respons direct refund, dan catatan override admin ke tabel `PaymentLog` sebagai jejak audit finansial. | `src/prisma/payment/schema.prisma` (`model PaymentLog`) |
| **`@SkipRateLimit()`** | Dekorator kustom yang mengecualikan 4 rute webhook publik (`GET/POST /payments/webhook` dan `/payments/webhook/iris`) dari pembatasan laju `ApiRateLimitGuard` agar callback Midtrans tidak pernah diblokir HTTP `429`. | `src/modules/payment/controller/payment.controller.ts` |

---

## 3. Istilah Pengembalian Dana (*Refund*) & Pencairan (*IRIS Payout*)

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Closed-Loop Refund** | Kebijakan anti-pencucian uang di mana dana refund hanya boleh kembali ke instrumen asal pembayaran (kartu/e-Wallet asal atau mekanisme pengembalian internal untuk VA/transfer bank) dan **dilarang** menerima input nomor rekening bebas dari admin maupun pembeli. **Catatan aktual**: belum ada tabel *Buyer Refund Wallet* di schema Prisma; refund VA/bank transfer hanya mencatat `Refund.status = 'PROCESSED'` + label UI `"Saldo Akun Larisin"`. | `src/modules/payment/service/payment-refund.service.ts`, `utils/midtrans-metadata.util.ts` |
| **2-Phase `FOR UPDATE` Refund Lock** | Pola penguncian transaksi refund dalam 2 fase: (1) mengunci baris `Payment` di PostgreSQL (`SELECT ... FOR UPDATE`) untuk memvalidasi plafon refund dan menyimpan baris `Refund` berstatus `PENDING` (mengurangi risiko *double refund*), (2) melepaskan kunci DB sebelum memanggil HTTP Midtrans Direct Refund, lalu (3) memperbarui status menjadi `PROCESSED`. **Catatan aktual**: meskipun Midtrans Direct Refund di Fase 2 gagal/melempar error, Fase 3 **tetap** menandai `Refund.status = 'PROCESSED'` dengan `directRefundSucceeded: false` di `PaymentLog.rawData` dan **tidak ada retry cron** (`0 @Cron`). | `src/modules/payment/service/payment-refund.service.ts` (`executeClosedLoopRefund`) |
| **Direct Reversal vs Ledger Fallback** | Kanal instan (`credit_card`, `gopay`, `qris`, `shopeepay`) dipanggil ke Midtrans Direct Refund API (*Direct Reversal*), sedangkan transfer bank / Virtual Account menggunakan pencatatan ledger fallback (`PROCESSED` + label `"Saldo Akun Larisin"`). **Catatan aktual**: Direct Refund yang gagal di Fase 2 juga diam-diam jatuh ke status `PROCESSED` dengan `directRefundSucceeded: false` di `PaymentLog.rawData`, dan hingga saat ini belum ada tabel *Buyer Refund Wallet* di Prisma. | `src/modules/payment/service/payment-refund.service.ts`, `utils/midtrans-metadata.util.ts` |
| **Midtrans IRIS Disbursement** | Layanan transfer dana keluar (*payout*) dari akun escrow Larisin ke rekening bank penjual yang dipicu asinkron melalui event `payout.initiate` dari `VendorModule`. | `src/modules/payment/service/midtrans.service.ts` (`createPayout`), `payment.service.ts` (`handlePayoutInitiate`) |
| **`MIDTRANS_IRIS_MODE` Fail-Closed** | Mekanisme pengaman 3 mode (`simulation`, `sandbox`, `production`) yang **otomatis gagal aman (*fail-closed*)** dengan melempar error jika mode `simulation` terdeteksi pada `NODE_ENV=production`. | `src/modules/payment/service/midtrans.service.ts` (`resolveIrisConfig`) |
| **Isolated IRIS Credentials Guard** | Validasi startup/runtime yang menolak kunci IRIS jika terdeteksi memakai prefix kunci Midtrans Snap (`SB-Mid-*` atau `Mid-server-*`) agar developer tidak salah menempelkan Server Key Snap ke IRIS. | `src/modules/payment/service/midtrans.service.ts` (`looksLikeSnapKey`) |
| **Dual-Control / Maker-Checker (IRIS)** | Kontrol operasional pencairan dana di mana Creator (sistem/staf) membuat permintaan payout (`MIDTRANS_IRIS_AUTO_APPROVE=false`) dan Approver terpisah menyetujuinya di Midtrans IRIS Portal sebelum uang berpindah; status tertunda disinkronkan via event `payout.queued`. | `src/modules/payment/service/midtrans.service.ts`, `payment.service.ts` |

---

## 4. Istilah WebSocket, Database & Operasional

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Socket.IO Shared Namespace Guard** | Baris pengaman `if (!socket.handshake.query?.orderId) return;` di `PaymentGateway.handleConnection` agar koneksi WebSocket milik `ChatGateway` yang sama-sama menumpang namespace default `/` pada `/socket.io/` tidak ikut diputus. | `src/modules/payment/controller/payment.gateway.ts` (`handleConnection`) |
| **`WsAck` Envelope** | Standar balasan terstruktur (`wsOk` / `wsFail`) yang dikembalikan oleh handler WebSocket (`subscribeToOrder`, `join_order_room`, `subscribeToUser`) kepada klien frontend agar status langganan room dapat diverifikasi secara deterministik. | `src/modules/payment/controller/payment.gateway.ts`, `src/core/ws/ws-ack.ts` |
| **Zero-Pollution Seeding** | Kebijakan disiplin basis data di mana tidak ada script seeding yang menyisipkan data pembayaran atau refund fiktif ke `larisin_payments`, menjaga integritas laporan keuangan dan rekonsiliasi sejak hari pertama. | `scripts/seed/` (lihat [ADR-0007](../90-decisions/ADR-0007-zero-pollution-seeding-for-payments.md)) |
