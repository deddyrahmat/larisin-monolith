---
title: Privasi Data (UU PDP), SLI/SLO & Runbook Operasional Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/notification/schema.prisma
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/device.service.ts
---

# Privasi Data (UU PDP), SLI/SLO & Runbook Operasional Notification Module

Dokumen ini mengklasifikasikan seluruh data pribadi (*Personally Identifiable Information / PII*) yang disimpan atau diproses oleh **Notification Module** sesuai kerangka **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, menetapkan target operasional **SLI/SLO**, serta menyediakan **4 Runbook Produksi** siap pakai bagi tim SRE / On-Call Engineer.

---

## 1. Matriks Klasifikasi PII (UU PDP)

| Lokasi Penyimpanan / Aliran | Field / Key Spesifik | Jenis PII / Data Sensitif | Klasifikasi UU PDP | Masa Simpan Aktual di Kode | Celah Kepatuhan & Aksi Diperlukan |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PostgreSQL `notifications` | `body` | **Kode OTP 6 digit plaintext** (`otp.service.ts:85-93`), **alamat IP** & aktivitas keamanan (`notification.listener.ts:382`), detail pesanan | **Data Spesifik / Kredensial Sensitif** | **Permanen** (tidak ada TTL / cron purge) | **Kritis**: Redact kode OTP sebelum insert DB; terapkan retensi 90 hari untuk notifikasi non-audit. |
| PostgreSQL `notifications` | `idempotencyKey` | **Alamat email** (`OTP_DISPATCH:{email}:...`, `USER_SECURITY_ALERT:{email}:...`, `USER_STAFF_INVITATION:{email}:...`) dan berpotensi **`resetToken`** (jika handler dorman `handlePasswordReset` diaktifkan) | **Data Umum + Token Keamanan** | **Permanen** | Hash komponen sensitif (`SHA-256`) sebelum membentuk `idempotencyKey`. |
| PostgreSQL `user_notification_preferences` | `notificationEmail`, `userId` | Alamat email alternatif & identitas pengguna | **Data Umum** | **Permanen** | Hapus/anonimkan saat event `user.deleted` diterima. |
| PostgreSQL `device_tokens` | `token`, `deviceName`, `platform`, `userId` | Pengenal perangkat FCM & nama perangkat pribadi | **Data Umum / Device Identifier** | Hingga dihapus manual oleh error FCM (`removeInvalidTokens`) | Tambahkan `DELETE /devices/:token` saat logout dan cleanup token non-aktif > 90 hari. |
| PostgreSQL `notification_dlq` | `payload` (JSONB), `failureReason` | Salinan `title` & `body` (berpotensi memuat OTP plaintext atau detail transaksi) | **Data Umum / Sensitif** | **Permanen** | Jangan simpan OTP di `NotificationDLQ`; bersihkan DLQ `isResolved = true` > 30 hari. |
| Redis | `otp:data:{email}:{purpose}`, `otp:cooldown:{email}`, `otp:hourly:{email}`, `otp:lockout:{email}` | Alamat email di nama key + hash `SHA-256(otp + salt)` | **Data Umum + Hash Kredensial** | Auto-expire (`300s` / `60s` / `3600s` / `900s`) | Sudah aman (TTL otomatis & tidak menyimpan OTP plaintext). |
| Redis | `notif:idempotency:{key}` | Salinan `idempotencyKey` (memuat email pada key tertentu) | **Data Umum** | Auto-expire 24 jam (`86400s`) | Hash email di dalam key agar tidak terbaca di Redis `SCAN` / telemetry. |
| Application Logs (stdout) | `otp.service.ts:111` | **Pelanggaran Redaksi Log**: `[DEV/PREVIEW OTP] Sent OTP for ${identifier} (${purpose}): ${otp}` — mencatat email + OTP plaintext ke log di **semua environment** | **Kredensial Kritis (Pelanggaran P0)** | Mengikuti retensi log aggregator (30–90 hari) | **Segera perbaiki**: Jangan pernah log plaintext OTP saat `NODE_ENV !== 'development'`. |

### Kesenjangan Hak Penghapusan Data (*Right to Erasure* — Pasal 8 UU PDP)

> [!WARNING] Implementation Note
> `UserService` (`src/modules/user/service/user.service.ts:334`) memancarkan event `user.deleted` ketika akun dihapus, tetapi `NotificationListener` **tidak memiliki handler `@OnEvent('user.deleted')`** dan modul ini memiliki **0 cron retensi data**. Akibatnya, seluruh riwayat notifikasi, preferensi, dan token perangkat pengguna yang telah menghapus akun tetap tersimpan di database `larisin_notifications`. Tim perlu menambahkan listener penghapusan/anonimisasi otomatis serta jadwal pembersihan berkala.

---

## 2. Target Operasional (SLI / SLO)

| Indikator (SLI) | Target SLO | Sumber Pengukuran | Ambang Peringatan (Alert) |
| :--- | :--- | :--- | :--- |
| **Latensi API Inbox & Unread Count (`GET /notifications*`)** | p95 < 150 ms, p99 < 400 ms | Header `x-response-time` & log `[SLOW REQUEST]` (>= 1000 ms) | p95 > 300 ms selama 5 menit |
| **Latensi Pengiriman OTP (`OtpService.sendOtp` → SMTP ACK)** | p95 < 2.000 ms (email diterima < 15 detik) | `notification_deliveries.sentAt - queuedAt` (type `USER_EMAIL_VERIFICATION`) | p95 > 5.000 ms atau error rate > 2% |
| **Tingkat Keberhasilan Delivery Email Transaksional** | >= 99,0% (`SENT` vs `SENT + FAILED`) | Tabel `notification_deliveries` (`channel = 'EMAIL'`) | `FAILED` > 2% dalam 15 menit atau `NotificationDLQ` baru > 10/jam |
| **Ketersediaan Redis OTP & Rate Limit** | >= 99,95% | Redis health & log `Redis error` (`redis.service.ts:24`) | Setiap `Redis error` berulang > 3x/menit |
| **Efisiensi Connection Pool PostgreSQL Notification** | Pool usage < 80% (`DB_POOL_MAX_NOTIFICATION=2`) | Log slow query (> `DB_SLOW_QUERY_THRESHOLD_MS=150ms`) | Connection timeout (`DB_POOL_CONNECTION_TIMEOUT_MS=5000`) |

---

## 3. Runbook Produksi (4 Skenario Insiden)

### Runbook 1: Gangguan SMTP & Triage Console Fallback

**Gejala**: Pengguna melaporkan tidak menerima email OTP / konfirmasi pesanan; tabel `notification_deliveries` menunjukkan lonjakan status `FAILED`, atau log aplikasi menampilkan `[CONSOLE EMAIL]`.

**Langkah Triage**:

1. **Periksa apakah `EmailService` jatuh ke mode Console Fallback**:
   Cari di log aplikasi frasa `[CONSOLE EMAIL]`. Penyebab paling umum:
   - `MAIL_DRIVER=console`, atau
   - `SMTP_HOST` kosong saat `MAIL_DRIVER=smtp`, atau
   - Variabel `RESEND_API_KEY` / `BREVO_API_KEY` / `SENDGRID_API_KEY` tertinggal di `.env` dan menimpa `SMTP_PASS` (`email.service.ts:26-29,56`).
2. **Periksa kegagalan di PostgreSQL (`larisin_notifications`)**:

```sql
SELECT status, "failureReason", COUNT(*) AS total
FROM notification_deliveries
WHERE channel = 'EMAIL'
  AND "createdAt" >= NOW() - INTERVAL '1 hour'
GROUP BY status, "failureReason"
ORDER BY total DESC;
```

3. **Mitigasi cepat (Switch Provider)**:
   - Ubah `MAIL_DRIVER` ke provider cadangan (misalnya dari `resend` ke `brevo` atau `sendgrid`), pastikan hanya API key provider aktif yang disetel, lalu lakukan *rolling restart* container/service.
   - Uji kirim dengan 1 akun QA melalui alur OTP atau `POST /api/v1/notifications/otp/send` (dengan `x-internal-key`).
4. **Pemulihan antrean gagal**: Ikuti Runbook 3 untuk menindaklanjuti baris `FAILED` / `NotificationDLQ` yang terakumulasi selama insiden.

---

### Runbook 2: Lonjakan OTP Lockout / Serangan Brute-Force & OTP Spray

**Gejala**: Lonjakan respons `403 OTP_LOCKED`, `400 OTP_HOURLY_LIMIT_EXCEEDED`, atau `429 RATE_LIMIT_EXCEEDED`; keluhan pengguna sah yang terkunci 15 menit.

**Langkah Triage**:

1. **Bedakan serangan terarah (1 email) vs OTP spray (banyak email dari IP tertentu)**:
   - Periksa log `x-trace-id`, IP sumber, dan kunci Redis lockout/hourly:

```bash
# Cek daftar email yang sedang terkunci (gunakan SCAN, JANGAN KEYS di produksi!)
redis-cli --scan --pattern "otp:lockout:*" | head -n 50

# Cek status spesifik 1 pengguna yang melapor ke CS
redis-cli TTL "otp:lockout:user@example.com"
redis-cli GET "otp:hourly:user@example.com"
redis-cli TTL "otp:cooldown:user@example.com"
```

2. **Buka kunci manual (Hanya setelah verifikasi identitas pengguna oleh CS)**:

```bash
redis-cli DEL "otp:lockout:user@example.com" "otp:cooldown:user@example.com"
```

3. **Mitigasi Serangan Massal**:
   - Blokir ASN/IP penyerang di **Cloudflare WAF** (Layer 1).
   - Turunkan sementara `API_RATE_LIMIT_AUTH_MAX` (default 25) dan `API_RATE_LIMIT_MUTATION_MAX` (default 90) bila serangan menyasar `/api/v1/notifications/otp/*`.
   - Verifikasi apakah `INTERNAL_SERVICE_KEY` pernah bocor; jika terindikasi bocor, **rotasi segera** di secret manager dan restart seluruh instance.

---

### Runbook 3: Pemulihan `NotificationDLQ` & Delivery Berstatus `FAILED`

**Konteks Kode**: Saat ini belum ada `@Cron` retry otomatis maupun endpoint `/api/v1/admin/notifications/dlq/*` di monolith. Baris `notification_deliveries` yang gagal akan berhenti di status `FAILED` (dan masuk ke `notification_dlq` jika `attemptCount >= maxAttempts`).

**Langkah Triage & Recovery**:

1. **Audit backlog `FAILED` dan `NotificationDLQ` yang belum terselesaikan**:

```sql
-- 1. Cek DLQ aktif
SELECT id, "notificationId", channel, type, "attemptCount", "failureReason", "lastAttemptAt"
FROM notification_dlq
WHERE "isResolved" = false
ORDER BY "createdAt" DESC
LIMIT 50;

-- 2. Cek delivery FAILED atau macet di SENDING/QUEUED > 10 menit
SELECT id, "notificationId", channel, status, "attemptCount", "failureReason", "updatedAt"
FROM notification_deliveries
WHERE status = 'FAILED'
   OR (status IN ('QUEUED', 'SENDING') AND "updatedAt" < NOW() - INTERVAL '10 minutes')
ORDER BY "updatedAt" DESC
LIMIT 50;
```

2. **Filter mana yang aman di-replay**:
   - **JANGAN replay** `USER_EMAIL_VERIFICATION` (OTP sudah kedaluwarsa > 5 menit) atau `USER_PASSWORD_RESET`.
   - **Prioritaskan replay** untuk notifikasi transaksional penting (`ORDER_CREATED`, `ORDER_SHIPPED`, `PAYMENT_SUCCESS`, `VENDOR_WITHDRAWAL_SUCCESS`, `VENDOR_VERIFICATION_APPROVED`).
3. **Eksekusi Recovery**:
   - Pastikan penyebab akar (misalnya kredensial SMTP) sudah pulih terlebih dahulu.
   - Jalankan one-off script maintenance (menggunakan `ChannelDispatcherService.retryDelivery()`) atau re-trigger notifikasi untuk `notificationId` terdampak.
   - Setelah terkonfirmasi terkirim, tandai DLQ selesai secara audit-friendly:

```sql
UPDATE notification_dlq
SET "isResolved" = true,
    "resolvedAt" = NOW(),
    "resolvedBy" = 'oncall-engineer@larisin.com',
    "resolutionNote" = 'Recovered after SMTP provider failover (INC-2026-XXX)'
WHERE id IN ('<dlq_id_1>', '<dlq_id_2>');
```

---

### Runbook 4: Inisialisasi Firebase Admin SDK & Pembersihan Stale Device Tokens

**Gejala**: Log startup menampilkan peringatan `Firebase Admin SDK is not initialized. Push notifications will not be sent.` (`push.service.ts:14-16`), atau perangkat mobile tidak menerima notifikasi push meski status delivery tercatat `SENT`.

**Langkah Triage & Remediasi**:

1. **Verifikasi kondisi `PushService`**:
   - Periksa apakah `initializeApp()` dari `firebase-admin/app` sudah dipanggil di bootstrap/module init (pada kode baseline saat ini **belum** dipanggil). Lihat resep implementasi di [Panduan Integrasi OTP & Channel](../50-guides/integrating-otp-and-channels.md).
   - Pastikan kredensial service account Firebase (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` dengan `\n` yang ter-unescape) terpasang di secret manager dan tidak pernah di-commit ke Git.
2. **Audit dan bersihkan token perangkat kedaluwarsa/usang**:
   - `PushService` otomatis menghapus token saat FCM mengembalikan `messaging/registration-token-not-registered` atau `messaging/invalid-registration-token` (`push.service.ts:46-55`).
   - Untuk pembersihan berkala token lama yang tidak pernah digunakan (> 90 hari):

```sql
-- Cek jumlah token usang
SELECT platform, COUNT(*) AS stale_tokens
FROM device_tokens
WHERE "isActive" = true
  AND "lastUsedAt" < NOW() - INTERVAL '90 days'
GROUP BY platform;

-- Nonaktifkan token usang > 90 hari (soft-deactivate sebelum hard-delete)
UPDATE device_tokens
SET "isActive" = false, "updatedAt" = NOW()
WHERE "isActive" = true
  AND "lastUsedAt" < NOW() - INTERVAL '90 days';
```

---

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 26 Item](./security-controls.md)
- [Katalog Autentikasi & Guard](./permission-catalog.md)
- [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- [Redis Keys & Pub/Sub](../10-data-model/redis-keys-and-pubsub.md)
