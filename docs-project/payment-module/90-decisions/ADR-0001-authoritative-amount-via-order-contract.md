---
title: "ADR-0001: Resolusi Nominal Tagihan Otoritatif & Kepemilikan Pesanan via ORDER_CONTRACT"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/dto/payment.dto.ts
  - src/modules/payment/payment.module.ts
  - src/modules/order/contract/order.contract.ts
---

# ADR-0001: Resolusi Nominal Tagihan Otoritatif & Kepemilikan Pesanan via `ORDER_CONTRACT`

## Context and Problem Statement

Pada fase awal migrasi `payment-service` dari arsitektur microservice ke `larisin-monolith`, endpoint inisiasi pembayaran (`POST /api/v1/payments` dan `POST /api/v1/payments/charge`) masih mewajibkan klien mengirimkan field `amount` di `CreatePaymentDto` dan meneruskan `Math.round(dto.amount)` secara langsung ke `MidtransService.createTransaction`.

Audit keamanan internal menemukan bahwa pola tersebut membuka celah **Price / Amount Tampering Kritis**: pembeli nakal dapat mencegat request HTTP di browser dan mengganti `amount` pesanan senilai Rp 20.000.000 menjadi `1000` (Rp 1.000). Selain itu, tanpa verifikasi ke `OrderModule`, penyerang dapat memicu pembayaran atas `orderId` milik pengguna lain (*cross-user IDOR*) atau membayar pesanan yang sudah berstatus `CANCELLED` maupun `PAID`.

Diperlukan mekanisme lintas modul yang ketat namun tetap menjaga batas isolasi basis data (*database-per-module*: `larisin_payments` tidak boleh meng-query `larisin_orders` secara langsung).

---

## Decision Drivers

- **Keamanan Zero-Trust (Anti-Tampering & Anti-IDOR)**: Nominal tagihan dan hak kepemilikan pesanan wajib bersumber 100% dari server otoritatif (`OrderModule`).
- **Isolasi Modular Monolith**: `PaymentModule` tidak boleh mengimpor `OrderPrismaService` secara langsung agar batas modul tetap bersih dan siap diekstrak bila diperlukan.
- **Backward Compatibility Frontend**: Frontend B2C yang sudah terlanjur mengirim field `amount` pada body JSON tidak boleh langsung patah saat pembaruan backend digulirkan.
- **State Guard Finansial**: Mencegah pembuatan sesi Midtrans Snap untuk pesanan `CANCELLED` atau sudah `PAID`.

---

## Considered Options

- **Opsi 1 — Mempercayai `dto.amount` dengan HMAC Payload Signing di Frontend**: Klien mengirim `amount` beserta tanda tangan yang dibuat saat pembuatan order.
- **Opsi 2 — Query Langsung ke Tabel `ParentOrder` via `OrderPrismaService`**: Menyuntikkan repository database order langsung ke `PaymentService`.
- **Opsi 3 — Resolusi Otoritatif via Kontrak Internal `ORDER_CONTRACT.getOrderById`**: Menyuntikkan `IOrderContract` (`forwardRef(() => OrderModule)`), mengabaikan `dto.amount`, memvalidasi kepemilikan `orderData.userId === dto.userId` serta status `CANCELLED`/`PAID`, dan memakai `orderData.totalAmount` sebagai sumber tunggal kebenaran.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Resolusi Otoritatif via Kontrak Internal `ORDER_CONTRACT.getOrderById`**.

Pada `PaymentService.createPayment` (`src/modules/payment/service/payment.service.ts`), setiap request pembayaran wajib memanggil `this.orderContract.getOrderById(dto.orderId)` yang mengembalikan `OrderPaymentSnapshot` (`{ totalAmount, userId, status, paymentStatus }`):

1. Jika pesanan tidak ditemukan → lempar `NotFoundAppException` (`404`).
2. Jika `orderData.userId !== dto.userId` → lempar `ForbiddenAppException` (`403`, mencegah *cross-user IDOR*).
3. Jika `status === 'CANCELLED'` atau `paymentStatus === 'PAID'` → lempar `ConflictAppException` (`409`).
4. `dto.amount` tetap ditandai `@IsOptional()` di `CreatePaymentDto` demi kompatibilitas mundur, tetapi nilainya **diabaikan total**; `realAmount = orderData.totalAmount` digunakan untuk `gross_amount: Math.round(realAmount)` ke Midtrans Snap dan disimpan ke kolom `Payment.amount`.

### Positive Consequences

- Menutup celah manipulasi nominal checkout dan *cross-user IDOR* secara permanen di lapisan domain backend.
- Menjaga batas *database-per-module* karena `PaymentModule` hanya bergantung pada antarmuka `IOrderContract`, bukan pada Prisma client milik `OrderModule`.
- Kompatibel dengan klien lama tanpa *breaking change* pada skema JSON request checkout.
- Menjadi fondasi bagi lapisan verifikasi sekunder di `PaymentReconciliationService` (`isGatewayAmountMatched(grossAmount, payment.amount)`).

### Negative Consequences

- Memerlukan `forwardRef(() => OrderModule)` pada `PaymentModule` karena terdapat ketergantungan siklik antar-kontrak (`OrderModule` juga mengonsumsi `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds`).
- Menambahkan satu pemanggilan internal (`getOrderById` ke `larisin_orders`) pada setiap inisiasi pembayaran baru sebelum memanggil Midtrans Snap.
- **Implementation Note**: `PAYMENT_CONTRACT.createPayment(orderId, amount, userId)` pada `src/modules/payment/contract/payment-contract.impl.ts` masih memiliki parameter `amount` pada tanda tangan metodenya (yang diteruskan lalu diabaikan oleh `PaymentService.createPayment`) dan saat ini belum dipanggil oleh modul mana pun; pembersihan kontrak yang tidak terpakai perlu ditinjau pada siklus *refactoring* kontrak lintas modul.

---

## Pros and Cons of the Options

### Opsi 1: Mempercayai `dto.amount` dengan HMAC Payload Signing di Frontend

- **Good**, karena tidak menambah panggilan ke `OrderModule` saat `POST /payments/charge`.
- **Bad**, karena tidak mendeteksi perubahan status pesanan secara *real-time* (misalnya order dibatalkan sesaat setelah tanda tangan dibuat) dan menambah kompleksitas pengelolaan kunci rotasi token harga.

### Opsi 2: Query Langsung ke Tabel `ParentOrder` via `OrderPrismaService`

- **Good**, karena tidak membutuhkan *interface* kontrak tambahan dan menghindari `forwardRef`.
- **Bad**, karena melanggar prinsip *Clean Architecture* dan *database-per-module*; perubahan skema `larisin_orders` akan langsung mematahkan kode internal `PaymentModule`.

### Opsi 3: Resolusi Otoritatif via Kontrak Internal `ORDER_CONTRACT.getOrderById`

- **Good**, karena menjamin data `totalAmount`, `userId`, `status`, dan `paymentStatus` selalu segar langsung dari pemilik domain (`OrderModule`) sambil mempertahankan pemisahan lapisan persistence.
- **Bad**, karena membutuhkan `forwardRef` di NestJS module wiring dan sedikit latensi query tambahan (~2–5 ms lokal) pada pembuatan pembayaran baru.
