---
title: Kesalahan Umum (Common Pitfalls) Payment & Fintech Module
module: payment-module
doc_type: guide
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/notification/service/notification.listener.ts
  - src/prisma/payment/schema.prisma
---

# Kesalahan Umum (Common Pitfalls) Payment & Fintech Module

Halaman ini merangkum **11 jebakan nyata (*anti-patterns*)** di domain pembayaran dan fintech Larisin — baik yang sudah dicegah di kode produksi maupun *gotcha* integrasi yang sering menjebak developer baru. Setiap poin menyajikan perbandingan **SALAH (Bad)** vs **BENAR (Good)** berbasis kode aktual di `src/modules/payment/`.

---

## Pitfall 1: Memercayai `dto.amount` dari Request Client Alih-Alih `ORDER_CONTRACT`

Meskipun `CreatePaymentDto` memiliki field opsional `amount`, klien (browser/cURL/Postman) bisa memodifikasinya menjadi `Rp 1.000` untuk barang bernilai `Rp 15.000.000`.

### SALAH (Bad)

```ts
// JANGAN PERNAH menagih menggunakan nominal dari body HTTP klien!
const transaction = await this.midtransService.createTransaction({
  transaction_details: {
    order_id: dto.orderId,
    gross_amount: Math.round(dto.amount!),
  },
});
```

### BENAR (Good)

```ts
// Selalu ambil nominal & kepemilikan otoritatif dari OrderModule via ORDER_CONTRACT
const orderData = await this.orderContract.getOrderById(dto.orderId);
if (!orderData) throw new NotFoundAppException('Order tidak ditemukan');
if (orderData.userId && orderData.userId !== dto.userId) {
  throw new ForbiddenAppException('Anda tidak memiliki akses untuk membayar pesanan ini');
}

const realAmount = orderData.totalAmount;
const transaction = await this.midtransService.createTransaction({
  transaction_details: {
    order_id: dto.orderId,
    gross_amount: Math.round(realAmount),
  },
});
```

---

## Pitfall 2: Membandingkan Signature SHA-512 dengan Operator `===`

Operator `===` berhenti pada karakter pertama yang tidak cocok (*short-circuit*), sehingga membuka peluang *timing side-channel attack* untuk menebak hash secara bertahap.

### SALAH (Bad)

```ts
const expected = crypto
  .createHash('sha512')
  .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
  .digest('hex');

// Rentan timing attack & case-sensitivity mismatch
return expected === signatureKey;
```

### BENAR (Good)

```ts
const expectedBuf = Buffer.from(expected, 'utf8');
const actualBuf = Buffer.from(String(signatureKey).trim().toLowerCase(), 'utf8');

if (expectedBuf.length !== actualBuf.length) {
  return false;
}
return crypto.timingSafeEqual(expectedBuf, actualBuf);
```

---

## Pitfall 3: Lupa Memasang `@SkipRateLimit()` pada Endpoint Webhook

`ApiRateLimitGuard` secara global memasukkan setiap `POST` yang mengandung `/payments` ke tier `transactional_write` (**30 req/menit per IP**). Karena semua callback Midtrans berasal dari blok IP yang sama, melupakan `@SkipRateLimit()` akan menyebabkan webhook pembayaran pembeli ditolak dengan `429 Too Many Requests` saat promo atau *flash sale*.

### SALAH (Bad)

```ts
@Post('webhook/new-provider')
@HttpCode(HttpStatus.OK)
handleNewProviderWebhook(@Body() payload: Record<string, any>) {
  // Akan terkena 429 setelah 30 transaksi/menit!
  return this.paymentService.handleWebhookCallback(payload);
}
```

### BENAR (Good)

```ts
@SkipRateLimit()
@Post('webhook/new-provider')
@HttpCode(HttpStatus.OK)
handleNewProviderWebhook(@Body() payload: Record<string, any>) {
  // Tetap dilindungi verifikasi kriptografis SHA-512 timingSafeEqual
  return this.paymentService.handleWebhookCallback(payload);
}
```

---

## Pitfall 4: Memakai `JSON.stringify(payload)` Alih-Alih Fastify `request.rawBody` untuk IRIS Signature

Midtrans IRIS menghitung `iris-signature` dari **raw HTTP body bytes** + `merchantKey`. Jika Anda mem-parse JSON lalu memanggil `JSON.stringify(payload)`, perbedaan spasi, escape Unicode, atau urutan kunci dapat membuat tanda tangan asli dari Midtrans IRIS gagal diverifikasi (`401 Invalid Iris Signature`).

### SALAH (Bad)

```ts
// Men-serialize ulang objek hasil parsing Fastify → rawan gagal di produksi!
const expected = crypto
  .createHash('sha512')
  .update(`${JSON.stringify(payload)}${webhookSecret}`)
  .digest('hex');
```

### BENAR (Good)

```ts
// Pastikan NestFactory.create(..., { rawBody: true }) aktif di src/main.ts
const bodyString =
  typeof rawBody === 'string'
    ? rawBody
    : Buffer.isBuffer(rawBody)
      ? rawBody.toString('utf8')
      : JSON.stringify(payload ?? {});

const expected = crypto
  .createHash('sha512')
  .update(`${bodyString}${webhookSecret}`)
  .digest('hex');
```

---

## Pitfall 5: Memasang Kunci Midtrans Snap (`SB-Mid-*` / `Mid-server-*`) ke `MIDTRANS_IRIS_CREATOR_KEY`

Midtrans **Snap/Core API (Pay-In)** dan **Midtrans IRIS (Disbursement)** adalah dua sistem terpisah dengan kredensial berbeda. `MidtransService.looksLikeSnapKey()` secara sengaja memblokir kunci Snap pada IRIS (*fail-closed*).

### SALAH (Bad)

```env
MIDTRANS_IRIS_MODE=sandbox
# Ditolak oleh looksLikeSnapKey(): ini kunci Snap, bukan IRIS!
MIDTRANS_IRIS_CREATOR_KEY="SB-Mid-server-xxxxxxxxxxxx"
```

### BENAR (Good)

```env
MIDTRANS_IRIS_MODE=sandbox
# Gunakan kredensial khusus Creator dari Dashboard Midtrans IRIS
MIDTRANS_IRIS_CREATOR_KEY="IRIS-merchant-sandbox-creator-key"
MIDTRANS_IRIS_MERCHANT_KEY="sandbox-iris-merchant-key"
```

---

## Pitfall 6: Memanggil `window.open()` Secara Spekulatif Sebelum Response `/payments/charge` Kembali

Di frontend checkout, membuka tab kosong lebih dulu sebelum memanggil `POST /api/v1/payments/charge` sering menghasilkan tab yatim (*orphan blank tab*) ketika request gagal (`409`/`400`/`429`), atau diblokir oleh popup blocker browser saat redirect asinkron.

### SALAH (Bad)

```ts
// Membuka popup spekulatif sebelum backend mengembalikan snapToken/redirectUrl
async function onPayClick(orderId: string) {
  const popup = window.open('', '_blank');
  const res = await api.post('/payments/charge', { orderId });
  popup!.location.href = res.data.redirectUrl; // Jika API error, popup kosong tertinggal!
}
```

### BENAR (Good)

```ts
// Tunggu response charge dengan Idempotency-Key, lalu gunakan Snap.js modal atau redirect langsung
async function onPayClick(orderId: string, idempotencyKey: string) {
  const res = await api.post(
    '/payments/charge',
    { orderId },
    { headers: { 'x-idempotency-key': idempotencyKey } },
  );
  const { snapToken, redirectUrl } = res.data;

  if (window.snap && snapToken) {
    window.snap.pay(snapToken);
  } else if (redirectUrl) {
    window.location.assign(redirectUrl);
  }
}
```

---

## Pitfall 7: Mengasumsikan Sudah Ada Tabel Buyer Refund Wallet di Database

`resolveRefundDestinationMeta()` (`midtrans-metadata.util.ts` L197) mengembalikan label UI `"Saldo Akun Larisin (Asal: BCA)"` untuk refund metode Virtual Account/Bank Transfer. **Namun per `2026-11-24`, belum ada tabel `BuyerWallet` di schema Prisma mana pun** (`VendorWallet` hanya milik penjual).

### SALAH (Bad)

```ts
// Mengasumsikan refund VA otomatis mengkredit saldo dompet pembeli di DB
await this.refundService.createRefund(dto, adminUser);
// SALAH: Tidak ada tabel BuyerWallet yang dikredit!
await this.notifyBuyer('Saldo Larisin Anda telah bertambah dan siap dibelanjakan.');
```

### BENAR (Good)

```ts
// Pahami perilaku aktual: metode CC/GoPay/QRIS/ShopeePay mencoba Midtrans direct refund;
// metode VA hanya mencatat ledger tabel Refund (butuh tindak lanjut disbursement/payout Finance)
const refund = await this.refundService.createRefund(dto, adminUser);
const isDirectMethod = this.midtransService.isDirectRefundSupported(payment.paymentMethod);
if (!isDirectMethod) {
  this.logger.warn(
    `[Manual Refund Queue] Refund ${refund.id} (method=${payment.paymentMethod}) ` +
      'memerlukan pemrosesan transfer balik Finance atau fitur BuyerWallet mendatang.',
  );
}
```

---

## Pitfall 8: Melakukan Aritmetika Nominal Uang dengan Tipe `number` (`Float`) Tanpa `Decimal.js`

Kolom `Payment.amount` dan `Refund.amount` di `src/prisma/payment/schema.prisma` saat ini masih bertipe `Float`. Melakukan penjumlahan/pengurangan langsung dengan `number` JavaScript dapat memicu galat presisi IEEE 754 (misalnya `0.1 + 0.2 === 0.30000000000000004`) yang menyebabkan cek kuota refund atau `amountMatch` gagal secara acak.

### SALAH (Bad)

```ts
// Rawan galat floating-point saat menjumlahkan banyak partial refund
const totalRefunded = existingRefunds.reduce((sum, r) => sum + r.amount, 0);
const remaining = payment.amount - totalRefunded;
if (requestedAmount > remaining) throw new BadRequestAppException('Melebihi kuota');
```

### BENAR (Good)

```ts
import { Decimal } from 'decimal.js';

const totalRefunded = existingRefunds.reduce(
  (sum, r) => sum.plus(new Decimal(String(r.amount))),
  new Decimal(0),
);
const paymentAmount = new Decimal(String(payment.amount));
const remaining = Decimal.max(new Decimal(0), paymentAmount.minus(totalRefunded));
if (new Decimal(String(requestedAmount)).gt(remaining)) {
  throw new BadRequestAppException('Melebihi sisa kuota refund');
}
```

---

## Pitfall 9: Memutus Koneksi Socket Non-Payment (`ChatGateway`) di `PaymentGateway.handleConnection`

`PaymentGateway` dan `ChatGateway` berbagi satu server Socket.IO pada path `/socket.io/` dan namespace default `/`. Setiap klien chat yang terhubung juga memicu `PaymentGateway.handleConnection(socket)`!

### SALAH (Bad)

```ts
async handleConnection(socket: Socket): Promise<void> {
  const orderId = socket.handshake.query?.orderId as string | undefined;
  // FATAL: Memutus seluruh koneksi ChatGateway karena socket chat tidak punya orderId!
  if (!orderId) {
    socket.disconnect(true);
    return;
  }
}
```

### BENAR (Good)

```ts
async handleConnection(socket: Socket): Promise<void> {
  const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim();
  // Abaikan koneksi tanpa orderId agar socket ChatGateway tetap berjalan normal
  if (!orderId) return;

  // Lanjutkan autentikasi SocketAuthService + canAccessOrderPayment()...
}
```

---

## Pitfall 10: Mengasumsikan Event `payment.refund_processed` Sudah Mengirim `userId` & `customerEmail`

Di `PaymentRefundService` (L250–L258), payload yang dipancarkan untuk `payment.refund_processed` saat ini hanya memuat `{ refundId, paymentId, orderId, amount, status, destination, timestamp }` — **tidak memuat `userId` maupun `customerEmail`**, padahal `NotificationListener.handlePaymentRefundProcessed()` (`src/modules/notification/service/notification.listener.ts` L184–L198) membaca `event.userId` dan `event.customerEmail`.

### SALAH (Bad)

```ts
// Mengandalkan event payment.refund_processed saat ini tanpa memeriksa payload aktualnya
@OnEvent('payment.refund_processed')
handleRefundEmail(event: { orderId: string; userId: string; customerEmail: string }) {
  // event.userId dan event.customerEmail bernilai undefined pada kode saat ini!
  return this.mailer.send(event.customerEmail, `Refund #${event.orderId}`);
}
```

### BENAR (Good)

```ts
// Selalu sertakan userId saat memancarkan event, atau lakukan guard fallback di listener
this.eventEmitter.emit('payment.refund_processed', {
  refundId: finalizedRefund.id,
  paymentId: payment.id,
  orderId: payment.orderId,
  userId: payment.userId, // WAJIB disertakan agar NotificationListener dapat menargetkan penerima
  amount: effectiveAmount,
  status: 'PROCESSED',
  destination: payment.paymentMethod,
  timestamp: new Date().toISOString(),
});
```

---

## Pitfall 11: Menandai Transaksi Kartu Kredit `capture` + `fraud_status: 'challenge'` sebagai `PAID`

Pada pembayaran kartu kredit, Midtrans dapat mengembalikan `transaction_status: "capture"` namun disertai `fraud_status: "challenge"`, yang berarti sistem anti-fraud (FDS) mencurigai kartu tersebut dan **menahan pencairan dana** sampai merchant melakukan review manual di Midtrans MAP.

### SALAH (Bad)

```ts
// BERBAHAYA: Barang akan dikirim oleh seller padahal FDS masih menahan atau bisa me-deny dana!
if (transactionStatus === 'settlement' || transactionStatus === 'capture') {
  return 'PAID';
}
```

### BENAR (Good)

```ts
// Selalu gunakan helper terpusat resolveMidtransPaymentStatus()
import { resolveMidtransPaymentStatus } from '../utils/midtrans-metadata.util.js';

const nextStatus = resolveMidtransPaymentStatus(
  rawData.transaction_status,
  rawData.fraud_status,
);
// capture + challenge -> 'PENDING' (ditahan sampai tim Risk menyetujui di Midtrans MAP)
// capture + deny      -> 'FAILED'
// capture + accept    -> 'PAID'
```

---

## Referensi Terkait

- [Kontrol Keamanan & Security Backlog (P0–P3)](../40-security/security-controls.md)
- [Panduan Melindungi Endpoint & WebSocket](./protecting-a-payment-endpoint.md)
- [Panduan Pengujian & QA Matrix](./testing.md)
