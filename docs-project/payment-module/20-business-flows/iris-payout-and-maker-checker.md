---
title: Alur Disbursement Midtrans IRIS dan Dual-Control Maker-Checker
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - .env.example
---

# Alur Disbursement Midtrans IRIS dan Dual-Control Maker-Checker

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjembatani pencairan saldo penjualan (*disbursement / payout*) dari `VendorModule` (`SellerWallet`) ke rekening bank milik penjual melalui **Midtrans IRIS** dengan kontrol keamanan finansial tingkat produksi: mode runtime *Fail-Closed* (melarang simulasi di produksi), isolasi kredensial ketat antara Snap dan IRIS, proteksi *Anti-Over-Disbursement*, kontrol ganda **Dual-Control Maker-Checker**, serta verifikasi webhook *raw-body* SHA-512 *constant-time*.
- **Aktor Terlibat**:
  - **VendorModule (`WithdrawalService`)**: Pemilik data `SellerWallet`, `Withdrawal`, dan `WalletTransaction` (`larisin_vendors`). Mengelola potongan biaya transfer IRIS Rp 5.000, pembekuan `frozenBalance`, serta memicu event `payout.initiate`.
  - **PaymentModule (`PaymentService`, `MidtransService`, `PaymentController`)**: Bertindak sebagai *stateless disbursement gateway bridge* yang menerjemahkan event `payout.initiate` ke API Midtrans IRIS dan menerima webhook hasil transfer dari IRIS.
  - **Finance Approver (Checker)**: Menyetujui antrean payout di Midtrans IRIS Portal menggunakan 2FA/OTP ketika `MIDTRANS_IRIS_AUTO_APPROVE=false` (wajib di produksi).
  - **Midtrans IRIS Server**: Mengeksekusi transfer antarbank dan mengirim notifikasi status akhir ke `POST /api/v1/payments/webhook/iris`.
- **Prakondisi**:
  - Penarikan dana vendor sudah melewati validasi OTP & pembekuan saldo (`balance` → `frozenBalance`) di `WithdrawalService` dengan status `WithdrawalStatus.PROCESSING` (baik via Jalur Ekspres akumulasi harian `<= Rp 10.000.000` maupun setelah approval manual Finance di Jalur Reguler).
  - Server Fastify diinisialisasi dengan `{ rawBody: true }` agar verifikasi tanda tangan *raw-body* webhook IRIS dapat membaca byte payload asli.
  - Kredensial IRIS (`MIDTRANS_IRIS_CREATOR_KEY`, `MIDTRANS_IRIS_MERCHANT_KEY`, dan opsional `MIDTRANS_IRIS_APPROVER_KEY`) terpisah total dari kredensial Pay-In Snap.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Vendor as WithdrawalService (VendorModule)
    participant Bus as EventEmitter2
    participant PaySvc as PaymentService
    participant MidSvc as MidtransService (IRIS)
    participant IRIS as Midtrans IRIS API
    actor Finance as Finance Approver (IRIS Portal)
    participant Ctrl as PaymentController

    Vendor->>Bus: Emit payout.initiate (withdrawalId, grossAmount, fee=5000, netAmount, bank)
    Bus->>PaySvc: @OnEvent('payout.initiate') handlePayoutInitiation(payload)
    PaySvc->>MidSvc: getIrisRuntimeConfig()

    alt Fail-Closed Misconfiguration (mis. prod+simulation atau Snap key dipakai)
        PaySvc->>Bus: Emit payout.failed (reason: misconfiguration)
        Bus->>Vendor: Rollback frozenBalance -> balance (status REJECTED)
    else mode === 'simulation' (Hanya non-production)
        PaySvc->>PaySvc: setTimeout(1500ms) -> Emit payout.completed / payout.failed
    else mode === 'sandbox' atau 'production'
        PaySvc->>MidSvc: createPayout(payload)
        MidSvc->>MidSvc: Anti-Over-Disbursement Guard (roundedNet <= roundedGross)
        MidSvc->>IRIS: POST /iris/api/v1/payouts (irisCreatorClient / Maker)
        IRIS-->>MidSvc: payouts[0] (reference_no, status = queued)
        opt MIDTRANS_IRIS_AUTO_APPROVE=true & irisApproverClient tersedia
            MidSvc->>IRIS: POST /iris/api/v1/payouts/approve (irisApproverClient / Checker)
            IRIS-->>MidSvc: status = processed
        end
        MidSvc-->>PaySvc: IrisPayoutResult (irisReferenceNo, status, autoApproved)
        PaySvc->>Bus: Emit payout.queued (withdrawalId, irisReferenceNo)
        Bus->>Vendor: Simpan Withdrawal.referenceNumber = irisReferenceNo
    end

    Note over Finance,IRIS: Jika autoApprove=false (Produksi): Finance menyetujui payout + OTP di IRIS Portal

    IRIS->>Ctrl: POST /api/v1/payments/webhook/iris (iris-signature, rawBody)
    Ctrl->>MidSvc: verifyIrisWebhookSignature(signature, payload, request.rawBody)
    alt Signature Tidak Valid (dan NODE_ENV !== 'test')
        Ctrl-->>IRIS: 401 UNAUTHORIZED (Invalid Iris Signature)
    else Signature Valid
        Ctrl->>PaySvc: handleIrisWebhookCallback(payload)
        alt status in [completed, done, successful]
            PaySvc->>Bus: Emit payout.completed (referenceNo, transactionId)
            Bus->>Vendor: Finalisasi Withdrawal SUCCESS & potong frozenBalance
        else status in [failed, rejected]
            PaySvc->>Bus: Emit payout.failed (referenceNo, reason)
            Bus->>Vendor: Withdrawal REJECTED & kembalikan frozenBalance -> balance
        else status in [queued, processed]
            PaySvc-->>Ctrl: 200 OK (log intermediate, tanpa ubah state)
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Resolusi Mode Runtime & Fail-Closed Guard (`resolveIrisConfig`)

Saat aplikasi boot, `MidtransService` mengevaluasi konfigurasi IRIS secara ketat dan tidak pernah secara diam-diam jatuh ke mode simulasi saat produksi:

| `MIDTRANS_IRIS_MODE` | Resolusi Mode | Aturan Keamanan & Perilaku |
|---|---|---|
| `simulation` | Simulasi lokal | Hanya valid jika `MIDTRANS_ENV !== 'production'`. Jika `MIDTRANS_ENV === 'production'`, memicu **Production Safety Lock** (`misconfigurationReason` terisi → Fail-Closed). |
| `sandbox` | Midtrans IRIS Sandbox | Memanggil API IRIS Sandbox riil. Wajib memiliki `MIDTRANS_IRIS_CREATOR_KEY` (atau `MIDTRANS_IRIS_SERVER_KEY`). |
| `production` | Midtrans IRIS Production | Memanggil API IRIS Live Money. Wajib memiliki `MIDTRANS_IRIS_CREATOR_KEY` terpisah. |
| *(kosong)* | Otomatis | Jika `MIDTRANS_ENV === 'production'` → dipaksa `production`; selain itu jika `creatorKey` ada → `sandbox`, jika kosong → `simulation`. |
| *(nilai tidak valid)* | Fail-Closed | `misconfigurationReason` langsung di-set; semua payout ditolak aman. |

**Strict Credential Isolation**: Regex `/^(SB-)?Mid-(server|client)-/i` diterapkan pada `MIDTRANS_IRIS_CREATOR_KEY` dan `MIDTRANS_IRIS_APPROVER_KEY`. Apabila developer tanpa sengaja menyalin Snap Server Key ke variabel IRIS, sistem langsung masuk kondisi Fail-Closed (`misconfigurationReason`) sehingga saat `payout.initiate` diterima, `PaymentService` memancarkan `payout.failed` dan saldo beku vendor segera dikembalikan otomatis oleh `WithdrawalService`.

### 3.2 Biaya Transfer Rp 5.000 & Anti-Over-Disbursement Guard

1. **Perhitungan di Hulu (`WithdrawalService`)**: Membaca `MIDTRANS_IRIS_DISBURSEMENT_FEE` (default `5000`), menghitung `netAmount = grossAmount - fee` menggunakan `Decimal.js`, dan menolak penarikan jika `netAmount <= 0`.
2. **Validasi di `MidtransService.createPayout()`**:
   - Menghitung `roundedAmount = Math.round(Number(payload.netAmount ?? payload.amount))` dan menolak jika tidak valid atau `<= 0`.
   - **Anti-Over-Disbursement Guard**: Jika `payload.grossAmount !== undefined`, wajib memenuhi `roundedAmount <= Math.round(Number(payload.grossAmount))`. Pelanggaran langsung melempar error agar transfer berlebih tidak pernah terkirim ke bank.
3. **Sanitasi Payload IRIS**:
   - `beneficiary_bank`: trim + lowercase (mis. `bca`, `mandiri`, `bni`).
   - `beneficiary_account`: seluruh spasi dihapus (`replace(/\s+/g, '')`).
   - `beneficiary_name`: trim + potong maks `70` karakter.
   - `notes`: hanya karakter alfanumerik dan spasi (Midtrans IRIS menolak karakter khusus seperti `#`), maks `200` karakter.

### 3.3 Dual-Control Maker-Checker & Sinkronisasi `reference_no`

1. **Maker (`irisCreatorClient.createPayouts`)**: Mengirim batch 1 payout ke `POST /iris/api/v1/payouts` menggunakan `MIDTRANS_IRIS_CREATOR_KEY`. IRIS mengembalikan `irisReferenceNo` (mis. `p1234567890`) dengan status awal `queued`.
2. **Checker (`MIDTRANS_IRIS_AUTO_APPROVE`)**:
   - **Standar Produksi (`MIDTRANS_IRIS_AUTO_APPROVE=false`)**: Payout berhenti di status `queued`. Tim Finance wajib login ke Midtrans IRIS Portal dan melakukan approval dengan 2FA/OTP.
   - **Opsi Sandbox (`MIDTRANS_IRIS_AUTO_APPROVE=true`)**: Jika `MIDTRANS_IRIS_APPROVER_KEY` tersedia, `irisApproverClient.approvePayouts({ reference_nos: [irisReferenceNo] })` dipanggil otomatis dan status menjadi `processed`. Jika approver key kosong, sistem mencatat warning dan membiarkan payout di status `queued`.
3. **Event `payout.queued`**: `PaymentService` memancarkan `payout.queued` membawa `withdrawalId` dan `irisReferenceNo`. `WithdrawalService` menyimpan `Withdrawal.referenceNumber = irisReferenceNo` agar saat webhook IRIS masuk membawa `reference_no`, sistem dapat mencocokkannya kembali ke record penarikan yang tepat.

### 3.4 Verifikasi Webhook IRIS Raw-Body SHA-512 (`POST /api/v1/payments/webhook/iris`)

1. **Reachability Probe**: `GET /api/v1/payments/webhook/iris` (`@SkipRateLimit()`) mengembalikan `200 OK` `{ status: 'ok', provider: 'midtrans-iris' }`.
2. **Resolusi Header Signature** (berurutan): `iris-signature` → `signature-key` → `x-iris-signature`.
3. **Resolusi Webhook Secret** (berurutan): `MIDTRANS_IRIS_MERCHANT_KEY` → `MIDTRANS_IRIS_WEBHOOK_SECRET` → `MIDTRANS_IRIS_CREATOR_KEY` / `MIDTRANS_IRIS_SERVER_KEY`.
4. **Rumus Verifikasi Kriptografi (Bukan HMAC!)**:

```text
expectedSignature = SHA512(rawBodyString + webhookSecret)
```

Perbandingan dilakukan dengan `crypto.timingSafeEqual` setelah memastikan panjang buffer UTF-8 sama. Jika gagal → `401 UNAUTHORIZED` (`Invalid Iris Signature`).

5. **Pemetaan Status Webhook IRIS (`handleIrisWebhookCallback`)**:
   - `completed` | `done` | `successful` → emit `payout.completed` (`status: 'COMPLETED'`, `transactionId: callbackData.reference_no || referenceNo`).
   - `failed` | `rejected` → emit `payout.failed` (`status: 'FAILED'`, `reason: error_message || reject_reason || error_code || 'Transfer failed at Midtrans IRIS'`).
   - `queued` | `processed` → log intermediate, return `200 OK` `{ success: true, referenceNo, status }`.
   - Tanpa `reference_no` maupun `alias_name` → log warning, return `200 OK` `{ success: false }`.

> [!WARNING] Implementation Note
> Perhatikan 4 catatan implementasi aktual berikut pada jalur IRIS:
>
> 1. **Volatile `setTimeout(1500ms)` di Mode `simulation`**: Pada `PaymentService.handlePayoutInitiation()` baris 478–493, simulasi menggunakan `setTimeout(..., 1500)` in-memory. Apabila proses Node.js di-restart dalam jeda 1.5 detik tersebut, event `payout.completed` / `payout.failed` hilang dan `Withdrawal` di `larisin_vendors` tertinggal pada status `PROCESSING`. Mode ini khusus pengujian lokal/QA dan diblokir otomatis di produksi.
> 2. **Bypass Signature pada `NODE_ENV === 'test'`**: Pada `PaymentController.handleIrisWebhook()` baris 193 (`if (!isValid && process.env.NODE_ENV !== 'test')`), penolakan `401` dilewati ketika `NODE_ENV === 'test'`. **WAJIB** memastikan environment staging dan production tidak pernah dijalankan dengan `NODE_ENV=test`.
> 3. **Fallback `JSON.stringify` Jika `request.rawBody` Kosong**: Apabila konfigurasi HTTP adapter tidak menyediakan `rawBody`, `verifyIrisWebhookSignature()` jatuh ke `JSON.stringify(payload ?? {})` yang sensitif terhadap perubahan spasi atau urutan properti JSON. Di monolith ini, Fastify sudah mengaktifkan `{ rawBody: true }`.
> 4. **Stateless di `larisin_payments`**: `PaymentModule` tidak menyimpan tabel `Payout` di PostgreSQL `larisin_payments`; seluruh persistensi dan ledger penarikan berada di `larisin_vendors` (`VendorModule`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status / Event | Dampak / Rollback |
|---|---|---|---|
| `MIDTRANS_ENV=production` tetapi `MIDTRANS_IRIS_MODE=simulation` | Fail-Closed aktif sejak startup; `handlePayoutInitiation` memblokir panggilan | Emit `payout.failed` | `WithdrawalService` ubah status ke `REJECTED` dan kembalikan `frozenBalance` ke `balance` |
| `MIDTRANS_IRIS_CREATOR_KEY` diisi Snap key (`SB-Mid-server-*` / `Mid-server-*`) | Ditolak `looksLikeSnapKey()` (Fail-Closed) | Emit `payout.failed` | Saldo vendor aman dan otomatis dikembalikan |
| `netAmount > grossAmount` atau `netAmount <= 0` | Ditolak Anti-Over-Disbursement Guard di `createPayout()` | Emit `payout.failed` | Tidak memanggil IRIS API; saldo vendor dikembalikan |
| Error komunikasi / penolakan dari API Midtrans IRIS saat `createPayouts` | Ditangkap `catch` di `handlePayoutInitiation`, ekstrak pesan `error.ApiResponse.error_message` | Emit `payout.failed` | `WithdrawalService` mengembalikan `frozenBalance` ke `balance` + tulis `WalletTransaction(CREDIT)` |
| Webhook IRIS datang tanpa header signature atau signature tidak cocok | Ditolak `timingSafeEqual` (kecuali `NODE_ENV === 'test'`) | `401 UNAUTHORIZED` | Tidak memancarkan `payout.completed` / `payout.failed` |
| Webhook IRIS datang tanpa `reference_no` dan tanpa `alias_name` | Log warning dan berhenti lebih awal | `200 OK` (`{ success: false }`) | Tidak ada perubahan state |
| Webhook IRIS `completed` / `failed` terkirim berulang (retry) | `PaymentService` memancarkan event lagi, namun `WithdrawalService` hanya memproses status `PROCESSING` | `200 OK` | Idempotent di `VendorModule`; tidak ada double kredit/debit wallet |
| `MIDTRANS_IRIS_AUTO_APPROVE=true` tetapi `MIDTRANS_IRIS_APPROVER_KEY` kosong | Payout tetap dibuat di IRIS (`queued`) + log warning | Emit `payout.queued` (`autoApproved: false`) | Finance perlu menyetujui manual di IRIS Portal |

---

## 5. Concurrency & Race Conditions

- **Webhook IRIS Duplikat / Retry**: `WithdrawalService.handlePayoutCompleted()` dan `handlePayoutFailed()` mencari record dengan syarat `status: WithdrawalStatus.PROCESSING` dan `OR: [{ id: referenceNo }, { referenceNumber: referenceNo }]`. Setelah webhook pertama memfinalisasi status ke `SUCCESS` atau `REJECTED`, webhook duplikat tidak akan menemukan baris berstatus `PROCESSING` dan berakhir aman dengan log warning.
- **Race antara `payout.queued` dan Webhook Cepat IRIS**: Jika `MIDTRANS_IRIS_AUTO_APPROVE=true` (di Sandbox) dan webhook IRIS tiba lebih cepat daripada penyelesaian `handlePayoutQueued` di `VendorModule`, query `OR: [{ id: referenceNo }, { referenceNumber: referenceNo }]` berpotensi belum menemukan `irisReferenceNo` pada percobaan pertama — namun Midtrans IRIS otomatis melakukan retry webhook berjangka sampai menerima finalisasi.

---

## 6. Observability, Audit & Domain Events

### 6.1 Domain Events Bridge (`VendorModule` dan `PaymentModule`)

| Event Name | Arah | Payload Utama | Fungsi |
|---|---|---|---|
| `payout.initiate` | `VendorModule` → `PaymentModule` | `withdrawalId`, `referenceNo`, `grossAmount`, `disbursementFee`, `netAmount`, `bankCode`, `bankAccountNumber`, `bankAccountName` | Memicu pembuatan payout ke Midtrans IRIS |
| `payout.queued` | `PaymentModule` → `VendorModule` | `withdrawalId`, `referenceNo`, `irisReferenceNo`, `status`, `autoApproved`, `mode` | Menyimpan `referenceNumber` IRIS ke baris `Withdrawal` |
| `payout.completed` | `PaymentModule` → `VendorModule` | `referenceNo`, `status: 'COMPLETED'`, `transactionId` | Finalisasi `Withdrawal` → `SUCCESS` & potong `frozenBalance` |
| `payout.failed` | `PaymentModule` → `VendorModule` | `referenceNo`, `status: 'FAILED'`, `reason` | Rollback `Withdrawal` → `REJECTED` & kembalikan saldo ke `balance` |

### 6.2 Contoh Verifikasi Signature Webhook IRIS Lokal (PowerShell)

```powershell
$secret = "sandbox-iris-merchant-key"
$rawBody = '{"reference_no":"p1234567890","status":"completed","amount":"95000.00"}'
$sha512 = [System.Security.Cryptography.SHA512]::Create()
$bytes = [System.Text.Encoding]::UTF8.GetBytes("$rawBody$secret")
$sig = ($sha512.ComputeHash($bytes) | ForEach-Object { $_.ToString("x2") }) -join ""

Invoke-RestMethod -Uri "http://localhost:8010/api/v1/payments/webhook/iris" `
  -Method Post `
  -Headers @{ "iris-signature" = $sig } `
  -ContentType "application/json" `
  -Body $rawBody
```

### 6.3 Sinyal Monitoring Produksi

- Alert kritikal startup jika muncul log `[Midtrans IRIS] FAIL-CLOSED MISCONFIGURATION`.
- Pantau log `[IRIS FAIL-CLOSED] Blocking payout` dan `Failed to initiate payout` sebagai indikator gangguan kredensial atau saldo deposit IRIS habis.
- Pantau rasio `401 Invalid Iris Signature` pada `POST /api/v1/payments/webhook/iris` untuk mendeteksi ketidakcocokan `MIDTRANS_IRIS_MERCHANT_KEY` atau percobaan pemalsuan webhook.

---

## 7. Referensi Silang

- Alur penarikan dana & ledger escrow di `VendorModule`: [Withdrawals & IRIS Payout](../../vendor-module/20-business-flows/withdrawals-and-iris-payout.md) dan [Wallet Ledger & Escrow Settlement](../../vendor-module/20-business-flows/wallet-ledger-and-escrow-settlement.md)
- Perbandingan biaya IRIS vs biaya refund: [Closed-Loop Refund & Alokasi Biaya](./closed-loop-refund-and-cost-allocation.md)
- Kontrak API & konfigurasi env: [API Reference](../30-api-reference/README.md) dan [Error Codes](../30-api-reference/error-codes.md)
