---
title: Kontrol Keamanan & Defense-in-Depth Payment Module
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/payment/dto/admin-payment-query.dto.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Kontrol Keamanan & Defense-in-Depth Payment Module

`PaymentModule` menangani arus kas masuk (*Pay-In* via Midtrans Snap/Core API), pengembalian dana (*Closed-Loop Refund*), dan penyaluran dana penjual (*Disbursement* via Midtrans IRIS). Karena satu celah logika di modul ini dapat langsung menyebabkan kerugian finansial (*double spend*, *over-refund*, *fake settlement*, atau *unauthorized payout*), arsitekturnya menerapkan kontrol keamanan berlapis (*Defense-in-Depth*).

Dokumen ini mendokumentasikan seluruh kontrol aktif yang **benar-benar berjalan di kode**, beserta **Security Backlog (P0–P3)** yang mencatat secara jujur seluruh keterbatasan dan celah teknis yang masih perlu ditutup.

## 1. Peta Lapisan Pertahanan (Defense-in-Depth)

```mermaid
flowchart LR
    Client["Client / Midtrans Cloud"] --> L1["Lapisan 1: ApiRateLimitGuard & CORS"]
    L1 --> L2["Lapisan 2: JWT / RBAC / SHA-512 timingSafeEqual"]
    L2 --> L3["Lapisan 3: Authoritative Amount (ORDER_CONTRACT) & Decimal Guard"]
    L3 --> L4["Lapisan 4: FDS Matrix & IRIS Fail-Closed Lock"]
    L4 --> L5["Lapisan 5: Atomic updateMany & PostgreSQL FOR UPDATE"]
    L5 --> DB["PostgreSQL (larisin_payments) + Immutable PaymentLog"]
```

## 2. Verifikasi Kriptografis Webhook (Constant-Time SHA-512)

Kedua endpoint webhook bersifat publik (tanpa JWT) karena dipanggil langsung oleh server Midtrans. Keduanya menerapkan perbandingan konstan (`crypto.timingSafeEqual`) agar kebal terhadap *timing side-channel attack*.

### 2.1 Pay-In Webhook (`POST /api/v1/payments/webhook`)

Diverifikasi di `MidtransService.isValidWebhookSignature()` (L308–L330) dan dipanggil **sebelum** query ke PostgreSQL di `PaymentReconciliationService.handleWebhookCallback()` (L60–L97):

- **Formula**: `SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)` (lowercase hex UTF-8).
- **Fail-Closed**: Jika salah satu dari `orderId`, `statusCode`, `grossAmount`, `signatureKey`, atau `MIDTRANS_SERVER_KEY` kosong, atau panjang buffer tidak sama, fungsi langsung mengembalikan `false` dan melempar `400 Bad Request` (`INVALID_TOKEN`).
- **Synthetic Probe Exception**: Payload uji dari tombol *Test Notification* di Midtrans MAP dengan prefix `order_id.startsWith('payment_notif_test_')` langsung dibalas `200 OK` (`{ acknowledged: true, testNotification: true, signatureVerified, orderId }`) tanpa menyentuh database.

### 2.2 IRIS Disbursement Webhook (`POST /api/v1/payments/webhook/iris`)

Diverifikasi di `PaymentController.handleIrisWebhook()` (L178–L197) dan `MidtransService.verifyIrisWebhookSignature()` (L426–L455):

- **Urutan Resolusi Header**: `iris-signature` → `signature-key` → `x-iris-signature`.
- **Urutan Resolusi Secret**: `MIDTRANS_IRIS_MERCHANT_KEY` → `MIDTRANS_IRIS_WEBHOOK_SECRET` → `MIDTRANS_IRIS_CREATOR_KEY` / `MIDTRANS_IRIS_SERVER_KEY`.
- **Formula (Raw-Body SHA-512, BUKAN HMAC)**: `SHA512(rawBodyString + webhookSecret)`.
  - `src/main.ts` (L23) mengaktifkan `{ rawBody: true }` pada FastifyAdapter sehingga `request.rawBody` berisi *byte* mentah persis seperti yang dikirim Midtrans IRIS (bukan hasil re-serialisasi `JSON.stringify` yang bisa mengubah urutan kunci atau spasi).
  - *Fallback* `JSON.stringify(payload ?? {})` hanya dipakai jika `rawBody` tidak tersedia.
- **Pengecualian**: Lihat item P1 pada Bagian 9 mengenai `process.env.NODE_ENV !== 'test'`.

## 3. Authoritative Order Amount & Decimal Anti-Tampering Guard

### 3.1 Mengabaikan `dto.amount` Saat Checkout

Di `PaymentService.createPayment()` (L93–L132):

- Walaupun `CreatePaymentDto` menerima field opsional `amount`, nilainya **tidak pernah dipakai** untuk menagih pembeli.
- Nominal tagihan selalu diambil langsung dari `ORDER_CONTRACT.getOrderById(dto.orderId)` (`realAmount = orderData.totalAmount`), disertai validasi kepemilikan (`orderData.userId === dto.userId`) serta validasi status pesanan (`status !== 'CANCELLED'` dan `paymentStatus !== 'PAID'`).
- Nominal yang dikirim ke Midtrans Snap adalah `Math.round(realAmount)` untuk memastikan nilai Rupiah bulat.

### 3.2 Verifikasi Nominal Gateway Berbasis `Decimal.js`

Di `isGatewayAmountMatched()` (`midtrans-metadata.util.ts` L81–L106):

- Mengonversi `gatewayGrossAmount` dan `expectedAmount` ke `Decimal` agar bebas galat *floating-point* IEEE 754.
- Menolak nilai `NaN`, `<= 0`, kosong, atau selisih `|gateway - expected| >= 0.01` (`lt(new Decimal('0.01'))`).
- Ditegakkan di **3 titik independen**:
  1. `PaymentReconciliationService.handleWebhookCallback()` (L112–L133): Jika selisih terdeteksi, sistem menulis audit `PaymentLog` dengan status `amount_mismatch_alert` dan menolak webhook (`400 BAD_REQUEST`).
  2. `PaymentReconciliationService.reconcilePaymentStatus()` (L180–L191): Penjaga lapis kedua tepat sebelum mengubah status menjadi `PAID`.
  3. `PaymentAdminService.reconcilePaymentForAdmin()` (L234–L245): Mencegah admin merekonsiliasi pesanan yang nominal bayarnya di Midtrans tidak cocok dengan tagihan internal.

## 4. Fraud Detection System (FDS) Guard Matrix

Ditegakkan terpusat di `resolveMidtransPaymentStatus()` dan `isMidtransSettlementConfirmed()` (`midtrans-metadata.util.ts` L30–L75) untuk Webhook, *Active Reconciliation* (`GET /:orderId/status`), maupun *Admin Manual Reconcile*:

| `transaction_status` Midtrans | `fraud_status` Midtrans | Status Internal `PaymentStatus` | Perilaku Keamanan |
| --- | --- | --- | --- |
| `settlement` | (apa saja) | `PAID` | Dana terkonfirmasi lunas; memancarkan `payment.success` |
| `capture` | `accept` atau kosong | `PAID` | Kartu kredit lolos FDS; memancarkan `payment.success` |
| `capture` | `challenge` | **`PENDING`** | **DITAHAN!** Mencatat log `[FDS Challenge]`. `reconcilePaymentForAdmin()` menolak paksa dengan `400 PAYMENT_FAILED` hingga tim Risk menyetujui di Midtrans MAP |
| `capture` | `deny` | `FAILED` | Ditolak FDS; memancarkan `payment.failed` (`reason: 'Payment DENIED by FDS'`) |
| `deny` atau `cancel` | (apa saja) | `FAILED` | Transaksi gagal / dibatalkan; memancarkan `payment.failed` |
| `expire` | (apa saja) | `EXPIRED` | Tagihan kedaluwarsa; memancarkan `payment.expired` |
| `refund` atau `partial_refund` | (apa saja) | `REFUNDED` | Lihat catatan regresi P1 pada Bagian 9 terkait `notIn: ['PAID', 'REFUNDED']` |
| `pending` / lainnya | (apa saja) | `PENDING` | Menunggu pembayaran |

## 5. Atomic State Transition & Anti-Race Condition

### 5.1 Atomic Conditional `updateMany` pada Rekonsiliasi Pay-In

Di `PaymentReconciliationService.reconcilePaymentStatus()` (L209–L255):

- Transisi status dibungkus dalam `prisma.$transaction` dengan syarat atomik:

```ts
const claim = await tx.payment.updateMany({
  where: {
    id: payment.id,
    status: { notIn: ['PAID', 'REFUNDED', status] },
  },
  data: { status, transactionStatus, transactionId, ... },
});
```

- Jika webhook Midtrans, *Active Reconciliation* pembeli, dan *Manual Reconcile* admin datang bersamaan dalam milidetik yang sama, hanya **1 eksekusi** yang memperoleh `claim.count === 1`. Sisanya mengembalikan `transitioned: false` sehingga `payment.success` dan mutasi escrow di `OrderModule` **tidak pernah terpancar ganda**.
- Event domain (`payment.status_updated`, `payment.success`, `payment.failed`, `payment.expired`, `payment.events`) hanya dipancarkan **setelah transaksi PostgreSQL commit** (*post-commit emission*).

### 5.2 2-Phase `FOR UPDATE` Lock pada Closed-Loop Refund

Di `PaymentRefundService.executeClosedLoopRefund()` (L44–L261):

- **Phase 1 (Short Lock di PostgreSQL)**: Mengeksekusi `SELECT id FROM "Payment" WHERE id = ${input.paymentId} FOR UPDATE` untuk mengantrekan seluruh permintaan refund paralel pada pembayaran yang sama. Di dalam lock ini, sistem mengecek idempotensi (`transactionId === input.idempotencyKey`), menjumlahkan refund aktif (`PENDING`, `APPROVED`, `PROCESSED`) dengan `Decimal.js`, memvalidasi sisa kuota (*anti-over-refund*), lalu menyisipkan record `Refund` berstatus `PENDING` untuk mengunci kuota.
- **Phase 2 (External API di Luar Lock)**: Pemanggilan `midtransService.refundTransaction()` (khusus metode `credit_card`, `gopay`, `qris`, `shopeepay`) dilakukan **di luar transaksi database** agar koneksi `DB_POOL_MAX_PAYMENT=3` tidak habis terblokir oleh latensi HTTP Midtrans.
- **Phase 3 (Finalisasi Atomik)**: Memperbarui `Refund.status = 'PROCESSED'`, mencatat `PaymentLog` imutabel, dan mengubah `Payment.status = 'REFUNDED'` bila total refund sudah mencapai nominal pembayaran.
- **Phase 4 (Post-Commit Event)**: Memancarkan `payment.refund_processed`.

### 5.3 Charge Idempotency (`POST /api/v1/payments/charge`)

Di `PaymentService.createPaymentWithIdempotency()` (L204–L282):

- Lapis 1: `inFlightCharges` `Map` dalam proses menggabungkan klik ganda pada replica yang sama.
- Lapis 2: Redis result cache `idemp:payment:res:{userId}:{orderId}:{key}` (TTL **300 detik**) dan distributed mutex `idemp:payment:lock:{userId}:{orderId}:{key}` (TTL **15 detik**, `SET ... EX 15 NX`).
- Ruang lingkup kunci (*scope*) selalu menyertakan `userId` dan `orderId` agar satu `Idempotency-Key` tidak bisa membocorkan hasil transaksi lintas pengguna.

## 6. Midtrans IRIS Disbursement Safety Locks

Di `MidtransService` (L58–L199, L332–L420) dan `PaymentService.handlePayoutInitiation()` (L449–L528):

1. **Sandbox Key Guard pada Pay-In (`midtrans.service.ts` L62–L63)**:
   `isSnapProduction = snapEnvironment === 'production' && !serverKey.startsWith('SB-')`. Kunci Sandbox `SB-Mid-*` tidak akan pernah diarahkan ke endpoint Midtrans Production.
2. **Production Fail-Closed Lock (`midtrans.service.ts` L159–L171)**:
   - Jika `MIDTRANS_ENV=production` dan `MIDTRANS_IRIS_MODE` dikosongkan, sistem memaksa `mode = 'production'` (tidak pernah jatuh ke `simulation`).
   - Jika `MIDTRANS_ENV=production` dan `MIDTRANS_IRIS_MODE=simulation`, `misconfigurationReason` diisi sehingga seluruh inisiasi payout diblokir (*fail-closed*) dan memancarkan `payout.failed` agar saldo penjual di `VendorModule` otomatis dikembalikan (*auto-refund wallet*).
3. **Strict Credential Isolation (`looksLikeSnapKey`, L136–L187)**:
   Regex `/^(SB-)?Mid-(server|client)-/i` menolak pemasangan kunci Snap/Core API ke `MIDTRANS_IRIS_CREATOR_KEY` atau `MIDTRANS_IRIS_APPROVER_KEY`, karena IRIS mewajibkan kredensial khusus (`IRIS-merchant-*`).
4. **Anti-Over-Disbursement Guard (`midtrans.service.ts` L343–L356)**:
   Memastikan `roundedAmount` bernilai bulat positif dan tidak pernah melebihi `grossAmount` (`roundedAmount > roundedGross` → melempar error sebelum memanggil API IRIS).
5. **Dual-Control Maker-Checker (`MIDTRANS_IRIS_AUTO_APPROVE`)**:
   Default `false`. Di Production, payout berhenti di status `queued` sampai tim Finance menyetujuinya secara manual dengan OTP di Portal Midtrans IRIS.
6. **Sanitasi Notes & Rekening (`midtrans.service.ts` L358–L366)**:
   Menghapus spasi pada nomor rekening, memotong nama penerima maksimal 70 karakter, dan menyaring karakter non-alfanumerik (seperti `#`) dari `notes` sesuai aturan API Midtrans IRIS.

## 7. Rate Limiting (`ApiRateLimitGuard`)

Di `src/core/security/api-rate-limit.guard.ts`:

- **Tier `transactional_write` (default `30 req / 60 detik` per IP/User)**: Otomatis berlaku untuk seluruh metode tulis (`POST`, `PUT`, `PATCH`, `DELETE`) yang mengandung `/payments` (`POST /payments`, `POST /payments/charge`, `DELETE /payments/:orderId`, `POST /payments/refunds`, `POST /admin/payments/refunds`, `POST /admin/payments/:orderId/reconcile`).
- **Tier `public_read` (default `240 req / 60 detik`)**: Berlaku untuk seluruh endpoint `GET` pembayaran & admin.
- **Pengecualian Webhook (`@SkipRateLimit()`)**: Dipasang eksplisit pada ke-4 endpoint webhook (`GET|POST /api/v1/payments/webhook` dan `GET|POST /api/v1/payments/webhook/iris`) agar lonjakan *callback* Midtrans saat *flash sale* tidak pernah ditolak dengan `429 Too Many Requests`.
- **Fail-Safe Fallback**: Menggunakan Redis `INCR`/`EXPIRE` lintas replica, dan jatuh ke *bounded in-memory FIFO map* (maks. 20.000 key, tidak pernah `.clear()`) jika Redis terputus.

## 8. Zero-Trust Admin Manual Reconciliation

Endpoint `POST /api/v1/admin/payments/:orderId/reconcile` (`PaymentAdminService` L186–L265) tidak mengizinkan admin menandai pesanan sebagai `PAID` secara sepihak:

1. Wajib memanggil `midtransService.getTransactionStatus()` secara *live* ke server Midtrans.
2. Menolak jika status di Midtrans bukan `settlement` atau `capture` + `accept` (termasuk menolak `capture` + `challenge`).
3. Menolak jika `gross_amount` di Midtrans tidak cocok dengan `payment.amount` (`isGatewayAmountMatched`).
4. Mewajibkan catatan audit minimal 5 karakter (`ReconcilePaymentDto.notes`) yang disimpan imutabel di `PaymentLog` (`status: 'reconciled_by_admin'`).

## 9. Security Backlog & Implementation Notes (P0–P3)

Tabel berikut mencatat seluruh celah keamanan, risiko integritas data, dan utang teknis yang **ditemukan langsung dari audit kode sumber `src/modules/payment/`** agar menjadi prioritas pengerjaan sprint berikutnya.

| Prioritas | Komponen / Lokasi Kode | Risiko / Temuan Aktual di Kode | Dampak Bisnis / Keamanan | Rekomendasi Perbaikan |
| --- | --- | --- | --- | --- |
| **P0** | `PaymentRefundService.executeClosedLoopRefund()` (L197–L247) | Jika `midtransService.refundTransaction()` melempar error, error hanya di-log `warn`, lalu Phase 3 tetap menandai `Refund.status = 'PROCESSED'` dan `Payment.status = 'REFUNDED'`. Kegagalan hanya terekam di `PaymentLog.rawData.directRefundSucceeded: false` | Pembeli & admin mengira uang sudah kembali via Midtrans padahal pemanggilan API gagal; berpotensi memicu kehilangan rekonsiliasi dana | Jika direct refund gagal, tandai `Refund.status = 'FAILED'` (atau `PENDING_MANUAL_TRANSFER`), jangan ubah `Payment.status` ke `REFUNDED`, dan picu alert operasional |
| **P0** | Tidak ada tabel Buyer Refund Wallet di seluruh schema Prisma | `resolveRefundDestinationMeta()` (L197) menampilkan label `"Saldo Akun Larisin"` untuk refund metode Virtual Account/Bank Transfer, tetapi tidak ada tabel dompet pembeli (`BuyerWallet`) maupun kredit saldo yang dibuat saat refund VA | Refund untuk pembayaran VA hanya tercatat sebagai baris `Refund` berstatus `PROCESSED` tanpa mekanisme pengembalian uang nyata ke rekening pembeli | Bangun `BuyerWallet` ledger atau integrasikan *disbursement* refund pembeli (via IRIS/manual payout queue) sebelum mengklaim refund VA selesai |
| **P1** | `PaymentController.handleIrisWebhook()` (L193) | Verifikasi signature IRIS memiliki pengecualian `if (!isValid && process.env.NODE_ENV !== 'test')` | Risiko *signature bypass* fatal jika lingkungan deployment salah mengatur `NODE_ENV=test` | Hapus bypass `NODE_ENV !== 'test'` dari kode produksi; gunakan helper penandatangan SHA-512 valid di suite test |
| **P1** | `PaymentGateway` (`@WebSocketGateway`, L22) & `SocketIoAdapter` (L94, L105) | `PaymentGateway` mendeklarasikan `cors: { origin: true, credentials: true }` pada path bersama `/socket.io/`. Di `SocketIoAdapter`, opsi `origin: true` menimpa *allowlist* CORS di produksi | Situs web pihak ketiga mana pun dapat membuka koneksi WebSocket dengan cookie kredensial (*Cross-Site WebSocket Hijacking* jika SameSite longgar) | Hapus `cors: { origin: true }` dari `@WebSocketGateway` agar `SocketIoAdapter` memakai *strict allowlist* `CORS_ORIGINS` |
| **P1** | `PaymentReconciliationService.reconcilePaymentStatus()` (L173–L174, L213) | Kondisi guard `payment.status === 'PAID'` dan `status: { notIn: ['PAID', 'REFUNDED', status] }` memblokir transisi `PAID` → `REFUNDED` | Webhook `refund` atau `partial_refund` yang dikirim Midtrans dari dashboard MAP selalu diabaikan diam-diam | Izinkan transisi `PAID` → `REFUNDED` secara eksplisit saat `status === 'REFUNDED'`, tetap blokir *downgrade* `PAID` → `PENDING`/`FAILED`/`EXPIRED` |
| **P1** | `PaymentRefundService` (L250–L258) vs `NotificationListener` (L184–L198) | Payload event `payment.refund_processed` tidak menyertakan `userId` maupun `customerEmail`, padahal `NotificationListener.handlePaymentRefundProcessed()` membacanya untuk mengirim email & notifikasi *in-app* | Notifikasi email & in-app refund ke pembeli gagal terkirim atau kehilangan target penerima | Tambahkan `userId: payment.userId` (dan `customerEmail` bila tersedia dari `OrderContract`/User) ke payload `payment.refund_processed` |
| **P1** | `PaymentGateway` (L163, L236, L267) | Otorisasi WS admin hanya mengecek `isPlatformAdminOrStaff(principal.role)` tanpa memverifikasi `payment:read` | Staf platform non-keuangan (misal Content Editor) bisa mengintip event pembayaran real-time pesanan siapa saja | Sertakan klaim `global_permissions` pada `SocketPrincipal` dan cek `isSuperAdminRole \|\| perms.includes('payment:read')` |
| **P2** | `src/prisma/payment/schema.prisma` (L20, L86, L89) | `Payment.amount` dan `Refund.amount` bertipe `Float` (double precision) alih-alih `Decimal(15, 2)`, serta `Refund.paymentId` tidak memiliki relasi Foreign Key (`@relation`) ke `Payment` | Risiko *rounding drift* pada agregasi SQL (`_sum.amount`) dan risiko baris *orphan* `Refund` tanpa `Payment` | Migrasi kolom `amount` ke `@db.Decimal(15, 2)` dan tambahkan relasi FK `Refund.payment` → `Payment(id)` |
| **P2** | `PaymentService.cancelPayment()` (L421–L443) | Terdapat celah *TOCTOU race condition* (baca status → panggil Midtrans → `prisma.payment.update` tanpa syarat `status: { notIn: ['PAID', 'REFUNDED'] }`), tidak menulis `PaymentLog`, dan tidak memancarkan event `payment.failed` | Jika webhook `settlement` tiba di sela panggilan `cancelTransaction`, `cancelPayment` dapat menimpa status `PAID` kembali menjadi `FAILED` | Gunakan `updateMany` atomik `where: { id, status: { notIn: ['PAID', 'REFUNDED'] } }`, catat `PaymentLog`, dan emit event pembatalan |
| **P2** | `PaymentService.createPaymentWithIdempotency()` (L248–L255) | Ketika Redis lock gagal diakuisisi (`!acquiredLock`), kode tidur 350ms lalu jika cache masih kosong tetap melanjutkan ke `createPayment(dto)` | Pada latensi Midtrans > 350ms lintas 2 replica, dua request paralel dengan kunci idempotensi sama dapat memanggil Midtrans Snap dua kali | Lakukan polling singkat hingga lock lepas atau lempar `409 Conflict` (`IDEMPOTENCY_IN_PROGRESS`) ketika lock masih dipegang instance lain |
| **P2** | `AdminPaymentQueryDto` (L53–L55), `AdminRefundQueryDto` (L113–L115), `PaymentController.getUserPayments` (L147–L155) | `status` tidak diberi dekorator `@IsIn(...)` sehingga nilai invalid memicu error Prisma mentah; `GET /payments` menerima `page`/`limit` string mentah tanpa DTO (`Number('abc')` → `NaN`) | Error `500 Internal Server Error` yang tidak rapi saat input query invalid | Tambahkan `@IsIn(ADMIN_PAYMENT_STATUSES)` / `@IsIn(ADMIN_REFUND_STATUSES)` serta DTO paginasi untuk `GET /payments` |
| **P3** | `PaymentGateway` (L53–L107), `MidtransService` (L261–L291), `PaymentController` (L41–L69), `PaymentAdminService` (L89–L98, L306–L314), `PaymentReconciliationService` (L302), `PaymentModule` | (a) `payment.status_updated` + `payment.success` memicu *double WS broadcast* saat `PAID`; (b) Error mentah `midtrans-client` tidak dipetakan ke `AppException`; (c) `GET /methods` hardcode 7 metode vs 13 enum & `dto.paymentMethod` tidak diteruskan ke `enabled_payments` Snap; (d) `summary` admin menghitung total global tanpa mengikuti filter `where`; (e) Event `payment.events` tidak punya listener & `PAYMENT_CONTRACT.createPayment` belum dipanggil modul lain; (f) `0` file `*.spec.ts` | UX WS menerima duplikasi event, pesan error gateway kurang ramah, ketidaksesuaian kartu ringkasan admin saat difilter, dan tidak ada jaring pengaman regresi otomatis | Dedup emit WS untuk `PAID`, bungkus error Midtrans dalam `AppException`, selaraskan `enabled_payments`, gunakan `where` pada summary atau beri label eksplisit `globalSummary`, dan tambahkan unit test (lihat [Panduan Testing](../50-guides/testing.md)) |

## 10. Referensi Terkait

- [Katalog Permission & RBAC Payment](./permission-catalog.md)
- [Privasi Data (UU PDP), Observabilitas & Runbook Operasional](./data-privacy-and-operations.md)
- [Kesalahan Umum (Common Pitfalls) Payment Module](../50-guides/common-pitfalls.md)
