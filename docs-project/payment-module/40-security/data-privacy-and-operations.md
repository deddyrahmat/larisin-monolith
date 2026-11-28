---
title: Privasi Data (UU PDP), Observabilitas & Runbook Operasional Payment
module: payment-module
doc_type: operations
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/payment/schema.prisma
  - src/modules/payment/repository/payment-prisma.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/core/database/database-pool.helper.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - .env.example
---

# Privasi Data (UU PDP), Observabilitas & Runbook Operasional Payment

Dokumen ini mencakup tiga pilar operasional produksi untuk `PaymentModule`:

1. Kepatuhan **UU Pelindungan Data Pribadi (UU No. 27 Tahun 2022)**, klasifikasi PII/PCI-DSS, dan kebijakan redaksi rahasia kredensial Midtrans.
2. Arsitektur **Observabilitas, Connection Pooling, SLI/SLO, dan Alerting**.
3. **4 Runbook Operasional Produksi** langkah demi langkah untuk insiden pembayaran, payout IRIS, refund gagal, dan rotasi kredensial tanpa *downtime*.

## 1. Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII

Larisin menggunakan integrasi **Midtrans Snap (Hosted Payment Page)** sehingga nomor kartu penuh (*PAN*), CVV/CVC, dan PIN perbankan **tidak pernah menyentuh server Larisin** (mengurangi cakupan PCI-DSS ke SAQ-A). Meskipun demikian, `larisin_payments` menyimpan data finansial dan pengenal pribadi (*PII*) yang tunduk pada UU PDP serta kewajiban retensi catatan keuangan/perpajakan (minimal 5–10 tahun sesuai UU KUP / peraturan perbankan).

### 1.1 Matriks Klasifikasi Data di `larisin_payments`

| Model / Kolom | Klasifikasi | Contoh Nilai | Dasar Pemrosesan (UU PDP) | Retensi & Kebijakan Penanganan |
| --- | --- | --- | --- | --- |
| `Payment.userId` | PII (Pengenal Tidak Langsung) | `usr_buyer_001` | Pelaksanaan perjanjian transaksi (Pasal 20 ayat 2b) | Dipertahankan selama kewajiban audit finansial (tidak boleh di-hard-delete saat transaksi sudah terjadi; gunakan anonimisasi akun di `larisin_users`) |
| `Payment.orderId` | Data Transaksi | `p_ord_cm4abc...` | Pelaksanaan perjanjian & rekonsiliasi | Imutabel; indeks unik |
| `Payment.amount` & `Refund.amount` | Data Finansial Spesifik | `250000` | Kewajiban hukum & akuntansi | Hanya dapat dibaca pemilik transaksi atau admin dengan `payment:read` |
| `Payment.vaNumber` | PII Finansial | `12345987654321` | Pelaksanaan pembayaran Virtual Account | Hanya tampil ke pemilik order & admin `payment:read`; tidak boleh diekspos ke log publik |
| `Payment.maskedCard` & `Payment.cardType` | Data Kartu Termasking (Non-PAN) | `481111-1114`, `credit` | Rekonsiliasi & investigasi chargeback | Aman menurut PCI-DSS (6 digit awal + 4 digit akhir); tetap dibatasi akses RBAC |
| `Payment.transactionToken` | Token Sesi Snap | `snap_tok_...` | Sesi pembayaran aktif | Berlaku sementara hingga `expiresAt` (default 1440 menit); jangan dicatat di log stdout |
| `PaymentLog.rawData` (`Json`) | **Audit Payload Mentah (Berpotensi Memuat PII & Detail Gateway)** | JSON webhook Midtrans / metadata admin (`email`, `id`) | Pembuktian hukum, anti-fraud & audit | **Lihat Peringatan di bawah!** Wajib dibatasi hanya untuk admin berizin `payment:read` dan tidak boleh dikirim ke analitik pihak ketiga |
| `Refund.reason` | Teks Bebas (Potensi PII Tidak Terstruktur) | `[DUPLICATE_PAYMENT] Refund pesanan #...` | Audit layanan pelanggan & keuangan | Hindari menuliskan nomor KTP/rekening mentah di kolom alasan refund |

> [!WARNING] Implementation Note — `PaymentLog.rawData` Menyimpan JSON Mentah Midtrans
> Di `PaymentReconciliationService` (L123, L244), `PaymentAdminService` (L255–L259), dan `PaymentRefundService` (L229–L235), kolom `PaymentLog.rawData` menyimpan **objek JSON mentah** dari webhook/status Midtrans (termasuk `signature_key`, `va_numbers`, `masked_card`, `bank`, `approval_code`, maupun objek `{ id, email }` admin pelaku).
>
> Oleh karena itu:
>
> - **Jangan pernah** mengekspos `PaymentLog.rawData` ke endpoint publik atau log agregator tanpa sanitasi.
> - Saat ini `GET /api/v1/payments/:orderId` dan `GET /api/v1/payments` mengembalikan relasi `logs` (`include: { logs: true }`) kepada pemilik transaksi. Pastikan fitur ekspor atau *logging* baru selalu membuang field sensitif seperti `signature_key` dan detail internal admin.
> - Untuk pemenuhan hak penghapusan data (*Right to Erasure* UU PDP), catatan transaksi finansial **dikecualikan dari penghapusan fisik** selama masih berada dalam masa retensi wajib akuntansi/pajak (Pasal 15 & Pasal 50 UU PDP), namun profil pengguna di `UserModule` dapat dianonimisasi sehingga `userId` tidak lagi terhubung ke identitas langsung.

### 1.2 Kebijakan Redaksi Rahasia Kredensial (Secret Hygiene)

Kredensial berikut bersifat **SANGAT RAHASIA** (*Tier-0 Financial Secrets*) dan **dilarang keras** masuk ke Git, log aplikasi, response error HTTP, maupun pesan Slack/tiket:

| Environment Variable | Fungsi Kriptografis / Finansial | Dampak Jika Bocor |
| --- | --- | --- |
| `MIDTRANS_SERVER_KEY` | Autentikasi Snap/Core API + Kunci penandatangan SHA-512 Pay-In Webhook | Penyerang dapat memalsukan webhook `settlement` untuk melunasi pesanan fiktif tanpa membayar, atau memicu refund ke Midtrans |
| `MIDTRANS_IRIS_CREATOR_KEY` (alias `MIDTRANS_IRIS_SERVER_KEY`) | Membuat permintaan transfer keluar (*payout*) melalui Midtrans IRIS | Penyerang dapat mengajukan antrean payout fiktif ke rekening pribadinya |
| `MIDTRANS_IRIS_APPROVER_KEY` | Menyetujui payout secara terprogram jika `MIDTRANS_IRIS_AUTO_APPROVE=true` | **Risiko Pengurasan Dana Seketika** — jika bocor bersamaan dengan Creator Key, saldo deposit IRIS dapat ditransfer keluar tanpa persetujuan manusia |
| `MIDTRANS_IRIS_MERCHANT_KEY` (alias `MIDTRANS_IRIS_WEBHOOK_SECRET`) | Kunci penandatangan SHA-512 IRIS Webhook (`iris-signature`) | Penyerang dapat memalsukan webhook `payout.failed` untuk memicu auto-refund saldo dompet vendor berulang kali |
| `PAYMENT_DATABASE_URL` | Koneksi PostgreSQL `larisin_payments` | Akses langsung ke seluruh riwayat transaksi, `PaymentLog`, dan manipulasi status pembayaran |

> [!CAUTION] Aturan Keras Produksi
> Di lingkungan Production (`MIDTRANS_ENV=production`), **WAJIB** mengatur `MIDTRANS_IRIS_AUTO_APPROVE=false` dan membiarkan `MIDTRANS_IRIS_APPROVER_KEY` **kosong**. Seluruh pencairan dana penjual harus melalui mekanisme *Dual-Control Maker-Checker* + OTP oleh tim Finance di Portal Midtrans IRIS.

## 2. Observabilitas, Connection Pooling & SLI/SLO

### 2.1 Konfigurasi Database Pool & Slow Query (`PaymentPrismaService`)

Diverifikasi dari `src/modules/payment/repository/payment-prisma.service.ts`, `src/core/database/database-pool.helper.ts`, dan `.env.example`:

- **Database Terisolasi**: `PAYMENT_DATABASE_URL` (`larisin_payments?schema=public`) memakai pool `pg.Pool` terpisah dari modul lain melalui `@prisma/adapter-pg`.
- **Sizing Pool Asimetris**:
  - `DB_POOL_MAX_PAYMENT=3` (default fallback `3` di `PaymentPrismaService` L22).
  - `DB_POOL_MIN_DEFAULT=1` (warm standby connection untuk memangkas latensi TCP/TLS ~200ms).
  - `DB_POOL_IDLE_TIMEOUT_MS=30000` (30 detik) dan `DB_POOL_CONNECTION_TIMEOUT_MS=5000` (5 detik).
- **Deteksi Slow Query**:
  - `attachQueryPerformanceLogger(this, { moduleName: 'Payment' })` membaca `DB_SLOW_QUERY_THRESHOLD_MS=150` (ms). Query SQL yang melebihi 150ms dicatat ke log sebagai peringatan performa.
  - Di sinilah mengapa `PaymentRefundService` memisahkan panggilan HTTP Midtrans di **Phase 2 (luar transaksi DB)** — menahan 1 koneksi pool selama 3–5 detik saat menunggu Midtrans dengan `DB_POOL_MAX_PAYMENT=3` dapat melumpuhkan seluruh checkout!

### 2.2 Tracing & Telemetry HTTP (`ResponseInterceptor`)

Setiap respons HTTP dari `PaymentModule` otomatis dilengkapi metadata telemetri oleh `ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts`):

- **Response Headers**:
  - `x-trace-id`: Korelasi *end-to-end* (meneruskan header `x-trace-id` dari klien/proxy atau `request.id` Fastify).
  - `x-response-time`: Durasi eksekusi request dalam milidetik (`12ms`).
  - `Retry-After` & `X-RateLimit-*`: Ditambahkan oleh `ApiRateLimitGuard` / `GlobalExceptionFilter`.
- **Body Metadata**: `meta.requestId`, `meta.durationMs`, `meta.timestamp`, `meta.path`.
- **Slow HTTP Request Log**: Request dengan durasi `>= 1000ms` otomatis mencetak `[SLOW REQUEST] <METHOD> <URL> <durationMs>ms (TraceID: <id>)`.

> [!NOTE] Tidak Ada Cron Scheduler di `PaymentModule`
> Per `2026-11-24`, `PaymentModule` memiliki **0 `@Cron` scheduler**. Pembaruan status pembayaran bergantung pada: (1) Webhook Midtrans, (2) *Active Reconciliation* saat klien memanggil `GET /api/v1/payments/:orderId/status`, dan (3) *Admin Manual Reconcile* (`POST /api/v1/admin/payments/:orderId/reconcile`). Kedaluwarsa pesanan belum dibayar dikelola oleh `OrderModule`.

### 2.3 Target SLI/SLO & Matriks Alerting Produksi

| Indikator / Sinyal Log & DB | Target SLO | Kondisi Pemicu Alert | Tingkat | Tindakan Awal On-Call |
| --- | --- | --- | :---: | --- |
| Ketersediaan Webhook Pay-In (`POST /api/v1/payments/webhook`) | `>= 99.95%` sukses (`200 OK`) | Error `5xx` > 1% selama 3 menit, atau 0 webhook masuk saat jam sibuk | **SEV-1** | Cek konektivitas DB pool (`larisin_payments`), DNS/TLS reverse proxy, dan status Midtrans Status Page |
| Latensi `POST /api/v1/payments/charge` (p95) | `< 1.500 ms` | p95 `durationMs > 3000ms` selama 5 menit | **SEV-2** | Cek latensi Midtrans Snap API, kesiapan Redis idempotency, dan `[SLOW REQUEST]` |
| `PaymentLog.status = 'amount_mismatch_alert'` | `0` kejadian | `>= 1` kejadian kapan pun | **SEV-1 (Security)** | Investigasi indikasi *tampering* nominal atau bug pembulatan `OrderModule` vs Midtrans |
| Log `[Security Alert] Invalid Midtrans webhook signature` | `< 5 / jam` | Lonjakan `> 20 / 5 menit` | **SEV-2 (Security)** | Cek apakah ada rotasi `MIDTRANS_SERVER_KEY` yang belum sinkron atau serangan *spoofing* |
| Log `[FDS Challenge] Order ... held as PENDING` | `< 1%` transaksi CC | `>= 1` transaksi tertahan > 1 jam | **SEV-3 (Risk Ops)** | Eskalasi ke tim Risk/Finance untuk meninjau & Approve/Deny di Midtrans MAP |
| Event `payout.failed` / `[IRIS FAIL-CLOSED]` | `< 0.5%` payout | `>= 1` `[IRIS FAIL-CLOSED]` atau spike `payout.failed >= 3` dalam 15 menit | **SEV-1 / SEV-2** | Jalankan **Runbook B** (cek saldo deposit IRIS, env `MIDTRANS_IRIS_*`, dan status refund wallet vendor) |
| `PaymentLog.rawData->>'directRefundSucceeded' = 'false'` | `0` kejadian | `>= 1` kejadian pada metode direct refund (`credit_card`, `gopay`, `qris`, `shopeepay`) | **SEV-1 (Finance)** | Jalankan **Runbook C** segera untuk mencegah kehilangan dana pembeli |

## 3. Production Runbooks (SOP Penanganan Insiden)

### Runbook A: Webhook Midtrans Terlewat (Pembeli Sudah Bayar, Status Masih `PENDING`)

**Gejala**: Pembeli melampirkan bukti transfer/QRIS/VA sukses, tetapi status di aplikasi dan database `larisin_payments` masih `PENDING` (misal karena gangguan jaringan sementara saat Midtrans mengirim webhook).

**Langkah Penyelesaian (Zero-Trust — Tanpa Akses Tulis SQL Langsung)**:

1. **Verifikasi Live ke Midtrans via Admin Inquire Endpoint** (membutuhkan JWT Admin dengan `payment:read`):

```bash
curl -s -X GET "https://api-larisin.projectsdeddy.my.id/api/v1/admin/payments/ORDER_ID_HERE/inquire" \
  -H "Authorization: Bearer $ADMIN_JWT" | jq '.data.matchStatus'
```

2. **Evaluasi `matchStatus` dari respons**:
   - Jika `recommendedAction === "SETTLE_AS_PAID"` (`isSettlement: true`, `amountMatch: true`, `fraudChallenge: false`) → lanjut ke Langkah 3.
   - Jika `recommendedAction === "REVIEW_FDS_CHALLENGE"` → **STOP!** Jangan rekonsiliasi. Eskalasi ke tim Risk untuk meninjau transaksi kartu kredit di Midtrans MAP.
   - Jika `amountMatch === false` → **STOP!** Escalate ke Finance & Engineering (potensi *underpayment* / *tampering*).
   - Jika `gatewayStatus.transaction_status === "pending"` atau `"expire"` → dana memang belum masuk di Midtrans; minta pembeli cek mutasi bank.
3. **Eksekusi Rekonsiliasi Zero-Trust** (membutuhkan JWT Admin dengan `payment:refund` + catatan audit minimal 5 karakter):

```bash
curl -s -X POST "https://api-larisin.projectsdeddy.my.id/api/v1/admin/payments/ORDER_ID_HERE/reconcile" \
  -H "Authorization: Bearer $ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "notes": "Tiket CS #4821: Webhook Midtrans tertunda, terverifikasi settlement via live inquire"
  }' | jq
```

4. **Verifikasi Dampak Hilir**:
   - Pastikan `Payment.status` berubah menjadi `PAID` dan terdapat baris baru di `PaymentLog` dengan `status = 'reconciled_by_admin'`.
   - Pastikan `ParentOrder` & `SubOrder` di `OrderModule` otomatis berpindah ke `PAID` (didorong oleh event `payment.success`).

---

### Runbook B: Payout IRIS Tertahan di Maker-Checker atau Gagal (`payout.queued` / `payout.failed`)

**Gejala**: Vendor melaporkan status pencairan dana (*withdrawal*) tertahan lama di `PROCESSING`/`QUEUED`, atau tiba-tiba kembali menjadi `FAILED`.

**Langkah Diagnosis & Pemulihan**:

1. **Periksa Log Aplikasi untuk `referenceNo` Penarikan**:
   - Cari log `[IRIS PRODUCTION] Payout queued ref=<ref>, irisRef=<irisRef>, status=queued, autoApproved=false`.
   - Cari log `[IRIS FAIL-CLOSED]` atau `[Midtrans IRIS] Failed to create payout`.
2. **Skenario 1 — Tertahan di `queued` (Normal pada Production Dual-Control)**:
   - Di Production, `MIDTRANS_IRIS_AUTO_APPROVE=false` memang sengaja menahan payout di status `queued`.
   - Hubungi tim Finance untuk login ke **Midtrans IRIS Portal → Payouts → Queued**, cocokkan `irisRef` + nama bank + nominal bersih (`netAmount`), lalu klik **Approve** dengan OTP.
   - Setelah bank memproses transfer, Midtrans IRIS akan mengirim webhook `completed` ke `POST /api/v1/payments/webhook/iris` yang otomatis memancarkan `payout.completed` ke `VendorModule`.
3. **Skenario 2 — Gagal karena `[IRIS FAIL-CLOSED]` (Salah Konfigurasi Env)**:
   - Cek variabel env produksi: pastikan `MIDTRANS_ENV=production`, `MIDTRANS_IRIS_MODE=production`, dan `MIDTRANS_IRIS_CREATOR_KEY` diawali `IRIS-merchant-*` (bukan `Mid-server-*`).
   - Karena `handlePayoutInitiation()` sudah memancarkan `payout.failed`, verifikasi di `VendorModule` bahwa saldo dompet vendor telah otomatis dikembalikan (*refund ledger entry*). Setelah env diperbaiki dan service di-restart, vendor dapat mengajukan ulang penarikan.
4. **Skenario 3 — Gagal dari Bank / IRIS (`payout.failed` via Webhook)**:
   - Periksa alasan kegagalan (`error_message` / `reject_reason` di log `[IRIS Webhook] Payout failed`): umumnya nomor rekening salah, rekening tutup, atau saldo deposit IRIS Larisin tidak mencukupi.
   - Jika penyebabnya **saldo deposit IRIS habis**: top-up deposit IRIS terlebih dahulu sebelum meminta vendor mengajukan ulang penarikan.
   - Untuk alur kompensasi ledger di sisi vendor, lihat [ADR-0003 Four-Layer Withdrawal Engine & IRIS Delegation](../../vendor-module/90-decisions/ADR-0003-four-layer-withdrawal-engine-and-iris-delegation.md).

---

### Runbook C: Investigasi Direct Refund Gagal (`directRefundSucceeded: false`) & Stuck `PENDING` Refund

**Latar Belakang Kritis**: Berdasarkan implementasi aktual `PaymentRefundService.executeClosedLoopRefund()` (L197–L247), jika panggilan `midtransService.refundTransaction()` melempar error, aplikasi **tetap menandai `Refund.status = 'PROCESSED'`** dan mencatat `"directRefundSucceeded": false` di `PaymentLog.rawData`. Selain itu, jika proses Node.js crash tepat di Phase 2 (saat memanggil Midtrans), baris `Refund` dapat tertinggal dalam status `PENDING` dan menahan kuota refund.

**Langkah Investigasi Harian / Insiden**:

1. **Query Audit Direct Refund Gagal di `larisin_payments` (Read-Only)**:

```sql
SELECT
  pl.id AS log_id,
  p."orderId",
  p."paymentMethod",
  p."transactionId",
  pl.status AS log_status,
  pl."rawData"->>'refundId' AS refund_id,
  pl."rawData"->>'refundKey' AS refund_key,
  pl."rawData"->>'amount' AS refund_amount,
  pl."rawData"->>'directRefundSucceeded' AS direct_refund_ok,
  pl."createdAt"
FROM "PaymentLog" pl
JOIN "Payment" p ON p.id = pl."paymentId"
WHERE pl.status IN ('refund_processed', 'refund_processed_by_admin', 'auto_refund_processed')
  AND p."paymentMethod" IN ('credit_card', 'gopay', 'qris', 'shopeepay')
  AND (pl."rawData"->>'directRefundSucceeded') = 'false'
ORDER BY pl."createdAt" DESC
LIMIT 50;
```

2. **Query Refund yang Terjebak di `PENDING` (> 15 Menit)**:

```sql
SELECT r.id, r."paymentId", p."orderId", r.amount, r.status, r."transactionId", r."createdAt"
FROM "Refund" r
LEFT JOIN "Payment" p ON p.id = r."paymentId"
WHERE r.status = 'PENDING'
  AND r."createdAt" < NOW() - INTERVAL '15 minutes'
ORDER BY r."createdAt" ASC;
```

3. **Tindakan Pemulihan Bersama Tim Finance**:
   - Cek status transaksi `transactionId` tersebut di **Midtrans MAP Dashboard → Transactions → Refunds** menggunakan `refund_key`.
   - **Jika di Midtrans belum ada refund**: eksekusi refund manual di Midtrans MAP (untuk CC/GoPay/QRIS/ShopeePay) atau jadwalkan transfer balik manual oleh tim Finance (untuk VA/Bank Transfer atau jika jendela direct refund Midtrans sudah kedaluwarsa), lalu catat nomor referensi transfer pada tiket insiden.
   - **Jika refund tertahan di `PENDING` dan terkonfirmasi TIDAK masuk ke Midtrans**: ubah status `Refund` menjadi `FAILED` melalui prosedur *change-request* DBA agar kuota refund pembeli terbuka kembali, lalu ulangi proses refund dari Admin Panel.

---

### Runbook D: Rotasi Kredensial Midtrans Snap & IRIS tanpa Downtime

**Kapan Dilakukan**: Rotasi terjadwal berkala (setiap 90–180 hari) atau rotasi darurat pasca indikasi kebocoran kredensial.

**Prosedur Aman**:

1. **Koordinasi Waktu & Persiapan**:
   - Lakukan pada jam trafik rendah (misal 01:00–03:00 WIB) dan informasikan tim Finance agar menunda persetujuan batch payout IRIS selama 15 menit.
   - Pastikan Anda memiliki akses **Owner/Admin** di Midtrans MAP (Snap) dan Midtrans IRIS Portal, serta akses Secret Manager produksi.
2. **Rotasi Kredensial Pay-In (`MIDTRANS_SERVER_KEY` & `MIDTRANS_CLIENT_KEY`)**:
   - Generate/ambil pasangan kunci baru di Midtrans MAP (**Settings → Access Keys**).
   - Perbarui secret `MIDTRANS_SERVER_KEY` dan `MIDTRANS_CLIENT_KEY` di Secret Manager backend **serta** `NEXT_PUBLIC_MIDTRANS_CLIENT_KEY` (jika digunakan Snap.js di frontend).
   - Lakukan *rolling restart* `larisin-monolith` sehingga instance baru memuat kunci baru di konstruktor `MidtransService`.
   - Verifikasi langsung dengan tombol **Test Notification** di Midtrans MAP (`order_id: payment_notif_test_*`) dan pastikan log aplikasi mencetak:
     `[Midtrans Test Webhook] Verified synthetic probe payment_notif_test_... with matching signature.`
3. **Rotasi Kredensial IRIS (`MIDTRANS_IRIS_CREATOR_KEY` & `MIDTRANS_IRIS_MERCHANT_KEY`)**:
   - Perbarui API Key Creator & Merchant Key di Portal IRIS (**Settings → API Keys**).
   - Perbarui `MIDTRANS_IRIS_CREATOR_KEY` dan `MIDTRANS_IRIS_MERCHANT_KEY` di Secret Manager. Pastikan `MIDTRANS_IRIS_MODE=production` dan `MIDTRANS_IRIS_AUTO_APPROVE=false`.
   - Lakukan *rolling restart* dan verifikasi log startup `MidtransService.onModuleInit()`:
     - Wajib muncul: `[Midtrans IRIS] Initialized in mode=production (isProduction=true, autoApprove=false, hasCreatorKey=true, hasApproverKey=false, hasWebhookSecret=true)`.
     - Wajib **TIDAK** muncul log `[Midtrans IRIS] FAIL-CLOSED MISCONFIGURATION`.
4. **Rekonsiliasi Webhook Selama Jendela Transisi**:
   - Jika ada 1–2 webhook Pay-In yang sempat ditolak `400 Invalid signature` tepat di detik pergantian kunci, gunakan menu **Retry Notification** di Midtrans MAP atau jalankan **Runbook A** untuk menyinkronkannya.

## 4. Referensi Terkait

- [Kontrol Keamanan & Defense-in-Depth Payment](./security-controls.md)
- [Katalog Permission & RBAC Payment](./permission-catalog.md)
- [Setup Lokal & Konfigurasi 3 Skenario Midtrans](../50-guides/local-setup-and-configuration.md)
- [Alur Pembatalan & Closed-Loop Refund (Order Module)](../../order-module/20-business-flows/cancellation-and-closed-loop-refund.md)
