---
title: "ADR-0003: Mode Midtrans IRIS Eksplisit Fail-Closed, Isolasi Kunci & Dual-Control Maker-Checker"
module: payment-module
doc_type: adr
status: accepted
owner: "@security-team"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/main.ts
  - .env.example
---

# ADR-0003: Mode Midtrans IRIS Eksplisit *Fail-Closed*, Isolasi Kunci & Dual-Control Maker-Checker

## Context and Problem Statement

Midtrans IRIS menangani **uang keluar (*outbound disbursement*)** secara riil dari rekening escrow platform ke rekening bank penjual melalui jaringan BI-FAST/antarbank. Kesalahan konfigurasi sekecil apa pun pada jalur payout membawa dampak finansial langsung:

1. **Silent Simulation di Produksi**: Jika mode IRIS hanya bergantung pada ada/tidaknya env key atau nilai `NODE_ENV`, kesalahan deploy tanpa `MIDTRANS_IRIS_CREATOR_KEY` dapat membuat sistem diam-diam mensimulasikan payout sukses palsu (`payout.completed`) di produksi tanpa transfer dana riil.
2. **Salah Tempel Kunci Snap ke IRIS**: Developer sering keliru mengisi `MIDTRANS_IRIS_CREATOR_KEY` dengan `MIDTRANS_SERVER_KEY` milik Snap (`SB-Mid-server-*` / `Mid-server-*`), yang menyebabkan kegagalan otorisasi atau kerancuan audit kredensial.
3. **Spoofing Webhook IRIS**: Jika verifikasi tanda tangan webhook IRIS dilakukan atas hasil `JSON.stringify(req.body)` yang telah di-parse ulang, perbedaan spasi/urutan properti dapat menggagalkan verifikasi sah atau membuka celah manipulasi payload.
4. **Single-Point Compromise pada Pencairan Produksi**: Jika backend langsung melakukan *create + auto-approve* di produksi, kompromi satu akun admin atau kebocoran satu token API cukup untuk menguras seluruh saldo escrow IRIS tanpa otorisasi kedua.
5. **Selisih Biaya Kliring Rp 5.000 & Risiko Over-Disbursement**: Midtrans IRIS mengenakan biaya flat Rp 5.000 per pencairan yang ditanggung vendor; kesalahan perhitungan bisa mengirim dana bersih melebihi nominal penarikan kotor.

---

## Decision Drivers

- **Fail-Closed by Default di Produksi**: Konfigurasi yang ambigu, salah, atau tidak lengkap wajib memblokir pencairan dan memulihkan saldo dompet vendor (`payout.failed`), bukan berjalan diam-diam.
- **Strict Credential Isolation**: Kunci Pay-In (Snap/Core) dan kunci Payout (IRIS Creator, IRIS Approver, IRIS Merchant Key) wajib terpisah ketat.
- **Verifikasi Kriptografis Raw-Body Constant-Time**: Memenuhi spesifikasi resmi webhook Midtrans IRIS (`SHA512(rawBody + merchantKey)`).
- **Dual-Control Maker-Checker**: Memisahkan pembuat instruksi pencairan (*Maker* di backend) dan penyetuju eksekusi uang riil (*Checker* + OTP di Midtrans IRIS Portal).
- **Integritas Nominal Bersih**: Menjamin `netAmount <= grossAmount` dengan potongan biaya kliring Rp 5.000 yang presisi.

---

## Considered Options

- **Opsi 1 — Auto-Detect Mode Berdasarkan `NODE_ENV` + Auto-Approve Default**: Simulasi otomatis di luar produksi dan langsung approve payout di semua lingkungan.
- **Opsi 2 — Mode Eksplisit `MIDTRANS_IRIS_MODE` Fail-Closed + Isolasi Kunci + Raw-Body SHA-512 + Dual-Control Maker-Checker**: Mengontrol mode secara eksplisit (`simulation | sandbox | production`), memblokir simulasi ketika `MIDTRANS_ENV=production`, menolak format key Snap via `looksLikeSnapKey`, memverifikasi raw body SHA-512, mewajibkan default `MIDTRANS_IRIS_AUTO_APPROVE=false`, dan menerapkan *Anti-Over-Disbursement Guard*.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — Mode Eksplisit `MIDTRANS_IRIS_MODE` Fail-Closed + Isolasi Kunci + Raw-Body SHA-512 + Dual-Control Maker-Checker**.

Lima pagar pengaman (*guardrails*) yang diimplementasikan di `MidtransService`, `PaymentService`, `PaymentController`, `WithdrawalService`, dan `src/main.ts`:

1. **Mode Eksplisit & Fail-Closed Production Lock**:
   - `MIDTRANS_IRIS_MODE` menerima `simulation | sandbox | production`.
   - Jika `MIDTRANS_ENV=production` dan `MIDTRANS_IRIS_MODE` kosong → otomatis terkunci ke `production` (bukan `simulation`).
   - Jika `MIDTRANS_ENV=production` dan `MIDTRANS_IRIS_MODE=simulation` → `misconfigurationReason` terisi dan `PaymentService.handlePayoutInitiation` langsung memblokir payout serta memancarkan `payout.failed`.
2. **Isolasi Kunci Snap vs IRIS (`looksLikeSnapKey`)**:
   - Regex `/^(SB-)?Mid-(server|client)-/i` mendeteksi dan menolak kunci Snap/Core yang tertukar di `MIDTRANS_IRIS_CREATOR_KEY` atau `MIDTRANS_IRIS_APPROVER_KEY`.
3. **Verifikasi Raw-Body SHA-512 Constant-Time (Bukan HMAC)**:
   - `NestFactory.create(..., { rawBody: true })` di `src/main.ts` menyimpan buffer payload asli di `request.rawBody`.
   - `PaymentController.handleIrisWebhook` membaca header dengan prioritas `iris-signature` → `signature-key` → `x-iris-signature`.
   - `MidtransService.verifyIrisWebhookSignature` menghitung `SHA512(rawBodyString + webhookSecret)` (`MIDTRANS_IRIS_MERCHANT_KEY` → `MIDTRANS_IRIS_WEBHOOK_SECRET` → creator key) lalu membandingkannya dengan `crypto.timingSafeEqual`.
4. **Dual-Control Maker-Checker (`MIDTRANS_IRIS_AUTO_APPROVE=false`)**:
   - Nilai default `MIDTRANS_IRIS_AUTO_APPROVE` adalah `false`. Backend hanya memanggil `irisCreatorClient.createPayouts(...)` sehingga pencairan berhenti pada status `queued` di Midtrans IRIS Portal hingga tim Finance menyetujuinya dengan OTP.
   - Mode `autoApprove=true` hanya dijalankan bila `MIDTRANS_IRIS_APPROVER_KEY` terkonfigurasi terpisah (umumnya khusus pengujian Sandbox).
5. **Biaya Kliring Rp 5.000 & Anti-Over-Disbursement Guard**:
   - `WithdrawalService.calculateDisbursementBreakdown` menghitung `netAmount = grossAmount - fee` (`MIDTRANS_IRIS_DISBURSEMENT_FEE`, default `5000`) menggunakan `Decimal` dan menolak jika `netAmount <= 0`.
   - `MidtransService.createPayout` memverifikasi ulang `roundedAmount <= roundedGross` sebelum memanggil API IRIS dan mensterilkan `notes` agar hanya berisi karakter alfanumerik & spasi (aturan wajib IRIS).

### Positive Consequences

- Menghilangkan risiko simulasi palsu di produksi maupun penggunaan kunci Snap yang keliru secara *fail-closed* sejak proses startup (`onModuleInit` mencatat log error eksplisit).
- Pencurian kredensial tunggal di server aplikasi tidak dapat mengeksekusi pencairan dana produksi tanpa persetujuan kedua (OTP) di Midtrans IRIS Portal.
- Validasi tanda tangan webhook IRIS tahan terhadap *timing attack* dan perbedaan serialisasi JSON.
- Melindungi arus kas platform melalui pemotongan biaya transfer Rp 5.000 ke vendor dan validasi `netAmount <= grossAmount`.

### Negative Consequences

- Proses pencairan dana penjual di produksi membutuhkan langkah operasional tambahan (tim Finance wajib membuka Midtrans IRIS Portal untuk approval akhir pada jam kliring) sehingga tidak 100% instan 24/7.
- Kegagalan konfigurasi env IRIS di produksi menyebabkan seluruh permintaan pencairan otomatis berstatus `FAILED` dan mengembalikan saldo ke dompet penjual hingga env diperbaiki dan layanan direstart.
- **Implementation Note**: Pada `PaymentController.handleIrisWebhook` baris 193 (`if (!isValid && process.env.NODE_ENV !== 'test')`), verifikasi tanda tangan IRIS dilewati jika `NODE_ENV === 'test'`. Pastikan orkestrasi deployment produksi **tidak pernah** menyetel `NODE_ENV=test`. Selain itu, jika `MIDTRANS_IRIS_MERCHANT_KEY` dan `MIDTRANS_IRIS_WEBHOOK_SECRET` sama-sama kosong, `getIrisWebhookSecret()` masih jatuh balik ke `getIrisCreatorKey()`; di produksi wajib menyetel `MIDTRANS_IRIS_MERCHANT_KEY` secara eksplisit.

---

## Pros and Cons of the Options

### Opsi 1: Auto-Detect Mode Berdasarkan `NODE_ENV` + Auto-Approve Default

- **Good**, karena sedikit variabel environment yang perlu diatur dan pencairan vendor berjalan otomatis tanpa campur tangan manusia di IRIS Portal.
- **Bad**, karena rawan kesalahan fatal saat staging/production *misconfiguration*, menyalahi prinsip *Dual-Control* fintech, dan memperbesar *blast radius* jika server aplikasi diretas.

### Opsi 2: Mode Eksplisit `MIDTRANS_IRIS_MODE` Fail-Closed + Isolasi Kunci + Raw-Body SHA-512 + Dual-Control Maker-Checker

- **Good**, karena memisahkan lingkungan pengujian IRIS Sandbox dari lingkungan lokal/staging secara independen dari `NODE_ENV`, memblokir konfigurasi berbahaya secara deterministik, dan mematuhi kontrol audit perbankan.
- **Bad**, karena menambah jumlah variabel environment yang harus dikelola (`MIDTRANS_IRIS_MODE`, `CREATOR_KEY`, `APPROVER_KEY`, `MERCHANT_KEY`, `AUTO_APPROVE`) dan memerlukan SOP approval harian di IRIS Portal.
