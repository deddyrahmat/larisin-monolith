---
title: Pengingat Ulasan & Cron Pembersihan Terjadwal (Reminders & Cleanup Schedulers)
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.scheduler.ts
  - src/modules/review/review.module.ts
  - src/modules/vendor/vendor.module.ts
  - src/modules/notification/service/notification.listener.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/prisma/review/schema.prisma
---

# Pengingat Ulasan & Cron Pembersihan Terjadwal (Reminders & Cleanup Schedulers)

Dokumen ini menjelaskan tiga tugas terjadwal (`@Cron`) pada `ReviewScheduler` yang mengelola siklus hidup otomatis `ReviewModule`: (1) pancaran event pengingat ulasan harian bertahap pada D+3, D+14, dan D+25 (`sendReviewReminders` — `[Orphan — Belum Ada Listener]`, sehingga saat ini **belum ada notifikasi email/push/in-app yang terkirim end-to-end** ke pembeli), (2) pembersihan sesi unggah video multipart yang kadaluwarsa setiap jam (`cleanupExpiredVideoSessions`), dan (3) penandaan kadaluwarsa tiket hak ulas harian (`markExpiredEligibilities`), lengkap dengan catatan operasional dan celah keandalan pada implementasi aktual.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**:
  - **Meningkatkan Rasio Konversi Ulasan *(Target Desain — Belum Aktif End-to-End)***: Mengingatkan pembeli yang belum mengulas pesanan selesainya secara berkala (hari ke-3, ke-14, dan ke-25 sebelum batas 30 hari berakhir) tanpa melakukan spam berlebihan *(status aktual: `review.reminder` masih `[Orphan — Belum Ada Listener]`, sehingga nol notifikasi terkirim ke pembeli hari ini)*.
  - **Efisiensi Storage MinIO/S3**: Membatalkan unggahan video multipart yang ditinggalkan pengguna (*abandoned upload*) setelah 24 jam agar potongan file sementara tidak menumpuk biaya penyimpanan.
  - **Kebersihan Status Tiket**: Menutup tiket `ReviewEligibility` yang telah melampaui 30 hari dari `PENDING` menjadi `EXPIRED`.
- **Aktor Terlibat**:
  - **Sistem (`ReviewScheduler` via `@nestjs/schedule`)**: Menjalankan ketiga `@Cron` secara otomatis di dalam proses monolith.
  - **`ReviewPrismaService`**: Membaca dan memperbarui tabel `review_eligibilities` serta `video_upload_sessions`.
  - **`FileUploaderService` → File Gateway**: Membatalkan multipart upload sementara pada MinIO/S3.
  - **`EventEmitter2`**: Menerima pancaran event `review.reminder` (lihat status *orphan event* pada Bagian 3).
- **Prakondisi**:
  - `ScheduleModule.forRoot()` aktif di aplikasi NestJS.
  - Koneksi PostgreSQL (`REVIEW_DATABASE_URL`) dan layanan File Gateway (`FILE_GATEWAY_BASE_URL`, `REVIEW_FILE_GATEWAY_TOKEN`) dapat diakses oleh instance monolith.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as NestJS ScheduleModule
    participant Sched as ReviewScheduler
    participant DB as ReviewPrismaService (PostgreSQL)
    participant Bus as EventEmitter2
    participant FG as FileUploaderService / File Gateway

    Note over Cron,FG: Job 1 — Pengingat Ulasan Harian (00:00 / EVERY_DAY_AT_MIDNIGHT)
    Cron->>Sched: sendReviewReminders()
    Sched->>DB: reviewEligibility.findMany({ where: { status: "PENDING" } })
    loop Untuk setiap eligibility
        Sched->>Sched: daysSince = floor((now - createdAt) / 86400000)
        opt (daysSince===3 & sent===0) | (daysSince===14 & sent===1) | (daysSince===25 & sent===2)
            Sched->>Bus: emit("review.reminder", { userId, subOrderId, reminderType, timestamp })
            Note right of Bus: 0 listener aktif di NotificationListener!
            Sched->>DB: reviewEligibility.update({ data: { remindersSent: newRemindersSent } })
        end
    end

    Note over Cron,FG: Job 2 — Pembersihan Sesi Video Kadaluwarsa (Tiap Jam / EVERY_HOUR)
    Cron->>Sched: cleanupExpiredVideoSessions()
    Sched->>DB: videoUploadSession.findMany({ where: { status: in["INITIATED","UPLOADING"], expiresAt: lt now } })
    loop Untuk setiap expiredSession
        opt uploadId && filePath tersedia
            Sched->>FG: abortVideoUpload(uploadId, filePath) [.catch(() => null)]
        end
    end
    Sched->>DB: videoUploadSession.deleteMany({ where: { id: in[expiredIds] } })

    Note over Cron,FG: Job 3 — Penandaan Hak Ulas Kadaluwarsa (01:00 / EVERY_DAY_AT_1AM)
    Cron->>Sched: markExpiredEligibilities()
    Sched->>DB: reviewEligibility.updateMany({ where: { status: "PENDING", expiresAt: lt now }, data: { status: "EXPIRED" } })
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Ringkasan 3 Cron Job di `ReviewScheduler`

| Nama Job | Jadwal (`CronExpression`) | Ekspresi Cron | Target Tabel | Aksi Utama |
|---|---|---|---|---|
| `sendReviewReminders` | `EVERY_DAY_AT_MIDNIGHT` | `0 0 * * *` | `review_eligibilities` | Cari semua `status: 'PENDING'`; cek `daysSince === 3 / 14 / 25` secara sekuensial terhadap `remindersSent`; emit `review.reminder` `[Orphan — Belum Ada Listener]` (nol notifikasi terkirim ke pembeli) dan naikkan `remindersSent` (`0→1→2→3`). |
| `cleanupExpiredVideoSessions` | `EVERY_HOUR` | `0 * * * *` | `video_upload_sessions` | Cari sesi berstatus `INITIATED` atau `UPLOADING` dengan `expiresAt < now`; panggil `uploaderService.abortVideoUpload()`; hapus baris tersebut secara batch via `deleteMany()`. |
| `markExpiredEligibilities` | `EVERY_DAY_AT_1AM` | `0 1 * * *` | `review_eligibilities` | Jalankan satu query `updateMany` mengubah semua `status: 'PENDING'` dengan `expiresAt < now` menjadi `status: 'EXPIRED'`. |

### 3.2 Detail Logika Tiap Job

1. **`sendReviewReminders()` (00:00 setiap hari)**:
   - Mengambil seluruh baris `review_eligibilities` dengan `status: 'PENDING'`.
   - Menghitung usia tiket dalam hari penuh: `daysSince = Math.floor((now.getTime() - el.createdAt.getTime()) / (1000 * 3600 * 24))`.
   - Aturan transisi bertingkat:
     - `daysSince === 3 && el.remindersSent === 0` → `reminderType = 'D3'`, `newRemindersSent = 1`.
     - `daysSince === 14 && el.remindersSent === 1` → `reminderType = 'D14'`, `newRemindersSent = 2`.
     - `daysSince === 25 && el.remindersSent === 2` → `reminderType = 'D25'`, `newRemindersSent = 3`.
   - Jika salah satu syarat terpenuhi, memancarkan event `review.reminder` `[Orphan — Belum Ada Listener]` dengan payload `{ userId, subOrderId, reminderType, timestamp }` (belum memicu pengiriman email/push/in-app karena belum ada listener aktif), lalu memperbarui kolom `remindersSent`. Error per item dibungkus `try/catch` agar tidak menghentikan loop.
2. **`cleanupExpiredVideoSessions()` (setiap awal jam)**:
   - Mencari `video_upload_sessions` yang masih `INITIATED` atau `UPLOADING` dan telah melewati masa berlaku 24 jam (`expiresAt < now`).
   - Melakukan iterasi sekuensial memanggil `this.uploaderService.abortVideoUpload(s.uploadId, s.filePath).catch(() => null)` untuk menghentikan multipart upload di MinIO/S3 (mengabaikan kegagalan agar proses pembersihan DB tetap berlanjut).
   - Menghapus seluruh baris sesi kadaluwarsa tersebut dengan `deleteMany({ where: { id: { in: expiredSessions.map((s) => s.id) } } })`.
3. **`markExpiredEligibilities()` (01:00 setiap hari)**:
   - Menjalankan satu perintah SQL `UPDATE` batch via `prisma.reviewEligibility.updateMany` untuk mengubah `status: 'PENDING'` yang `expiresAt < now` menjadi `'EXPIRED'`, lalu mencatat jumlah baris yang terdampak jika `result.count > 0`.

> [!WARNING] Implementation Note
> Audit mendalam terhadap `ReviewScheduler`, `NotificationListener`, dan registrasi modul menemukan **6 celah operasional dan desain** yang wajib diwaspadai di lingkungan produksi:
>
> 1. **Orphan Event `review.reminder` (0 Listener Aktif & Tanpa `productName`)**: `sendReviewReminders()` memancarkan event `review.reminder`, tetapi **`NotificationListener` (`src/modules/notification/service/notification.listener.ts`) tidak memiliki handler `@OnEvent('review.reminder')` sama sekali** (0 listener di seluruh codebase). Event tersebut menguap begitu saja tanpa pernah mengirim Email, Push, maupun In-App Notification. Selain itu, payload yang dipancarkan hanya `{ userId, subOrderId, reminderType, timestamp }` — tidak menyertakan `productId` maupun `productName`, padahal satu `subOrderId` bisa berisi banyak produk!
> 2. **Logika Exact Match `daysSince === 3 / 14 / 25` + Sekuensial Sangat Rapuh**: Karena pemeriksaan memakai kesetaraan ketat (`===`) sekaligus syarat berantai (`remindersSent === 0 → 1 → 2`), apabila server sempat *restart*, *deploy*, atau *downtime* tepat pada pukul `00:00` di hari ke-3:
>    - Pengingat `D3` terlewat sehingga `remindersSent` tetap `0`.
>    - Pada hari ke-14, syarat `el.remindersSent === 1` gagal! Pada hari ke-25, syarat `el.remindersSent === 2` juga gagal!
>    - Akibatnya, **1 kali cron tengah malam yang terlewat membatalkan seluruh sisa pengingat (D+3, D+14, dan D+25) secara permanen** untuk tiket tersebut. Seharusnya digunakan rentang (`daysSince >= 3 && remindersSent < 1`, dst.).
> 3. **Tidak Ada Paginasi & Tidak Ada Filter `expiresAt > now` pada `sendReviewReminders()`**: Query `findMany({ where: { status: 'PENDING' } })` memuat **seluruh** baris `PENDING` ke memori sekaligus (*unbounded query*) tanpa `take`/cursor batching, dan karena job ini berjalan pukul `00:00` (1 jam *sebelum* `markExpiredEligibilities` pukul `01:00`), tiket yang sudah melewati `expiresAt` ikut dimuat ke memori dan diperiksa.
> 4. **Sesi `COMPLETED`, `FAILED`, `ABORTED`, dan `COMPLETING` Tidak Pernah Dibersihkan**: `cleanupExpiredVideoSessions()` hanya menyaring `status: { in: ['INITIATED', 'UPLOADING'] }`. Baris `video_upload_sessions` berstatus `COMPLETED`, `FAILED`, `ABORTED`, maupun sesi `COMPLETING` yang macet (*stuck*) akibat server crash saat menyelesaikan upload **tidak pernah dihapus** dan akan menumpuk selamanya di PostgreSQL (serta part `COMPLETING` yang macet tidak pernah di-abort di MinIO).
> 5. **Zero Redis Distributed Lock untuk Horizontal Scaling**: Tidak satu pun dari 3 cron job di `ReviewScheduler` menggunakan kunci terdistribusi Redis (misalnya `SET lock:review:cron:... NX EX ...`). Jika monolith dijalankan lebih dari 1 replika/pod secara horizontal, seluruh replika akan mengeksekusi ketiga job secara bersamaan: mengirim notifikasi pengingat ganda (saat listener nanti aktif), memanggil `abortVideoUpload` ganda ke File Gateway, dan saling berebut lock DB.
> 6. **Duplikasi `ScheduleModule.forRoot()` di `ReviewModule` & `VendorModule`**: `ScheduleModule.forRoot()` dipanggil berulang kali di dalam modul fitur (`src/modules/review/review.module.ts` baris 24 dan `src/modules/vendor/vendor.module.ts` baris 46), alih-alih didaftarkan satu kali terpusat di `AppModule`. Pada NestJS, memanggil `.forRoot()` di banyak modul fitur merupakan anti-pattern yang berisiko menggandakan instansiasi scheduler atau memicu perilaku tak terduga saat *hot-reload* dan pengujian integrasi.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | Dampak Operasional | Mitigasi / Pemulihan |
|---|---|---|---|
| Server sedang down/deploy saat pukul `00:00` | Job `sendReviewReminders` tidak jalan pada hari tersebut | Tiket di hari ke-3 kehilangan `D3`, dan otomatis kehilangan `D14` & `D25` (Implementation Gap #2) | Ubah kondisi menjadi rentang (`>=`) dan tidak berantai pada `remindersSent`. |
| File Gateway down saat `cleanupExpiredVideoSessions` pukul `:00` | `.catch(() => null)` menelan error abort, lalu baris DB tetap dihapus oleh `deleteMany()` | Baris DB hilang, tetapi potongan multipart di MinIO menjadi *orphan* permanen karena `uploadId` sudah terhapus dari DB | Hanya hapus baris DB jika `abortVideoUpload` berhasil atau File Gateway mengembalikan `NoSuchUpload`, atau aktifkan S3/MinIO Lifecycle Rule (auto-abort incomplete multipart upload setelah 2 hari). |
| Satu item gagal di-update pada `sendReviewReminders` | `try/catch` per item mencatat `logger.error` dan melanjutkan item berikutnya | Item lain tetap diproses; item gagal tidak menaikkan `remindersSent` | Diperiksa ulang jika logika diubah ke rentang `>=`. |
| Pembeli mencoba mengulas tiket yang `expiresAt < now` antara jam `00:00–00:59` (sebelum cron `01:00`) | `ReviewService.createReview()` melakukan pengecekan `expiresAt < now` dan memperbarui `status` ke `EXPIRED` secara *lazy* | Keamanan bisnis tetap terjaga meskipun cron `01:00` belum jalan | `markExpiredEligibilities` tetap menandai sisa tiket yang tidak diakses pembeli. |
| Beberapa pod monolith aktif bersamaan | Semua pod menjalankan 3 cron secara serentak | Eksekusi ganda `review.reminder` dan `abortVideoUpload` | Wajib pasang Redis distributed lock sebelum multi-replica deployment. |

---

## 5. Concurrency & Race Conditions

1. **Multi-Instance Cron Execution (Tanpa Distributed Lock)**:
   - Pada deployment > 1 replika, Pod A dan Pod B sama-sama menjalankan `sendReviewReminders()` pada `00:00:00`, membaca `remindersSent = 0`, lalu keduanya memancarkan `review.reminder` sebelum salah satunya selesai mengeksekusi `update`.
   - Pada `cleanupExpiredVideoSessions()`, Pod A dan Pod B sama-sama mengambil daftar `expiredSessions` yang identik dan mengirim panggilan `POST /files/video/multipart/abort` ganda ke File Gateway.
2. **Interaksi `cleanupExpiredVideoSessions` vs Unggahan Video yang Baru Selesai Tepat di Jam ke-24**:
   - Jika pengguna memanggil `POST /video/complete` tepat saat `cleanupExpiredVideoSessions()` baru saja membaca sesi berstatus `UPLOADING` dengan `expiresAt < now`, cron dapat membatalkan `uploadId` di File Gateway dan menghapus baris `video_upload_sessions` ketika proses `/complete` sedang berjalan.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Semua aktivitas cron tercatat melalui NestJS `Logger` dengan konteks `ReviewScheduler`:
  - `Running daily review reminder job...` & `Sent ${sentCount} review reminders.`
  - `Running hourly cleanup for expired video upload sessions...` & `Cleaned up ${result.count} expired video sessions.`
  - `Running daily job to mark expired review eligibilities...` & `Marked ${result.count} review eligibilities as EXPIRED.`
- **Domain Events**:
  - `review.reminder` — dipancarkan oleh `sendReviewReminders()`. **Status saat ini: Orphan (0 consumer)**.
  - Payload aktual: `{ userId, subOrderId, reminderType: 'D3' | 'D14' | 'D25', timestamp }`.
- **Sinyal Monitoring**:
  - Pantau log error `Error executing daily review reminder job`, `Error cleaning up expired video upload sessions`, dan `Error marking expired review eligibilities`.
  - Pantau pertumbuhan ukuran tabel `video_upload_sessions` (karena status `COMPLETED`/`FAILED`/`ABORTED` tidak pernah di-prune) dan total baris `PENDING` di `review_eligibilities`.
  - Pastikan timezone OS/container server konsisten (`TZ=Asia/Jakarta` vs `UTC`) karena `@nestjs/schedule` secara default memakai timezone lokal host container untuk `EVERY_DAY_AT_MIDNIGHT` dan `EVERY_DAY_AT_1AM`.

---

## 7. Referensi Silang

- Penerbitan awal tiket `ReviewEligibility`: [Hak Ulas & Self-Healing](./eligibility-and-self-healing.md)
- Pembuatan & manajemen sesi video multipart: [Pipeline Unggah Media Ulasan](./media-upload-pipeline.md)
- Kontrak Event `review.reminder`: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Operasional & Retensi Data Review: [Data Privacy & Operations](../40-security/data-privacy-and-operations.md)
- Skema `ReviewEligibility` & `VideoUploadSession`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kunci Redis & Rekomendasi Distributed Lock: [Redis Keys](../10-data-model/redis-keys.md)
- Pitfall Cron & Seeding: [Common Pitfalls](../50-guides/common-pitfalls.md)
