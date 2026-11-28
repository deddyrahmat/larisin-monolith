---
title: Privasi Data (UU PDP), Observabilitas & Production Runbooks
module: vendor-module
doc_type: operations
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/vendor/schema.prisma
  - src/modules/vendor/repository/vendor-prisma.service.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/vendor-media.controller.ts
  - .env.example
---

# Privasi Data (UU PDP), Observabilitas & Production Runbooks

Dokumen ini menjadi panduan operasional bagi Backend Engineer, SRE, dan Tim Compliance dalam menjaga kepatuhan privasi data penjual terhadap **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, memantau kesehatan layanan (`larisin_vendors` + Redis + Midtrans IRIS), serta mengeksekusi **4 Production Runbooks** saat terjadi insiden finansial atau operasional.

## 1. Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII Vendor

`VendorModule` memproses data pribadi umum sekaligus **data pribadi bersifat spesifik/sensitif** (identitas kependudukan KTP, perpajakan NPWP, dan data keuangan rekening bank). Setiap entitas data diklasifikasikan dan dilindungi sebagai berikut:

| Kategori Data | Lokasi Penyimpanan (`schema.prisma` / Storage) | Klasifikasi UU PDP | Kontrol Perlindungan Aktual | Kebijakan Retensi |
| --- | --- | --- | --- | --- |
| **Dokumen KTP & NPWP** | `shops.documentKtpUrl`, `shops.documentNpwpUrl` + objek di File Gateway / MinIO (`vendors/pending/:userId/{ktp,npwp}` atau `vendors/:shopId/{ktp,npwp}`) | Data Pribadi Spesifik (Identitas & Perpajakan) | Validasi magic-bytes + ukuran maks 5 MB; tidak pernah diekspos di `ShopPresenter.toPublicShop()` maupun `toOwnerShopSummary()`; setiap unggahan menulis log audit `[PII_MEDIA_UPLOAD]` | Disimpan selama akun toko aktif + kewajiban audit regulasi perpajakan/fintech |
| **Nomor Rekening Bank & Nama Pemilik Rekening** | `shop_bank_accounts.bankAccountNumber`, `withdrawals.bankAccountNumber`, (legacy `shops.bankAccountNumber`) | Data Keuangan Pribadi | Di-masking menjadi `***XXXX` pada `BankAccountService.getBankAccounts()` dan `••••XXXX` pada `ShopPresenter.toOwnerShopSummary()`. Mutasi wajib Step-Up OTP + 48 jam *cooling-off* (production) + `bank_account_change_logs` | Selama toko aktif; catatan `withdrawals` disimpan untuk kepatuhan pembukuan fintech |
| **Jejak Aktivitas Staf (`ShopActivityLog`)** | `shop_activity_logs` (`actorNameSnapshot`, `actorEmailSnapshot`, `ipAddress`, `userAgent`, `traceId`, `changes`) | Data Pribadi Umum & Jejak Audit | Tidak disimpan di MinIO (zero object storage footprint); diekspor on-the-fly ke buffer Excel/CSV (maks 5.000 baris per ekspor, default rentang 30 hari) | **Rolling purge otomatis setiap 180 hari** (dikonfigurasi via `PlatformSettings.shopAuditRetentionDays`) oleh `VendorMaintenanceScheduler` |
| **Token Undangan Staf** | `shop_staff_invitations.tokenHash`, `email`, `name` | Kredensial & Data Kontak | Hanya menyimpan **hash SHA-256** (`tokenHash`) di PostgreSQL, bukan token mentah. Undangan kedaluwarsa otomatis ditandai `EXPIRED` setelah 72 jam oleh `VendorMaintenanceScheduler` | Undangan `PENDING` kedaluwarsa setelah 72 jam |
| **Alamat Fisik & Koordinat Toko** | `shops.address`, `city`, `province`, `postalCode`, `latitude`, `longitude` | Data Lokasi Bisnis | Ditampilkan publik untuk keperluan perhitungan ongkos kirim (*shipping origin*) | Selama toko aktif |

### 1.1 Kebijakan Retensi & Chunked Purge Otomatis

`VendorMaintenanceScheduler` (`src/modules/vendor/service/vendor-maintenance.scheduler.ts`) berjalan setiap hari pukul **02:30** (`@Cron('0 30 2 * * *')`) dengan kunci terdistribusi Redis `lock:vendor:maintenance-scheduler` (TTL `1800` detik / 30 menit):

1. Menandai seluruh `shop_staff_invitations` berstatus `PENDING` yang melewati `expiresAt` menjadi `EXPIRED`.
2. Membaca `retentionDays` dari `PlatformSettings` (default `180` hari).
3. Menghapus `shop_activity_logs` yang lebih tua dari `cutoffDate` secara bertahap (**batch `2000` baris** dengan jeda **`100 ms`** antar batch) agar tidak menyebabkan *table lock* atau lonjakan I/O PostgreSQL.

### 1.2 Kebijakan Log Redaction

Untuk mencegah kebocoran PII ke agregator log (Loki/Datadog/Cloud Logging):

- **Boleh Dicatat**: `shopId`, `userId`, `withdrawalId`, `fileId`, `context`, `traceId`, `referenceNumber` IRIS, status transaksi, dan nominal agregat.
- **Dilarang Dicatat di Log Aplikasi**: OTP 6 digit, `rawToken` undangan staf, isi biner KTP/NPWP, nomor rekening bank utuh dalam log debug, `MIDTRANS_IRIS_CREATOR_KEY`, `MIDTRANS_IRIS_APPROVER_KEY`, `MIDTRANS_IRIS_MERCHANT_KEY`, dan `VENDOR_FILE_GATEWAY_TOKEN`.
- **Pengecualian Terkontrol**: Log `[PII_MEDIA_UPLOAD]` pada `VendorMediaController` sengaja hanya mencatat `context`, `userId`, `shopId`, dan `fileId` (bukan URL pre-signed maupun payload file).

> [!WARNING] Implementation Note — Kebocoran PII pada `AdminBankAccountController` & `WalletTransaction.description`
> 1. `AdminBankAccountController` saat ini belum dilindungi guard dan mengembalikan `bankAccountNumber` secara utuh (unmasked) — lihat prioritas **P0** di [Security Backlog](./security-controls.md#6-security-backlog--implementation-notes-transparansi-celah-kode).
> 2. `WithdrawalService.createWithdrawal()` menuliskan `bankAccountNumber` utuh ke kolom `wallet_transactions.description` (baris 269). Pastikan tim masking deskripsi transaksi jika suatu saat log mutasi dibagikan ke pihak eksternal atau dukungan tingkat 1.

## 2. Observabilitas, Database Pool & Alerting (SLI/SLO)

### 2.1 Konfigurasi Database & Connection Pool (`VendorPrismaService`)

`VendorModule` menggunakan database PostgreSQL terisolasi (`VENDOR_DATABASE_URL`, default `postgresql://postgres:postgres@localhost:5433/larisin_vendors?schema=public`) melalui `@prisma/adapter-pg` dengan parameter berikut (`.env.example` & `src/modules/vendor/repository/vendor-prisma.service.ts`):

| Parameter Env | Default | Fungsi Operasional |
| --- | :---: | --- |
| `VENDOR_DATABASE_URL` | `.../larisin_vendors?schema=public` | String koneksi database khusus domain Vendor |
| `DB_POOL_MAX_VENDOR` | `3` | Batas maksimum koneksi pool `pg` khusus `VendorModule` (menjaga efisiensi memori pada modular monolith) |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` | Waktu idle koneksi sebelum ditutup otomatis (30 detik) |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` | Batas tunggu mendapatkan koneksi dari pool (5 detik) |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` | Ambang batas deteksi *slow query* oleh `attachQueryPerformanceLogger` (log peringatan bila query > 150 ms) |
| `DEBUG_QUERIES` | `false` | Set `true` hanya saat debugging lokal; **dilarang** `true` di production |

### 2.2 Korelasi Request & Tracing

Setiap respons HTTP dari `ResponseInterceptor` dan `GlobalExceptionFilter` menyertakan:

- Header **`x-trace-id`**: ID korelasi untuk melacak request lintas `VendorModule`, `PaymentModule`, dan `NotificationModule` (juga disimpan pada `shop_activity_logs.traceId`).
- Header **`x-response-time`**: Durasi eksekusi request dalam milidetik (`meta.durationMs`).

### 2.3 Target SLI/SLO & Pemicu Alert Operasional

| Sinyal / Metrik | Target SLO / Ambang Alert | Sumber Deteksi di Kode | Tindakan Eskalasi |
| --- | --- | --- | --- |
| **SLA Review Withdrawal Manual** | `PENDING_REVIEW` selesai `< 24 jam`; Alert setiap kelipatan **6 jam** (`6h`, `12h`, `18h`, `24h`) | `WithdrawalCronService.checkSlaWithdrawals()` (`@Cron(CronExpression.EVERY_HOUR)`) mencatat `WARN` dan memancarkan event `admin.withdrawal_sla_reminder` | Eskalasi ke tim Finance Operations untuk meninjau antrean `GET /api/v1/admin/withdrawals?status=PENDING_REVIEW` |
| **Lonjakan `payout.failed`** | `> 3` kegagalan berturut-turut dalam 15 menit atau `> 5%` rasio gagal harian | Log `Withdrawal <id> finalized with status: REJECTED` pada `WithdrawalService.handlePayoutFailed()` | Jalankan **Runbook A**; cek saldo deposit Midtrans IRIS & status gangguan bank tujuan |
| **Kegagalan Sinkronisasi Role Owner (`VENDOR_ROLE_SYNC_FAILED`)** | `0` error dalam 5 menit (Alert P1 bila `>= 1`) | `VendorRoleReconciler.ensureOwnerRole()` gagal memanggil `userContract.assignTenantRole()` (memicu kompensasi hapus shop & wallet pada `registerShop()`, HTTP `503`) | Periksa kesehatan database `larisin_users`, pastikan peran sistem `Vendor Owner` ada di tabel `roles` |
| **Slow Query `larisin_vendors`** | p95 `< 150 ms` | `attachQueryPerformanceLogger` (`DB_SLOW_QUERY_THRESHOLD_MS=150`) | Periksa indeks `shop_activity_logs(shopId, createdAt)` dan durasi lock `SELECT ... FOR UPDATE` pada `seller_wallets` |
| **Kegagalan Maintenance Scheduler** | Sukses 1x/hari pukul 02:30 | Log `Error during vendor maintenance scheduler` atau `already running on another instance` berulang 2 hari berturut-turut | Jalankan **Runbook C** untuk inspeksi kunci Redis `lock:vendor:maintenance-scheduler` |

> [!WARNING] Implementation Note — Event `admin.withdrawal_sla_reminder` Belum Memiliki Listener
> `WithdrawalCronService` memancarkan event `admin.withdrawal_sla_reminder` setiap kelipatan 6 jam untuk penarikan berstatus `PENDING_REVIEW`, tetapi saat ini belum ada subscriber `@OnEvent('admin.withdrawal_sla_reminder')` di `NotificationModule`. Untuk sementara, tim operasional wajib memasang alert log-based pada pesan `has been pending for <N> hours! Sending SLA reminder.` hingga listener email/Slack Finance diimplementasikan.

## 3. Production Runbooks

### Runbook A: Rekonsiliasi Withdrawal Stuck / Kegagalan Midtrans IRIS

**Gejala**: Penarikan dana tertahan di status `PROCESSING` lebih dari 15 menit (mode `sandbox`/`production`) atau penjual melaporkan dana belum masuk rekening padahal saldo sudah berkurang dan masuk ke `frozenBalance`.

**Alur Event Normal**:
`WithdrawalService` emit `payout.initiate` → `PaymentModule` panggil IRIS → emit `payout.queued` (menyimpan `referenceNumber` IRIS) → Webhook `/api/v1/payments/webhook/iris` → emit `payout.completed` (status `SUCCESS`, kurangi `frozenBalance`, tambah `totalWithdrawn`) **ATAU** `payout.failed` (status `REJECTED`, kembalikan 100% `grossAmount` ke `balance` + buat ledger `CREDIT` dengan `referenceId = payout-failed-<withdrawalId>`).

**Langkah Investigasi**:

1. Cari transaksi yang terjebak di `PROCESSING` pada database `larisin_vendors`:

```sql
SELECT
  w.id AS withdrawal_id,
  w."shopId",
  s.name AS shop_name,
  w.amount AS gross_amount,
  w.status,
  w."referenceNumber" AS iris_ref,
  w."bankCode",
  RIGHT(w."bankAccountNumber", 4) AS acct_last4,
  w."createdAt",
  w."updatedAt"
FROM withdrawals w
JOIN shops s ON s.id = w."shopId"
WHERE w.status = 'PROCESSING'
  AND w."updatedAt" < NOW() - INTERVAL '15 minutes'
ORDER BY w."updatedAt" ASC;
```

2. Cek apakah `referenceNumber` (IRIS reference) sudah tersimpan:
   - **Kasus A1 (`iris_ref` IS NULL)**: Event `payout.queued` belum pernah diterima. Periksa log `PaymentModule` dengan `withdrawalId` tersebut:
     - Jika IRIS menolak saat pembuatan payout (mis. `MIDTRANS_IRIS_CREATOR_KEY` salah, deposit IRIS tidak cukup, atau mode `simulation` diblokir di production), cek apakah event `payout.failed` sudah terpicu.
     - Jika payout benar-benar tidak pernah tercipta di Dashboard Midtrans IRIS, lakukan refund manual terkontrol (ubah status ke `REJECTED`, kembalikan `frozenBalance` ke `balance`, dan catat entri `CREDIT` di `wallet_transactions` dalam satu transaksi SQL ACID) setelah konfirmasi tim Finance.
   - **Kasus A2 (`iris_ref` terisi)**: Cek status `iris_ref` langsung di **Dashboard Midtrans IRIS Portal**.
     - Jika di IRIS masih `queued` (menunggu approval manual karena `MIDTRANS_IRIS_AUTO_APPROVE=false` di Production), informasikan Approver Finance untuk menyetujui payout + OTP di IRIS Portal.
     - Jika di IRIS sudah `completed` atau `failed` tetapi webhook `/api/v1/payments/webhook/iris` gagal terkirim (mis. timeout jaringan), lakukan *resend notification* dari Dashboard Midtrans IRIS agar signature SHA-512 diverifikasi ulang secara resmi dan handler `payout.completed` / `payout.failed` berjalan idempoten.

### Runbook B: Audit Selisih Saldo Ledger Wallet

**Gejala**: Laporan keuangan menunjukkan ketidaksesuaian antara saldo aktif (`seller_wallets.balance` + `frozenBalance`) dengan riwayat mutasi di `wallet_transactions`, atau penjual mengklaim saldo tidak bertambah setelah pesanan selesai (`suborder.completed`).

**Invariant Akuntansi Double-Entry**:
Setiap uang masuk (`suborder.completed`, refund cancel/reject/payout-failed) menghasilkan baris `CREDIT`, dan setiap pengajuan withdrawal menghasilkan baris `DEBIT`. Karena saat penarikan dana dipindahkan dari `balance` ke `frozenBalance` sekaligus dicatat `DEBIT`, maka untuk toko tanpa saldo awal seed non-ledger:

- Total arus bersih ledger = `SUM(CREDIT) - SUM(DEBIT)`
- Saldo yang masih tertahan di sistem = `balance` (aktif; `frozenBalance` sudah dicatat sebagai `DEBIT` saat pengajuan withdrawal dibuat).

**Langkah Audit SQL (`larisin_vendors`)**:

```sql
WITH ledger AS (
  SELECT
    "walletId",
    COALESCE(SUM(CASE WHEN "transactionType" = 'CREDIT' THEN amount ELSE 0 END), 0) AS total_credit,
    COALESCE(SUM(CASE WHEN "transactionType" = 'DEBIT' THEN amount ELSE 0 END), 0) AS total_debit
  FROM wallet_transactions
  GROUP BY "walletId"
),
pending_wd AS (
  SELECT
    "walletId",
    COALESCE(SUM(amount), 0) AS expected_frozen
  FROM withdrawals
  WHERE status IN ('PENDING', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING')
  GROUP BY "walletId"
)
SELECT
  sw."shopId",
  s.name AS shop_name,
  sw.balance,
  sw."frozenBalance",
  COALESCE(pw.expected_frozen, 0) AS expected_frozen,
  (sw."frozenBalance" - COALESCE(pw.expected_frozen, 0)) AS frozen_diff,
  COALESCE(l.total_credit, 0) AS ledger_credit,
  COALESCE(l.total_debit, 0) AS ledger_debit,
  (COALESCE(l.total_credit, 0) - COALESCE(l.total_debit, 0)) AS ledger_net,
  (sw.balance - (COALESCE(l.total_credit, 0) - COALESCE(l.total_debit, 0))) AS balance_vs_ledger_diff
FROM seller_wallets sw
JOIN shops s ON s.id = sw."shopId"
LEFT JOIN ledger l ON l."walletId" = sw.id
LEFT JOIN pending_wd pw ON pw."walletId" = sw.id
WHERE sw."frozenBalance" <> COALESCE(pw.expected_frozen, 0)
   OR sw.balance <> (COALESCE(l.total_credit, 0) - COALESCE(l.total_debit, 0));
```

**Interpretasi & Tindak Lanjut**:

1. Jika `frozen_diff <> 0`: Ada penarikan yang statusnya sudah `SUCCESS`/`REJECTED`/`CANCELLED` tetapi `frozenBalance` tidak ikut ter-update (atau sebaliknya). Cocokkan `withdrawals` dengan `wallet_transactions` menggunakan `referenceId` (`<withdrawalId>`, `cancel-withdrawal-<id>`, `reject-withdrawal-<id>`, `payout-failed-<id>`).
2. Jika `suborder.completed` tidak masuk: Cari `referenceId = '<subOrderId>'` pada `wallet_transactions`. Jika tidak ada, cek log `[SubOrderCompleted]` untuk memastikan apakah `VendorEventHandler.handleSubOrderCompleted()` gagal karena `seller_wallets` belum ada atau error koneksi DB.
3. Jangan pernah melakukan `UPDATE seller_wallets` secara ad-hoc tanpa sekaligus menyisipkan baris penyesuaian (`CREDIT`/`DEBIT`) di `wallet_transactions` dengan `referenceId` audit yang unik (mis. `adj-audit-INC-2026-XXXX`).

> [!NOTE] Catatan Data Seed Lokal
> Pada database hasil `scripts/seed/seed-vendor.ts`, `initialBalance` di-seed langsung ke `seller_wallets.balance` sementara hanya 1 contoh `wallet_transactions` senilai `Rp 5.500.000` yang dibuat. Karena itu, kueri `balance_vs_ledger_diff` di atas akurat 100% untuk toko yang dibuat melalui alur produksi (`registerShop()` mulai dari saldo `0`), bukan fixture seed demo.

### Runbook C: Recovery Distributed Lock `lock:vendor:maintenance-scheduler` Stuck di Redis

**Gejala**: Log cron harian pukul 02:30 terus mencetak `Maintenance scheduler already running on another instance. Skipping.` dan `shop_activity_logs` berusia > 180 hari atau undangan staf kedaluwarsa tidak terproses.

**Penyebab Umum**: Instance Node.js mengalami *hard kill* (`SIGKILL` / OOMKilled) di tengah eksekusi batch sebelum blok `finally { await redisClient.del(this.LOCK_KEY); }` sempat berjalan. Secara normal kunci akan otomatis hilang setelah TTL **1800 detik (30 menit)**, namun jika TTL terkorupsi (`-1` / *no expire*), kunci akan macet permanen.

**Langkah Pemulihan**:

1. Periksa keberadaan kunci dan sisa TTL di Redis:

```bash
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" GET "lock:vendor:maintenance-scheduler"
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" TTL "lock:vendor:maintenance-scheduler"
```

2. Pastikan tidak ada instance aplikasi yang sedang aktif menjalankan query `DELETE FROM shop_activity_logs` pada `larisin_vendors`:

```sql
SELECT pid, state, now() - query_start AS duration, query
FROM pg_stat_activity
WHERE datname = 'larisin_vendors'
  AND query ILIKE '%shop_activity_logs%'
  AND state <> 'idle';
```

3. Jika tidak ada proses penghapusan yang aktif (atau TTL bernilai `-1`), hapus kunci secara aman:

```bash
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" DEL "lock:vendor:maintenance-scheduler"
```

4. Pantau eksekusi berikutnya pada pukul 02:30 atau jalankan verifikasi manual jumlah undangan `PENDING` yang melewati `expiresAt` dan jumlah `shop_activity_logs` berusia > 180 hari.

### Runbook D: Investigasi & Pemblokiran Rekening Bank Mencurigakan (Flagged Accounts)

**Gejala**: Terdeteksi perubahan rekening bank mendadak sebelum pengajuan penarikan dana bernilai besar, anomali IP pada `bank_account_change_logs`, atau laporan dugaan *account takeover* (ATO) dari pemilik toko.

**Langkah Investigasi & Mitigasi**:

1. Identifikasi rekening bank baru dalam 48 jam terakhir (atau spesifik `shopId`) beserta log perubahannya di `larisin_vendors`:

```sql
SELECT
  ba.id AS bank_account_id,
  ba."shopId",
  s.name AS shop_name,
  ba."bankCode",
  RIGHT(ba."bankAccountNumber", 4) AS acct_last4,
  ba."bankAccountName",
  ba.status,
  ba."isBlocked",
  ba."addedByIp",
  ba."verifiedAt",
  ba."activeAt",
  ba."createdAt"
FROM shop_bank_accounts ba
JOIN shops s ON s.id = ba."shopId"
WHERE ba."createdAt" >= NOW() - INTERVAL '48 hours'
ORDER BY ba."createdAt" DESC;
```

2. Periksa riwayat perubahan rekening dan korelasi IP di `bank_account_change_logs`:

```sql
SELECT
  id,
  "shopId",
  "bankAccountId",
  action,
  "performedBy",
  "performedByRole",
  "ipAddress",
  metadata,
  "createdAt"
FROM bank_account_change_logs
WHERE "shopId" = '<shopId>'
ORDER BY "createdAt" DESC
LIMIT 20;
```

3. Periksa apakah sudah ada penarikan `PENDING_REVIEW` atau `PROCESSING` menuju rekening tersebut:

```sql
SELECT id, amount, status, "bankCode", RIGHT("bankAccountNumber", 4) AS acct_last4, "createdAt"
FROM withdrawals
WHERE "shopId" = '<shopId>'
  AND status IN ('PENDING', 'PENDING_REVIEW', 'PROCESSING')
ORDER BY "createdAt" DESC;
```

4. Eksekusi mitigasi berurutan:
   - **Tolak penarikan tertunda** (`PENDING_REVIEW`) lewat `PUT /api/v1/admin/withdrawals/:id/reject` dengan alasan investigasi keamanan agar dana dikembalikan ke saldo aktif toko (bukan ke penyerang).
   - **Blokir rekening mencurigakan** via `PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block` dengan payload `{ "reason": "Suspected ATO - Ticket #INC-XXXX" }` (status berubah menjadi `BLOCKED`, `isBlocked = true`, dan dicatat ke `bank_account_change_logs` dengan aksi `BLOCKED_BY_ADMIN`).
   - **Cabut sesi pengguna** di `UserModule`/`AuthModule` dan minta pemilik toko melakukan reset kata sandi sebelum membuka blokir.

> [!CAUTION] Peringatan Operasional Endpoint Admin Bank Account
> Sebelum celah P0 pada `AdminBankAccountController` diperbaiki (lihat [Security Backlog](./security-controls.md#6-security-backlog--implementation-notes-transparansi-celah-kode)), pastikan Reverse Proxy / Nginx / Cloud Armor **memblokir akses publik** ke `/api/v1/admin/shops/*/bank-accounts*` dan `/api/v1/admin/shops/bank-accounts/flagged` agar hanya dapat diakses dari jaringan internal admin/VPN.

## 4. Dokumen Terkait

- [Katalog Permission & Tata Kelola RBAC Vendor](./permission-catalog.md)
- [Kontrol Keamanan, Anti-Fraud & Security Backlog](./security-controls.md)
- [Setup Lokal & Konfigurasi Environment](../50-guides/local-setup-and-configuration.md)
- [Redis Keys & Session Storage (User Module)](../../user-module/10-data-model/redis-keys.md)
