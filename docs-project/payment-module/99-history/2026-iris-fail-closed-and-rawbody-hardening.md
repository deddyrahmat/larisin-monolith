---
title: "Record Histori: Sentralisasi Webhook IRIS, Fastify RawBody & Hardening Fail-Closed Disbursement"
module: payment-module
doc_type: history
status: resolved
owner: "@security-team"
incident_date: 2026-11-15
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - .env.example
supersedes:
  - docs/payment-module/04-implementation-guide.md
---

# Record Histori: Sentralisasi Webhook IRIS, Fastify `rawBody` & Hardening *Fail-Closed* Disbursement

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Hardening**: November 2026
- **Status**: Selesai (*Resolved*) — dengan catatan pengamanan `NODE_ENV !== 'test'` pada webhook IRIS
- **Ringkasan**: Audit pra-produksi pada jalur pencairan dana penjual (*Midtrans IRIS Disbursement*) menemukan beberapa risiko keamanan konfigurasi dan verifikasi kriptografis: ketergantungan pada auto-simulasi diam-diam saat key kosong, risiko tertukarnya kredensial Snap vs IRIS, verifikasi signature webhook tanpa raw payload asli Fastify, serta inkonsistensi rute webhook lama (`/api/v1/webhooks/iris`). Hardening ini memusatkan seluruh operasi IRIS secara eksklusif di `PaymentModule`, mengaktifkan Fastify `{ rawBody: true }`, menerapkan verifikasi raw-body SHA-512 *constant-time*, serta mengunci mode *fail-closed* di produksi.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Lima celah pra-hardening yang teridentifikasi:

1. **Rute & Kepemilikan Webhook IRIS Tidak Terpusat**: Dokumentasi lama masih merujuk pada rute `/api/v1/webhooks/iris` dan potensi penanganan IRIS di luar `PaymentModule`, menimbulkan risiko konfigurasi URL webhook yang keliru di Midtrans IRIS Dashboard.
2. **Absennya `rawBody` untuk Verifikasi Tanda Tangan IRIS**: Spesifikasi webhook Midtrans IRIS menghitung `SHA512(rawRequestBody + merchantKey)`. Tanpa `rawBody: true` di NestJS/Fastify, backend terpaksa menserialisasi ulang `JSON.stringify(payload)` yang rentan gagal verifikasi apabila format whitespace/key ordering berbeda dari byte asli Midtrans.
3. **Auto-Simulasi Berbahaya di Produksi**: Jika `MIDTRANS_IRIS_CREATOR_KEY` lupa disetel di server produksi, logika *fallback* implisit dapat mengarahkan payout ke simulasi (`payout.completed` palsu dalam 1.500 ms) tanpa mengirim dana riil ke bank penjual.
4. **Kontaminasi Kredensial Snap ke IRIS**: Tidak ada validasi format kunci sehingga menyalin `SB-Mid-server-*` / `Mid-server-*` ke variabel IRIS hanya gagal di tengah proses pencairan dengan pesan error tidak jelas.
5. **Risiko Rate-Limit pada Burst Webhook**: Endpoint webhook publik yang belum dipasangi `@SkipRateLimit()` berisiko mengembalikan HTTP `429 Too Many Requests` saat lonjakan notifikasi (*flash sale* atau kliring massal).

---

## 3. Solusi yang Diterapkan

1. **Aktivasi `{ rawBody: true }` pada Bootstrap Fastify (`src/main.ts`)**:
   - `NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ trustProxy: true }), { rawBody: true })` menjaga buffer payload mentah di `request.rawBody`.
2. **Sentralisasi Endpoint Webhook IRIS + `@SkipRateLimit()` (`PaymentController`)**:
   - Rute resmi ditetapkan eksklusif pada `GET /api/v1/payments/webhook/iris` (*reachability probe*) dan `POST /api/v1/payments/webhook/iris` (penerima callback) — keduanya dilengkapi `@SkipRateLimit()` (bersama `GET`/`POST /api/v1/payments/webhook`).
   - Membaca header tanda tangan dengan prioritas `iris-signature` → `signature-key` → `x-iris-signature`.
3. **Verifikasi Raw-Body SHA-512 Constant-Time (`MidtransService.verifyIrisWebhookSignature`)**:
   - Menghitung `SHA512(rawBodyString + webhookSecret)` menggunakan `request.rawBody` (bukan HMAC) dan membandingkannya dengan `crypto.timingSafeEqual`.
4. **Mode Eksplisit *Fail-Closed* & Isolasi Kunci Snap/IRIS (`MidtransService.resolveIrisConfig`)**:
   - Memperkenalkan `MIDTRANS_IRIS_MODE` (`simulation | sandbox | production`) yang independen dari `NODE_ENV`.
   - Memblokir mode `simulation` secara *fail-closed* setiap kali `MIDTRANS_ENV=production` dan menolak kunci berpola Snap (`/^(SB-)?Mid-(server|client)-/i`) lewat `looksLikeSnapKey`.
   - Jika `misconfigurationReason` terdeteksi, `PaymentService.handlePayoutInitiation` langsung menolak pencairan dan memancarkan `payout.failed` agar `WithdrawalService` mengembalikan `frozenBalance` ke `balance` penjual.
5. **Dual-Control Maker-Checker & Anti-Over-Disbursement**:
   - Default `MIDTRANS_IRIS_AUTO_APPROVE=false` sehingga backend hanya membuat antrean `queued` dan menyimpan `irisReferenceNo` melalui event `payout.queued`.
   - Menambahkan validasi `roundedAmount <= roundedGross` di `MidtransService.createPayout` selaras dengan potongan biaya transfer Rp 5.000 (`MIDTRANS_IRIS_DISBURSEMENT_FEE`) di `WithdrawalService`.

> [!WARNING] Implementation Note
> Pada `PaymentController.handleIrisWebhook` baris 193, terdapat pengecualian `if (!isValid && process.env.NODE_ENV !== 'test')` yang melewati penolakan signature saat `NODE_ENV === 'test'`. Tim DevOps wajib menjamin environment staging dan produksi tidak pernah menggunakan `NODE_ENV=test`, serta selalu menyetel `MIDTRANS_IRIS_MERCHANT_KEY` secara eksplisit (tidak mengandalkan fallback ke creator key).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Referensi Webhooks Pay-In & IRIS: [../30-api-reference/webhooks-midtrans-and-iris.md](../30-api-reference/webhooks-midtrans-and-iris.md)
- Kontrak Internal & Event Payout: [../30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Kontrol Keamanan Payment Module: [../40-security/security-controls.md](../40-security/security-controls.md)
- Keputusan Arsitektur Fail-Closed IRIS & Maker-Checker: [../90-decisions/ADR-0003-fail-closed-iris-mode-and-maker-checker.md](../90-decisions/ADR-0003-fail-closed-iris-mode-and-maker-checker.md)
- Keputusan Arsitektur Kepemilikan Eksklusif IRIS: [../90-decisions/ADR-0005-exclusive-payment-module-ownership-of-iris.md](../90-decisions/ADR-0005-exclusive-payment-module-ownership-of-iris.md)
