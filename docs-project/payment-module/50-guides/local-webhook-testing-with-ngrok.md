---
title: Panduan Testing Webhook Midtrans & IRIS Lokal dengan Ngrok
module: payment-module
doc_type: guide
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - .env.example
---

# Panduan Testing Webhook Midtrans & IRIS Lokal dengan Ngrok

Integrasi pembayaran Midtrans bersifat dua arah:

1. **Outbound Synchronous**: Monolith Larisin (`PORT=8010`) memanggil Midtrans Snap/Core API atau IRIS API.
2. **Inbound Asynchronous Webhook**: Server Midtrans Cloud di internet publik mengirim `HTTP POST` notifikasi ke monolith lokal Anda saat pembayaran lunas (`settlement`/`capture`) atau pencairan IRIS selesai (`completed`/`failed`).

Karena server Midtrans tidak dapat menjangkau `http://localhost:8010`, kita menggunakan **Ngrok** sebagai *HTTPS reverse tunnel* yang meneruskan callback Midtrans langsung ke Fastify server monolith Anda (yang sudah mengaktifkan `{ rawBody: true }` di `src/main.ts` L23).

## 1. Alur Lalu Lintas Dual-Path (Frontend Lokal vs Webhook Ngrok)

Frontend lokal (`http://localhost:3000`) **tetap** menembak API langsung ke `http://localhost:8010/api/v1/...` — **tidak perlu** diarahkan ke URL Ngrok. Ngrok hanya bertugas menjembatani panggilan masuk dari Midtrans Cloud ke 2 rute webhook publik (`@SkipRateLimit()`).

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer / QA
    participant Client as Frontend / cURL
    participant Monolith as Larisin Monolith (Fastify :8010)
    participant Ngrok as Ngrok HTTPS Tunnel
    participant Midtrans as Midtrans Sandbox Cloud
    participant DB as PostgreSQL (larisin_payments)
    participant EE as EventEmitter2 + PaymentGateway

    Note over Client,Midtrans: 1. Inisiasi Pembayaran (Lokal)
    Client->>Monolith: POST /api/v1/payments/charge (+ JWT & x-idempotency-key)
    Monolith->>Monolith: Ambil nominal otoritatif via ORDER_CONTRACT.getOrderById()
    Monolith->>Midtrans: Snap.createTransaction(payload)
    Midtrans-->>Monolith: snapToken & redirectUrl
    Monolith->>DB: UPSERT Payment (status: PENDING)
    Monolith-->>Client: 201 Created (ResponseInterceptor envelope)

    Note over Dev,Midtrans: 2. Simulasi Bayar di Midtrans Simulator
    Dev->>Midtrans: Bayar VA / QRIS / Kartu 3DS di Simulator Sandbox

    Note over Monolith,EE: 3. Callback Webhook Masuk via Ngrok
    Midtrans->>Ngrok: POST https://<subdomain>.ngrok-free.app/api/v1/payments/webhook
    Ngrok->>Monolith: Forward ke http://localhost:8010/api/v1/payments/webhook
    Monolith->>Monolith: Verifikasi SHA-512 timingSafeEqual + Decimal Amount Guard
    Monolith->>DB: Atomic updateMany (status: PAID) + INSERT PaymentLog (rawData)
    Monolith->>EE: Emit payment.status_updated & payment.success
    EE-->>Client: Socket.IO broadcast ke room order:{orderId} & user:{userId}
    Monolith-->>Ngrok: 200 OK
    Ngrok-->>Midtrans: 200 OK
```

## 2. Langkah Setup Ngrok & Midtrans Sandbox MAP

### Langkah 1: Pasang & Jalankan Ngrok pada Port `8010`

1. Login ke [Ngrok Dashboard](https://dashboard.ngrok.com/) dan pasang authtoken Anda:

```bash
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```

2. Klaim 1 *Free Static Domain* di menu **Cloud Edge → Domains** (misal `larisin-dev-payment.ngrok-free.app`) agar URL webhook di Midtrans tidak berubah setiap kali Ngrok di-restart.
3. Pastikan monolith berjalan (`pnpm run start:dev` pada port `8010`), lalu buka terminal baru untuk menyalakan Ngrok:

```bash
# Dengan domain statis (direkomendasikan)
ngrok http --domain=larisin-dev-payment.ngrok-free.app 8010

# Atau domain dinamis
ngrok http 8010
```

4. Verifikasi tunnel dengan memanggil health probe publik dari internet melalui URL Ngrok:

```bash
curl -s https://larisin-dev-payment.ngrok-free.app/api/v1/payments/webhook
curl -s https://larisin-dev-payment.ngrok-free.app/api/v1/payments/webhook/iris
```

Keduanya harus mengembalikan HTTP `200 OK` dengan `data.status = "ok"`.

### Langkah 2: Konfigurasi Midtrans MAP Sandbox (Pay-In)

1. Login ke [Midtrans MAP](https://dashboard.midtrans.com/) dan pastikan switch environment di pojok kanan atas adalah **Sandbox**.
2. Ambil `Client Key` (`SB-Mid-client-...`) dan `Server Key` (`SB-Mid-server-...`) di **Settings → Access Keys**, lalu masukkan ke `.env` root `larisin-monolith`:

```env
PORT=8010
MIDTRANS_ENV=sandbox
MIDTRANS_CLIENT_KEY="SB-Mid-client-YOUR_KEY"
MIDTRANS_SERVER_KEY="SB-Mid-server-YOUR_KEY"
PAYMENT_CALLBACK_URL="https://larisin-dev-payment.ngrok-free.app/api/v1/payments/webhook"
PAYMENT_SUCCESS_URL="http://localhost:3000/payment/success"
PAYMENT_FAILURE_URL="http://localhost:3000/payment/failed"
PAYMENT_PENDING_URL="http://localhost:3000/checkout/waiting"
```

3. Di Midtrans MAP Sandbox, buka **Settings → Configuration**:
   - **Payment Notification URL**: `https://larisin-dev-payment.ngrok-free.app/api/v1/payments/webhook`
   - **Finish Redirect URL**: `http://localhost:3000/payment/success`
   - **Unfinish Redirect URL**: `http://localhost:3000/checkout/waiting`
   - **Error Redirect URL**: `http://localhost:3000/payment/failed`
4. Klik **Save**, lalu klik tombol **Test Notification** untuk mengirim *synthetic probe* (`payment_notif_test_*`).
   Endpoint `PaymentReconciliationService` (L69–L85) akan membalas `200 OK` tanpa menyentuh database:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "acknowledged": true,
    "testNotification": true,
    "signatureVerified": true,
    "orderId": "payment_notif_test_..."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:10:00.000Z",
    "path": "/api/v1/payments/webhook",
    "requestId": "req-5",
    "durationMs": 3
  }
}
```

### Langkah 3: Konfigurasi Midtrans IRIS Sandbox (Opsional — Skenario 2B)

Jika Anda menguji payout IRIS Sandbox sungguhan (`MIDTRANS_IRIS_MODE=sandbox`), buka **Midtrans IRIS Sandbox Portal → Settings → Payout Notification URL** dan daftarkan:

```text
https://larisin-dev-payment.ngrok-free.app/api/v1/payments/webhook/iris
```

Pastikan `MIDTRANS_IRIS_MERCHANT_KEY` di `.env` sesuai dengan *Merchant Key* di IRIS Portal (digunakan untuk verifikasi `SHA512(rawBody + merchantKey)` pada header `iris-signature`).

## 3. Kartu Uji 3D-Secure & Perilaku FDS Midtrans

Saat menguji pembayaran kartu kredit melalui halaman Snap Sandbox, gunakan kartu uji resmi Midtrans berikut dan verifikasi transisi status yang terjadi sesuai `resolveMidtransPaymentStatus()` (`src/modules/payment/utils/midtrans-metadata.util.ts` L30–L64):

| Skenario Uji | Nomor Kartu | CVV | Expiry | OTP 3DS | Status Midtrans | Status Internal `Payment` |
| --- | --- | --- | --- | --- | --- | --- |
| **Sukses 3DS (Accept)** | `4811 1111 1111 1114` | `123` | `01/29` | `112233` | `capture` + `fraud_status: "accept"` | `PAID` (memancarkan `payment.success`) |
| **Ditolak Bank (Deny)** | `4811 1111 1111 1115` | `123` | `01/29` | `112233` | `deny` / `capture` + `fraud_status: "deny"` | `FAILED` (memancarkan `payment.failed`) |
| **Ditahan FDS (Challenge)** | `4811 1111 1111 1118` | `123` | `01/29` | `112233` | `capture` + `fraud_status: "challenge"` | **`PENDING`** (ditahan; log `[FDS Challenge]`; admin reconcile diblokir sampai disetujui di MAP) |

Untuk metode non-kartu, gunakan [Midtrans Sandbox Payment Simulator](https://simulator.sandbox.midtrans.com/):

- **Virtual Account (BCA/BNI/BRI/Mandiri/Permata)**: Masukkan `vaNumber` atau `bill_key` → **Inquire** → **Pay**.
- **QRIS / GoPay**: Buka tab QRIS Simulator, tempelkan URL/QR string dari halaman Snap → **Pay**.

## 4. Script Pengujian Webhook Lokal (Signed SHA-512)

Anda tidak selalu harus membuka simulator browser saat men-debug logika webhook. Gunakan script berikut untuk menghitung tanda tangan SHA-512 yang 100% sah dan menembak monolith lokal secara langsung.

### 4.1 Signed Pay-In Webhook (`POST /api/v1/payments/webhook`)

Formula verifikasi aktual (`MidtransService.verifyWebhookSignature` L293–L303):
`SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`

**Node.js (Lintas OS — Bash / PowerShell)**:

```bash
node -e '
const crypto = require("node:crypto");

const serverKey = process.env.MIDTRANS_SERVER_KEY || "SB-Mid-server-replace-me";
const orderId = "p_ord_REPLACE_WITH_REAL_ORDER_ID";
const statusCode = "200";
const grossAmount = "250000.00";

const signatureKey = crypto
  .createHash("sha512")
  .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
  .digest("hex");

const payload = {
  order_id: orderId,
  transaction_id: `tx-local-${Date.now()}`,
  status_code: statusCode,
  gross_amount: grossAmount,
  transaction_status: "settlement",
  fraud_status: "accept",
  payment_type: "bank_transfer",
  va_numbers: [{ bank: "bca", va_number: "12345987654321" }],
  settlement_time: new Date().toISOString(),
  signature_key: signatureKey,
};

fetch("http://localhost:8010/api/v1/payments/webhook", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
})
  .then(async (res) => console.log(res.status, await res.text()))
  .catch(console.error);
'
```

**PowerShell Native (Windows)**:

```powershell
$serverKey   = $env:MIDTRANS_SERVER_KEY
$orderId     = "p_ord_REPLACE_WITH_REAL_ORDER_ID"
$statusCode  = "200"
$grossAmount = "250000.00"

$raw = "$orderId$statusCode$grossAmount$serverKey"
$sha = [System.Security.Cryptography.SHA512]::Create()
$hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($raw))
$signatureKey = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLower()

$body = @{
  order_id           = $orderId
  transaction_id     = "tx-ps-$(Get-Date -Format 'yyyyMMddHHmmss')"
  status_code        = $statusCode
  gross_amount       = $grossAmount
  transaction_status = "settlement"
  fraud_status       = "accept"
  payment_type       = "bank_transfer"
  va_numbers         = @(@{ bank = "bca"; va_number = "12345987654321" })
  signature_key      = $signatureKey
} | ConvertTo-Json -Depth 5

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/webhook" `
  -Method Post -ContentType "application/json" -Body $body | ConvertTo-Json -Depth 5
```

### 4.2 Signed IRIS Payout Webhook (`POST /api/v1/payments/webhook/iris`)

Formula verifikasi aktual (`MidtransService.verifyIrisWebhookSignature` L426–L455):
`SHA512(rawBodyString + webhookSecret)` — dikirim melalui header `iris-signature` (**bukan HMAC!**).

**Node.js (Penting: gunakan `rawBody` yang persis sama dengan body HTTP yang dikirim)**:

```bash
node -e '
const crypto = require("node:crypto");

const webhookSecret =
  process.env.MIDTRANS_IRIS_MERCHANT_KEY ||
  process.env.MIDTRANS_IRIS_CREATOR_KEY ||
  "sandbox-iris-merchant-key";

const rawBody = JSON.stringify({
  reference_no: "WD-20261124-0001",
  amount: "95000",
  status: "completed",
  updated_at: new Date().toISOString(),
});

const irisSignature = crypto
  .createHash("sha512")
  .update(`${rawBody}${webhookSecret}`)
  .digest("hex");

fetch("http://localhost:8010/api/v1/payments/webhook/iris", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "iris-signature": irisSignature,
  },
  body: rawBody,
})
  .then(async (res) => console.log(res.status, await res.text()))
  .catch(console.error);
'
```

**PowerShell Native (Windows)**:

```powershell
$webhookSecret = $env:MIDTRANS_IRIS_MERCHANT_KEY
$rawBody = '{"reference_no":"WD-20261124-0001","amount":"95000","status":"completed"}'

$sha = [System.Security.Cryptography.SHA512]::Create()
$hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("$rawBody$webhookSecret"))
$irisSignature = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLower()

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/webhook/iris" `
  -Method Post `
  -ContentType "application/json" `
  -Headers @{ "iris-signature" = $irisSignature } `
  -Body $rawBody | ConvertTo-Json -Depth 5
```

## 5. Pengujian Ketahanan (Tamper, Synthetic Probe & Idempotency)

Jalankan 4 skenario uji keamanan berikut sebelum menutup tiket QA:

### 5.1 Synthetic Probe (`payment_notif_test_*`)

```bash
curl -s -X POST http://localhost:8010/api/v1/payments/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "payment_notif_test_G12345_001",
    "status_code": "200",
    "gross_amount": "10000.00",
    "transaction_status": "settlement",
    "signature_key": "dummy-probe-signature"
  }'
```

**Hasil yang Diharapkan**: HTTP `200 OK` dengan `data.testNotification: true` dan `data.signatureVerified: false` (tanpa error `404` atau mutasi DB).

### 5.2 Serangan Pemalsuan Signature (`400 INVALID_TOKEN`)

```bash
curl -s -X POST http://localhost:8010/api/v1/payments/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "p_ord_real_001",
    "status_code": "200",
    "gross_amount": "250000.00",
    "transaction_status": "settlement",
    "signature_key": "tampered_signature_0000"
  }'
```

**Hasil yang Diharapkan**: HTTP `400 Bad Request` dengan `error.code: "INVALID_TOKEN"`, `message: "Invalid signature"`, dan log `[Security Alert] Invalid Midtrans webhook signature rejected`.

### 5.3 Serangan Manipulasi Nominal (`amount_mismatch_alert`)

Gunakan script 4.1 dengan `signature_key` **valid** namun `gross_amount` diubah (misal tagihan `250000`, kirim `gross_amount: "1000.00"`).

**Hasil yang Diharapkan**: HTTP `400 Bad Request` (`"Nominal pembayaran gateway tidak sesuai dengan tagihan sistem"`) dan tercatat baris audit `PaymentLog` dengan `status = 'amount_mismatch_alert'`.

### 5.4 Uji Idempotensi Webhook & Charge (`x-idempotency-key`)

1. **Duplicate Webhook**: Kirim ulang request signed `settlement` dari Bagian 4.1 sebanyak **2 kali** (atau klik tombol **Replay** di Ngrok Inspector `http://127.0.0.1:4040`).
   - Request 1 → `Payment.status` berubah ke `PAID`, memancarkan `payment.success` tepat 1 kali.
   - Request 2 → HTTP `200 OK`, mengembalikan objek `payment` yang sama tanpa event ganda.
2. **Duplicate Charge**: Kirim `POST /api/v1/payments/charge` 2 kali dengan header `x-idempotency-key: ck-test-001` yang sama untuk `orderId` yang sama → Request ke-2 dilayani dari cache Redis `idemp:payment:res:{userId}:{orderId}:ck-test-001` (TTL 300 detik).

## 6. Troubleshooting Webhook Lokal

| Gejala / Error | Penyebab Umum | Solusi |
| --- | --- | --- |
| Ngrok mengembalikan `502 Bad Gateway` | Monolith belum menyala atau Ngrok diarahkan ke port yang salah (bukan `PORT` di `.env`) | Pastikan `PORT=8010` di `.env`, monolith aktif, dan jalankan `ngrok http 8010` |
| `400 Invalid signature` pada Pay-In Webhook | `MIDTRANS_SERVER_KEY` di `.env` tidak cocok dengan Server Key Sandbox MAP, atau format `gross_amount` di script tidak persis sama (`"250000.00"` vs `"250000"`) | Salin ulang Server Key Sandbox ke `.env`, restart monolith, dan pakai string `gross_amount` persis seperti di payload |
| `401 Invalid Iris Signature` pada IRIS Webhook | Salah menghitung HMAC (seharusnya SHA-512 concat `rawBody + secret`), atau `MIDTRANS_IRIS_MERCHANT_KEY` berbeda, atau body diubah spasi/formatnya setelah di-hash | Hitung `SHA512(rawBody + secret)` pada string JSON mentah persis yang dikirim ke HTTP body dan kirim lewat header `iris-signature` |
| `404 Payment not found` saat webhook masuk | `order_id` di payload belum pernah melalui `POST /api/v1/payments` atau `/charge`, atau database `larisin_payments` kosong | Buat order riil di `OrderModule` lalu panggil `POST /api/v1/payments/charge` terlebih dahulu sebelum mengirim webhook |
| Webhook tidak muncul di `http://127.0.0.1:4040` | URL di Midtrans MAP masih mengarah ke domain Ngrok lama (jika pakai domain dinamis) atau lupa menyertakan `/api/v1/payments/webhook` | Gunakan Ngrok *static domain* dan periksa kembali **Settings → Configuration** di Midtrans MAP |
| WebSocket frontend tidak menerima status `PAID` | Client tidak menyertakan token valid atau `orderId` saat handshake ke `/socket.io/` | Pastikan client terhubung dengan token B2C valid (`SocketAuthService`) dan memanggil `subscribeToOrder` dengan `orderId` milik sendiri |

## 7. Referensi Terkait

- [Setup Lokal & 3 Skenario Midtrans](./local-setup-and-configuration.md)
- [Kontrol Keamanan & SHA-512 Verification](../40-security/security-controls.md)
- [Runbook Operasional: Webhook Terlewat](../40-security/data-privacy-and-operations.md)
