---
title: "ADR-0005: Dispatch In-Process via setImmediate() & Kesiapan Skema NotificationDLQ Tanpa Worker"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/prisma/notification/schema.prisma
---

# ADR-0005: Dispatch In-Process via `setImmediate()` & Kesiapan Skema `NotificationDLQ` Tanpa Worker

## Context and Problem Statement

Saat sebuah notifikasi diciptakan (baik dari domain event maupun dari `OtpService`), modul harus mengirimkannya ke 1 hingga 3 kanal eksternal (`EMAIL`, `PUSH`, `IN_APP`). Pengiriman ke relay SMTP (`Resend`/`Brevo`/`SMTP`) atau FCM dapat memakan waktu 200 ms hingga beberapa detik, atau gagal sementara akibat *timeout* jaringan.

Pada rancangan awal microservice, pengiriman kanal direncanakan memakai antrean persisten (*BullMQ* / *Redis Streams*) dan *RetryScheduler* berbasis `@Cron` untuk memproses ulang pengiriman berstatus `FAILED` hingga akhirnya memindahkan kegagalan permanen ke tabel Dead Letter Queue (`notification_dlq`). Saat dimigrasikan ke **Larisin Modular Monolith**, tim memilih pendekatan yang jauh lebih ringan tanpa menambah paket queue worker.

---

## Decision Drivers

- **Non-Blocking Event & HTTP Thread**: Pemanggilan `NotificationService.createAndDispatch()` harus cepat kembali setelah menulis baris `Notification` dan `NotificationDelivery` (`QUEUED`) agar tidak memblokir pemanggil (`OrderModule`, `PaymentModule`, `OtpService`).
- **Zero Extra Infrastructure / Package**: Menghindari pemasangan dan pemeliharaan worker BullMQ terpisah di tahap awal monolith.
- **Skema Database Siap Ekspansi**: Tabel `notification_deliveries` (`attemptCount`, `maxAttempts`, `nextRetryAt`) dan `notification_dlq` tetap disiapkan di `src/prisma/notification/schema.prisma` agar retry worker dapat ditambahkan tanpa migrasi ulang skema.

---

## Considered Options

- **Opsi 1 — Synchronous `await` di Dalam Request/Event Handler**: Menunggu SMTP/FCM selesai sebelum `createAndDispatch()` selesai.
- **Opsi 2 — Durable Queue (BullMQ berbasis Redis) + Dedicated Retry Worker (`@Cron`)**: Memasukkan job ke antrean persisten Redis dengan *exponential backoff* otomatis dan *dead-letter processor*.
- **Opsi 3 — Fire-and-Forget In-Process via `setImmediate()` + Skema `NotificationDLQ` Pasif**: Menulis baris `QUEUED` ke PostgreSQL, lalu menjadwalkan `processDelivery()` pada iterasi event loop berikutnya via `setImmediate()`, sembari menyiapkan metode `retryDelivery()` dan tabel `NotificationDLQ` tanpa scheduler aktif.

---

## Decision Outcome

Opsi yang berjalan di codebase produksi saat ini: **Opsi 3 — Dispatch In-Process via `setImmediate()` (`src/modules/notification/service/channel-dispatcher.service.ts:33-51`) dengan skema `NotificationDLQ` pasif**.

### Detail Implementasi Aktual

1. `ChannelDispatcherService.dispatch()` membuat 1 baris `NotificationDelivery` berstatus `QUEUED` per kanal, lalu langsung menjadwalkan `setImmediate(() => this.processDelivery(...))` tanpa meng-`await`.
2. `processDelivery()` menaikkan status menjadi `SENDING`, meng-increment `attemptCount`, mengeksekusi adapter (`EmailService`, `PushService`, atau `InAppService`), lalu mengubah status ke `SENT`, `DELIVERED`, `SKIPPED`, atau masuk ke `handleDeliveryFailure()`.
3. `handleDeliveryFailure()` mengubah status ke `FAILED`, menghitung `nextRetryAt`, dan menulis baris ke `NotificationDLQ` ketika mencapai batas percobaan.
4. Metode `retryDelivery(delivery)` sudah ditulis di baris `146-161`, namun **0 cron job (`@Cron`) maupun worker yang memanggilnya**.

> [!WARNING] Implementation Note: Empat Cacat Operasional Kritis pada Implementasi Saat Ini
> Audit kode pada `channel-dispatcher.service.ts` mengungkap konsekuensi serius yang wajib diketahui tim sebelum produksi skala besar:
>
> 1. **Kehilangan Pengiriman Saat Proses Restart (`TD-18`, baris 37-50)**: Karena job hanya hidup di RAM event loop Node.js (`setImmediate`), jika container restart atau OOM-killed saat email berada di antrean `QUEUED`/`SENDING`, baris tersebut **tertinggal selamanya** dan email tidak pernah terkirim.
> 2. **Dead `retryDelivery()` & Tidak Ada `@Cron` Retry Worker (`TD-17`, baris 146-161)**: Meskipun `nextRetryAt` dihitung, tidak ada scheduler yang mengeksekusi retry. Lebih parah lagi, **`retryDelivery()` hanya mengirim `{ title, body, actionUrl }` tanpa `overrideEmail` dan tanpa `templateData` asli** — sehingga jika suatu saat dipanggil untuk kanal `EMAIL`, pengiriman ulang akan langsung gagal menjadi `SKIPPED` (`No recipient email specified`)!
> 3. **Bug Off-by-One pada DLQ & Backoff (`channel-dispatcher.service.ts:61, 74, 168-171`)**: Variabel lokal `delivery` dibaca *sebelum* `attemptCount: { increment: 1 }` di DB. Akibatnya, di dalam `handleDeliveryFailure()`, `delivery.attemptCount` masih bernilai lama (`0` pada kegagalan pertama):
>    - Perbandingan `delivery.attemptCount >= delivery.maxAttempts` (`0 >= 3`) membuat DLQ baru tercipta pada kegagalan ke-4 (bukan ke-3).
>    - Rumus backoff `Math.pow(5, delivery.attemptCount - 1) * 60000` menghasilkan `5^(-1) * 60000 = 12 detik` pada kegagalan pertama, alih-alih 1 menit (`5^0`).
> 4. **Error SMTP Tidak Kembali ke `OtpService`**: Karena `dispatch()` memakai `setImmediate()`, apabila kredensial SMTP salah atau relay email down, `OtpService.sendOtp()` tetap membalas `200 OK — "Kode OTP telah dikirim"` ke pengguna meskipun email gagal terkirim beberapa milidetik kemudian!

### Positive Consequences

- **Latensi Pemanggil Sangat Rendah**: `createAndDispatch()` hanya menunggu penulisan ringan ke PostgreSQL (< 10 ms) sebelum mengembalikan kontrol ke modul pemanggil.
- **Implementasi Sederhana Tanpa Dependensi Queue**: Tidak memerlukan library BullMQ, worker process terpisah, maupun dashboard monitoring antrean di tahap awal.
- **Audit Trail Pengiriman Tetap Tercatat**: Setiap percobaan pengiriman (termasuk `failureReason` dan `providerMessageId`) terdokumentasi di `notification_deliveries`.

### Negative Consequences

- **Tidak Durable Terhadap Crash / Rolling Deployment**: Pengiriman yang sedang berlangsung di `setImmediate()` hilang saat proses berhenti.
- **Zero Automatic Recovery untuk Kegagalan Sementara**: Gangguan jaringan SMTP selama 3 detik saja menyebabkan email permanen berstatus `FAILED` dan tidak pernah dicoba ulang.
- **Skema `NotificationDLQ` Tidak Pernah Terisi Secara Normal**: Karena tidak ada retry yang memajukan `attemptCount` hingga `maxAttempts`, tabel `notification_dlq` dalam praktik operasional selalu kosong meskipun banyak pengiriman gagal.

### Revisit Triggers (Kapan Harus Migrasi ke BullMQ / Cron Retry?)

Keputusan ini **sangat disarankan** untuk segera digantikan (*superseded*) oleh BullMQ + Redis atau Cron Retry Worker apabila salah satu kondisi berikut terpenuhi:

1. Aplikasi masuk ke tahap produksi dengan *rolling deployment* aktif (zero-downtime deploy akan memutus `setImmediate()`).
2. Tingkat kegagalan pengiriman email (`status = 'FAILED'`) melebihi 0,5% atau tim menerima laporan OTP/invoice tidak sampai saat relay SMTP mengalami *transient spike*.
3. Sebelum mengaktifkan retry worker, simpan snapshot `recipientEmail` dan `templateData` (ter-redact untuk OTP) pada kolom metadata pengiriman agar `retryDelivery()` benar-benar dapat merender ulang email, serta perbaiki bug *off-by-one* `attemptCount + 1`.

---

## Pros and Cons of the Options

### Opsi 1: Synchronous `await` di Request/Event Handler

- **Good**, karena kegagalan SMTP langsung diketahui oleh pemanggil (sangat berguna untuk OTP).
- **Bad**, karena membuat latensi HTTP dan event handler lambat (500 ms–5 detik) dan berisiko membuat timeout pada transaksi checkout.

### Opsi 2: Durable Queue (BullMQ + Redis) + Retry & DLQ Worker

- **Good**, karena tahan crash/restart, mendukung *rate limiting* ke provider SMTP, *exponential backoff* akurat, *concurrency control*, dan DLQ operasional yang benar-benar berfungsi.
- **Bad**, karena menambah dependensi paket (`bullmq`), membutuhkan manajemen *graceful shutdown* worker, dan menambah beban monitoring antrean Redis.

### Opsi 3: `setImmediate()` In-Process + Skema `NotificationDLQ` Pasif (Dipilih)

- **Good**, karena nol dependensi tambahan, mudah dimigrasi cepat, dan tidak memblokir event loop pemanggil.
- **Bad**, karena tidak tahan restart, tidak memiliki retry otomatis, dan menyembunyikan kegagalan SMTP dari pemanggil `OtpService`.

---

## Referensi Silang

- [Event Ingestion & Idempotent Dispatch](../20-business-flows/event-ingestion-and-idempotent-dispatch.md)
- [Multi-Channel Delivery & Templates](../20-business-flows/multi-channel-delivery-and-templates.md)
- [Security Controls (TD-17, TD-18)](../40-security/security-controls.md)
- [Data Privacy & Operations Runbook](../40-security/data-privacy-and-operations.md)
