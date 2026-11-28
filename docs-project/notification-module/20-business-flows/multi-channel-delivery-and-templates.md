---
title: Alur Bisnis Pengiriman Multi-Kanal & Mesin Template
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/notification/service/device.service.ts
  - templates/email/base.hbs
  - templates/email/partials/header.hbs
  - templates/email/partials/footer.hbs
---

# Alur Bisnis Pengiriman Multi-Kanal & Mesin Template

Dokumen ini menjelaskan tahap eksekusi setelah baris `NotificationDelivery` dibuat: bagaimana `ChannelDispatcherService` merutekan setiap kanal (*Email*, *Push FCM*, *In-App*, serta stub *SMS/WhatsApp*), bagaimana `EmailService` menjalankan pola 5-driver strategy, bagaimana `EmailTemplateService` merender template Handlebars 3-tier dengan 15 custom helpers, serta bagaimana kegagalan dan *Dead Letter Queue* (`NotificationDLQ`) ditangani.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mengubah satu objek notifikasi bisnis menjadi kiriman nyata ke berbagai kanal sesuai preferensi pengguna, dengan tampilan email HTML responsif beridentitas Larisin serta pencatatan status pengiriman yang teraudit di `notification_deliveries`.
- **Komponen Terlibat**:
  - `ChannelDispatcherService`: Orkestrator pengiriman dan penanganan kegagalan.
  - `EmailService` & `EmailTemplateService`: Pengiriman email 5-driver (Nodemailer) + mesin template Handlebars.
  - `PushService` & `DeviceService`: Pengiriman multicast FCM + pembersihan token tidak valid.
  - `InAppService`: Publikasi payload JSON ke Redis Pub/Sub `notif:live:{userId}`.
- **Prakondisi**:
  - Baris `Notification` dan `NotificationDelivery` (`status = QUEUED`) sudah tersimpan di PostgreSQL.
  - Untuk email produksi, `MAIL_DRIVER` dan kredensial SMTP/provider terpasang di `.env`; bila tidak, sistem otomatis jatuh ke driver `console`.
  - Untuk email berbasis file `.hbs`, folder `templates/email/` dapat ditemukan dari salah satu dari 5 kandidat path `getTemplatesDir()`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Disp as ChannelDispatcherService
    participant DB as PostgreSQL (larisin_notifications)
    participant ETS as EmailTemplateService
    participant ES as EmailService (Nodemailer)
    participant PS as PushService (FCM)
    participant Dev as DeviceService
    participant IAS as InAppService (Redis)

    Note over Disp: Dipicu asinkron via setImmediate()
    Disp->>DB: SELECT notification_deliveries WHERE id = deliveryId
    Disp->>DB: UPDATE status = SENDING, attemptCount += 1, lastAttemptAt = now()

    alt channel === EMAIL
        Disp->>Disp: Resolusi recipient (overrideEmail -> customerEmail -> vendorEmail -> userEmail -> email -> to)
        alt recipient kosong
            Disp->>DB: UPDATE status = SKIPPED, failureReason = "No recipient email..."
        else recipient ada
            Disp->>ES: sendWithTemplate({ to, type, data })
            ES->>ETS: render(type, data)
            ETS->>DB: findUnique(notification_templates, where: { type })
            Note right of ETS: Tier 1 DB -> Tier 2 templates/email/{type}.hbs -> Tier 3 Inline HTML
            ETS-->>ES: { subject, html }
            ES->>ES: Kirim via Transporter (atau Console Log jika fallback)
            ES-->>Disp: { messageId }
            Disp->>DB: UPDATE status = SENT, sentAt = now(), providerMessageId
        end
    else channel === PUSH
        Disp->>PS: send({ userId, title, body, data })
        PS->>Dev: getActiveTokens(userId)
        alt tokens.length === 0
            PS-->>Disp: { sent: 0, failed: 0 }
            Disp->>DB: UPDATE status = SKIPPED
        else Firebase Uninit (this.messaging === null)
            Note right of PS: BUG P1: Fake-Success! Return { sent: tokens.length, failed: 0 }
            PS-->>Disp: { sent: tokens.length, failed: 0 }
            Disp->>DB: UPDATE status = SENT, providerResponse
        else Firebase Initialized
            PS->>PS: messaging.sendEachForMulticast(...)
            PS->>Dev: removeInvalidTokens(invalidTokens)
            PS-->>Disp: { sent, failed, invalidTokens }
            Disp->>DB: UPDATE status = SENT/SKIPPED, providerResponse
        end
    else channel === IN_APP
        Disp->>IAS: storeAndPublish(notificationId, userId, data)
        IAS->>IAS: Redis PUBLISH notif:live:{userId} (0 subscribers)
        Disp->>DB: UPDATE status = DELIVERED, deliveredAt = now()
    else channel === SMS atau WHATSAPP
        Note over Disp: Tidak ada branch else-if -> status macet di SENDING!
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Email: 5-Driver Strategy Pattern (`EmailService`)

Pada konstruktor `EmailService`, driver dibaca dari `MAIL_DRIVER` (default `'smtp'`, lowercase):

| Driver (`MAIL_DRIVER`) | Host SMTP | Default Port | `secure` | `auth.user` | `auth.pass` |
|---|---|---|---|---|---|
| `smtp` *(default)* | `SMTP_HOST` | `SMTP_PORT` atau `587` | `false` | `SMTP_USER` atau `'smtp'` | `apiKey` *(bug!)* atau `SMTP_PASS` |
| `resend` | `smtp.resend.com` | `SMTP_PORT` atau `465` | `true` | `SMTP_USER` atau `'resend'` | `RESEND_API_KEY` (prioritas pertama) |
| `brevo` | `smtp-relay.brevo.com` | `SMTP_PORT` atau `587` | `false` | `SMTP_USER` atau `'brevo'` | `apiKey` atau `SMTP_PASS` |
| `sendgrid` | `smtp.sendgrid.net` | `SMTP_PORT` atau `587` | `false` | `'apikey'` | `apiKey` atau `SMTP_PASS` |
| `console` *(atau fallback)* | Tidak membuat transporter | — | — | — | Hanya log `[CONSOLE EMAIL]`, return `console-{timestamp}` |

Fallback otomatis ke `console` aktif bila `driver === 'console'`, atau tidak ada `apiKey` maupun `SMTP_HOST`, atau `host` kosong. Alamat pengirim (`from`) diambil dari `options.from || EMAIL_FROM || 'no-reply@larisin.com'`.

### 3.2 Mesin Template Handlebars 3-Tier Fallback (`EmailTemplateService`)

1. **Resolusi Direktori Template (`getTemplatesDir()`)**: Mengecek 5 kandidat berurutan: `process.env.EMAIL_TEMPLATES_DIR`, `./templates/email`, `./larisin-monolith/templates/email`, `../templates/email`, `../larisin-monolith/templates/email`.
2. **Partials & Layout Base**: Dimuat sekali per lifecycle proses (`partialsLoaded = true`): `partials/header.hbs`, `partials/footer.hbs`, dan `base.hbs` (membungkus `{{{body}}}` serta `currentYear`).
3. **Urutan 3-Tier Fallback**:
   - **Tier 1 (Database)**: `prisma.notificationTemplate.findUnique({ where: { type } })`. Catatan: query ini **tidak memfilter `isActive: true`**.
   - **Tier 2 (File `.hbs`)**: Mengonversi enum `NotificationType` menjadi kebab-case (contoh: `ORDER_NEW_SELLER` → `order-new-seller.hbs`) dan membaca file dari disk.
   - **Tier 3 (Inline HTML Generik)**: Blok HTML sederhana berisi `{{title}}`, `{{body}}`, dan tombol opsional `{{actionUrl}}`.
4. **Daftar Lengkap 15 Custom Handlebars Helpers**:
   - Format: `formatRupiah` (IDR `id-ID`, 0 desimal), `formatDate` (format Indonesia `Asia/Jakarta` + `' WIB'`), `json` (`JSON.stringify(..., null, 2)`).
   - Logika & Perbandingan: `eq` (case-insensitive untuk string), `neq`, `or`, `and`, `gt`, `gte`, `lt`, `lte`.
   - Aritmetika & String: `multiply`, `add`, `defaultVal`, `concat`.

### 3.3 Push Notification (`PushService`) & In-App (`InAppService`)

- **Push FCM**: Membaca seluruh token aktif milik `userId` (`isActive: true` dan `expiresAt` null atau di masa depan). Bila `firebase-admin` aktif, mengirim multicast dengan payload data `{ ...options.data, clickAction: 'FLUTTER_NOTIFICATION_CLICK' }` lalu menghapus token yang mengembalikan error `messaging/registration-token-not-registered` atau `messaging/invalid-registration-token` melalui `DeviceService.removeInvalidTokens()`.
- **In-App**: Karena baris inbox sudah ditulis di `notifications` sebelum dispatch, `InAppService.storeAndPublish()` hanya menerbitkan JSON ke channel Redis `notif:live:{userId}`, lalu `ChannelDispatcherService` menandai delivery sebagai `DELIVERED`.

### 3.4 Kegagalan Pengiriman & Dead Letter Queue (`handleDeliveryFailure`)

Ketika provider melempar error, `handleDeliveryFailure()` menghitung `isFinalAttempt = delivery.attemptCount >= delivery.maxAttempts` dan jadwal backoff `Date.now() + Math.pow(5, delivery.attemptCount - 1) * 60000` (1 menit, 5 menit, 25 menit), mengupdate baris `NotificationDelivery` ke `FAILED`, dan menulis ke `notification_dlq` bila `isFinalAttempt === true`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Aktual Sistem | Dampak |
|---|---|---|
| `MAIL_DRIVER=smtp` tetapi `RESEND_API_KEY` masih ada di `.env` | `pass: apiKey \|\| SMTP_PASS` memakai `RESEND_API_KEY` | Autentikasi SMTP custom gagal karena password tertimpa API key driver lain |
| `MAIL_DRIVER=smtp` memakai port SMTPS `465` | `secure: this.driver === 'resend'` memaksa `secure: false` | Handshake TLS gagal pada server SMTP port 465 selain Resend |
| Subject email memuat karakter `&`, `'`, atau `"` (mis. `Syarat & Ketentuan` atau nama toko `Maju & Jaya`) | `handlebars.compile(subjectTemplate)(data)` melakukan HTML-escaping default | Subject email tampil mentah sebagai `Maju &amp; Jaya` di inbox penerima |
| Pengiriman email bervolume tinggi | File `.hbs` body dibaca ulang dari disk (`fs.readFile`) dan dikompilasi ulang (`handlebars.compile`) pada **setiap** pengiriman (hanya `base.hbs` yang di-cache) | I/O disk & CPU overhead berulang |
| Link tombol CTA di dalam `.hbs` | Domain `https://larisin.com` dan `https://vendor.larisin.com` di-hardcode di dalam file `.hbs` & `footer.hbs` | Tidak mengikuti env staging/development (`FRONTEND_URL`) |
| `PushService.send()` dipanggil saat Firebase belum diinisialisasi | Mengembalikan `{ sent: tokens.length, failed: 0 }` | **Fake-Success**: tercatat `SENT` di DB padahal 0 push terkirim |
| Kanal `SMS` atau `WHATSAPP` dimasukkan ke `channels` | Tidak ada cabang `else if` di `processDelivery()` | Baris `NotificationDelivery` macet permanen di `DeliveryStatus.SENDING` |
| Email gagal dikirim (SMTP error) | Status menjadi `FAILED`, `nextRetryAt` terisi, tetapi tidak ada cron job | **Zero Auto-Retry**: `retryDelivery()` adalah *dead code* yang tidak pernah dipanggil |

> [!WARNING] Implementation Note: Bug Off-by-One pada Pemicu `NotificationDLQ` & Stale `attemptCount`
> Di `ChannelDispatcherService.processDelivery()` (baris 61–77), variabel `delivery` diambil dari `findUnique()` **sebelum** query `update({ data: { attemptCount: { increment: 1 } } })`, dan nilai return dari `update()` tidak disimpan kembali ke variabel `delivery`.
>
> Akibatnya, saat `catch` memanggil `handleDeliveryFailure(delivery, reason)`:
> - Pada percobaan ke-1 (`attemptCount` DB sudah menjadi `1`), `delivery.attemptCount` di memori masih **`0`**, sehingga formula `Math.pow(5, 0 - 1) * 60000` menghasilkan `nextRetryAt` sebesar **12 detik** (bukan 1 menit).
> - `isFinalAttempt` (`delivery.attemptCount >= 3`) baru bernilai `true` pada percobaan **ke-4** (bukan ke-3), itupun hanya jika suatu saat `retryDelivery()` dipanggil oleh scheduler.
> - Selain itu, `retryDelivery()` memanggil `processDelivery()` hanya dengan `{ title, body, actionUrl }` tanpa `templateData` dan tanpa `overrideEmail`, sehingga retry email akan selalu berakhir `SKIPPED`!

---

## 5. Concurrency & Race Conditions

1. **Isolasi Per Kanal via `setImmediate()`**:
   - Jika satu notifikasi memiliki 3 kanal (`EMAIL`, `PUSH`, `IN_APP`), ketiga pemrosesan `processDelivery()` dijadwalkan secara independen sehingga kegagalan SMTP tidak memengaruhi penandaan `DELIVERED` pada kanal `IN_APP`.
2. **Idempotency Guard di `processDelivery()`**:
   - Sebelum memproses, baris 64–69 memvalidasi `delivery.status === QUEUED || delivery.status === FAILED`. Namun karena cek + update ke `SENDING` bukan operasi atomik (`updateMany` bersyarat), pemanggilan paralel terhadap `deliveryId` yang sama dapat memicu pengiriman ganda.
3. **Startup Race pada `loadPartials()`**:
   - Flag `this.partialsLoaded` baru diset `true` setelah seluruh `await fs.readFile()` selesai; dua email pertama yang paralel saat cold-start bisa membaca partials bersamaan (aman karena `registerPartial` idempoten).

---

## 6. Observability, Audit & Domain Events

- **Jejak Delivery di PostgreSQL (`notification_deliveries`)**:
  - `EMAIL`: `status` (`SENT`/`SKIPPED`/`FAILED`), `providerMessageId`, `sentAt`, `failureReason`.
  - `PUSH`: `status` (`SENT`/`SKIPPED`/`FAILED`), `providerResponse: { sent, failed }`, `sentAt`.
  - `IN_APP`: `status` (`DELIVERED`), `deliveredAt`.
  - Catatan: kolom `recipientAddress` tidak pernah diisi meskipun tersedia di skema.
- **Startup Warning**:
  - `PushService`: `"Firebase Admin SDK is not initialized. Push notifications will not be sent."` selalu muncul pada boot monolith.
- **Console Email Log**:
  - `[CONSOLE EMAIL] To: ... | From: ... | Subject: "..."` tercetak saat `MAIL_DRIVER=console` atau SMTP belum dikonfigurasi.
- **Domain Events**: Tidak ada event baru yang dipancarkan oleh tahap delivery.

---

## 7. Referensi Silang

- Daftar Lengkap 26 File `.hbs` (23 Aktif + 3 Orphaned): [Cross-Module Notification Catalog](./cross-module-notification-catalog.md)
- Panduan Konfigurasi SMTP & Firebase Admin SDK: [Integrating OTP & Channels](../50-guides/integrating-otp-and-channels.md) · [Local Setup & Configuration](../50-guides/local-setup-and-configuration.md)
- Keputusan Arsitektur Mailer & Template: [ADR-0003 Five-Driver Strategy Mailer & Handlebars Templates](../90-decisions/ADR-0003-five-driver-strategy-mailer-and-handlebars-templates.md)
- Keputusan Arsitektur `setImmediate` & DLQ: [ADR-0005 In-Process setImmediate Dispatch & DLQ Schema Readiness](../90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md)
- Audit Keamanan & Pengiriman 2026: [2026 Notification Security & Delivery Audit](../99-history/2026-notification-security-and-delivery-audit.md)
