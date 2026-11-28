---
title: 12 Kesalahan Umum (Common Pitfalls) Notification Module
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/infrastructure/redis/redis.module.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# 12 Kesalahan Umum (*Common Pitfalls*) Notification Module

Daftar **12 jebakan nyata** yang terverifikasi langsung pada kode `larisin-monolith`, lengkap dengan pola **Bad vs Good** agar developer tidak mengulangi bug yang sama saat mengembangkan atau mengintegrasikan **Notification Module**.

---

## 1. Mengimpor `NotificationModule` Hanya untuk Mendapatkan `RedisService`

**Lokasi**: `src/core/infrastructure/redis/redis.module.ts`

- **Bad**: Mengimpor `NotificationModule` di modul dinamis/domain lain hanya karena file `redis.service.ts` berada di dalam folder `src/modules/notification/service/`. Ini memicu pengikatan tidak perlu terhadap `NotificationController`, `OtpController`, dan siklus `forwardRef` dengan `AuthModule`.
- **Good**: Langsung suntikkan `RedisService` di constructor karena `RedisModule` sudah terdaftar sebagai `@Global()` di `AppModule`.

```ts
// GOOD — Tidak perlu import NotificationModule di @Module({ imports: [...] })
constructor(private readonly redis: RedisService) {}
```

---

## 2. Menyimpan `shopId` ke Kolom `notifications.userId` untuk Notifikasi Seller

**Lokasi**: `src/modules/notification/service/notification.listener.ts:30,136,153,218`, `src/modules/order/service/parent-order.service.ts:816`

- **Bad**: Mengisi `userId: event.shopId` saat memanggil `notify()`. Karena `NotificationController` selalu melakukan query `where: { userId: req.user.userId }`, notifikasi tersebut **tidak pernah muncul** di Notification Center pemilik toko.
- **Good**: Resolusi `ownerUserId` (dari `shop.userId`) dan simpan `userId: event.sellerUserId` (simpan `shopId` di `templateData` atau `referenceId`).

```ts
// BAD
await this.notify({ ...event, userId: event.shopId }, ...);

// GOOD
await this.notify({ ...event, userId: event.sellerUserId }, ...);
```

---

## 3. Tidak Menyertakan `vendorEmail` Sehingga Email Seller Bocor ke `customerEmail` Pembeli

**Lokasi**: `src/modules/order/service/parent-order.service.ts:811,2854`, `src/modules/notification/service/notification.listener.ts:54-59`

- **Bad**: Produsen `order.new_seller` dan `suborder.cancel_requested` menyertakan `customerEmail` tetapi lupa menyertakan `vendorEmail`. Di `NotificationListener.notify()`, `overrideEmail` melakukan fallback `email || event.customerEmail || event.userEmail || event.vendorEmail || event.email` → **email operasional seller terkirim ke pembeli**!
- **Good**: Selalu sertakan `vendorEmail` pada event seller dan **jangan** lakukan fallback silang ke `customerEmail` untuk notifikasi yang ditujukan ke seller.

```ts
// GOOD — Pisahkan eksplisit sesuai target audiens
const targetEmail = audience === 'SELLER' ? event.vendorEmail : event.customerEmail;
```

---

## 4. Tidak Menyertakan `customerEmail` / `userEmail` pada Event Payment & Withdrawal

**Lokasi**: `src/modules/payment/service/payment-reconciliation.service.ts:281-299`, `src/modules/payment/service/payment-refund.service.ts:250`, `src/modules/vendor/service/withdrawal.service.ts:294`

- **Bad**: Memancarkan `payment.success`, `payment.failed`, `payment.expired`, `payment.refund_processed`, atau `vendor.withdrawal_requested` tanpa field email penerima. Akibatnya `ChannelDispatcherService` (`channel-dispatcher.service.ts:87-96`) selalu menandai email sebagai `DeliveryStatus.SKIPPED` dengan alasan `No recipient email specified`.
- **Good**: Sertakan `customerEmail` / `userEmail` di payload event dari produsen (atau lakukan lookup email melalui `USER_CONTRACT` sebelum dispatch).

---

## 5. Mengirim `totalAmount` Alih-Alih `amount` → Menghasilkan `RpNaN`

**Lokasi**: `src/modules/order/service/parent-order.service.ts:4304`, `src/modules/notification/service/notification.listener.ts:244`

- **Bad**: `ParentOrderService` memancarkan `payment.success` dengan field `totalAmount`, padahal `NotificationListener.handlePaymentSuccess` membaca `Number(event.amount).toLocaleString('id-ID')` → body notifikasi tampil sebagai **`RpNaN`**.
- **Good**: Standarkan nama field menjadi `amount` (numerik valid) dan tambahkan fallback defensif `Number(event.amount ?? event.totalAmount ?? 0)`.

```ts
// BAD
`Pembayaran sebesar Rp${Number(event.amount).toLocaleString('id-ID')}`

// GOOD
const amount = Number(event.amount ?? event.totalAmount ?? 0);
`Pembayaran sebesar Rp${(Number.isFinite(amount) ? amount : 0).toLocaleString('id-ID')}`;
```

---

## 6. Menggunakan `@Body() body: any` pada `PUT /api/v1/notifications/preferences` (Mass Assignment)

**Lokasi**: `src/modules/notification/controller/notification.controller.ts:64`, `src/modules/notification/service/notification.service.ts:171-177`

- **Bad**: Meneruskan `@Body() body: any` langsung ke `prisma.userNotificationPreference.upsert({ where: { userId }, update: data, create: { userId, ...data } })`. `ValidationPipe({ whitelist: true })` tidak bisa memfilter tipe `any`, sehingga field `id`, `userId`, atau kolom asing lolos ke Prisma.
- **Good**: Definisikan kelas `UpdateNotificationPreferencesDto` dengan dekorator `class-validator` eksplisit untuk tiap kolom boolean/nullable yang diizinkan.

```ts
// GOOD
export class UpdateNotificationPreferencesDto {
  @IsOptional() @IsBoolean() emailMarketing?: boolean;
  @IsOptional() @IsBoolean() pushReminder?: boolean;
  @IsOptional() @IsBoolean() isMuted?: boolean;
  @IsOptional() @IsISO8601() mutedUntil?: string | null;
}
```

---

## 7. Membiarkan Handlebars Melakukan HTML-Escaping pada Subjek Email

**Lokasi**: `src/modules/notification/service/channels/email/email-template.service.ts:213-214`

- **Bad**: Mengompilasi subjek email dengan `handlebars.compile(subjectTemplate)` default. Nama toko seperti `Toko Maju & Jaya` atau `D'Coffee` akan berubah menjadi `Toko Maju &amp; Jaya` / `D&#x27;Coffee` di kotak masuk email karena header `Subject` berformat plain-text.
- **Good**: Gunakan `{ noEscape: true }` khusus kompilasi subject **sambil** membersihkan karakter `\r` dan `\n` untuk mencegah SMTP header injection.

```ts
// GOOD
const subjectCompiled = handlebars.compile(subjectTemplate, { noEscape: true });
const subject = subjectCompiled(data).replace(/[\r\n]+/g, ' ').trim();
```

---

## 8. Menyetel `MAIL_DRIVER=smtp` Sementara `RESEND_API_KEY` Masih Ada di `.env`

**Lokasi**: `src/modules/notification/service/channels/email/email.service.ts:26-29,56`

- **Bad**: Meninggalkan `RESEND_API_KEY`, `BREVO_API_KEY`, atau `SENDGRID_API_KEY` terisi di `.env` saat ingin menguji Mailtrap (`MAIL_DRIVER=smtp`). Baris `pass: apiKey || this.config.get('SMTP_PASS')` akan memakai API key provider lain sebagai password SMTP Mailtrap → autentikasi gagal!
- **Good**: Hapus/komentari API key driver lain saat memakai `MAIL_DRIVER=smtp`, dan refactor `initializeTransporter()` agar memakai `switch (this.driver)` untuk memilih kredensial secara eksklusif.

---

## 9. Mempercayai Status `DeliveryStatus.SENT` pada Push Notification Tanpa `initializeApp()`

**Lokasi**: `src/modules/notification/service/channels/push/push.service.ts:9-10,30-31`

- **Bad**: Melihat `status = 'SENT'` di `notification_deliveries` (channel `PUSH`) dan mengasumsikan FCM sudah terkirim. Kenyataannya, saat `this.messaging === null`, `PushService.send()` mengembalikan `{ sent: tokens.length, failed: 0 }` tanpa memanggil Google FCM sama sekali.
- **Good**: Inisialisasi `firebase-admin` di `onModuleInit()` dan kembalikan `{ sent: 0, failed: 0 }` (agar delivery tercatat `SKIPPED`) bila kredensial Firebase tidak tersedia.

---

## 10. Cek Idempotency Redis Non-Atomik (`get` lalu `set`) pada Dual-Emit Event

**Lokasi**: `src/modules/notification/service/notification.service.ts:45-52`, `src/modules/vendor/service/withdrawal.service.ts:655-656`

- **Bad**: Melakukan `if (await redis.get(key)) return; await redis.set(key, 'processing', 86400);`. Ketika `WithdrawalService` memancarkan `withdrawal.completed` dan `vendor.withdrawal_success` secara berurutan pada tick yang sama, kedua handler bisa sama-sama membaca `null` lalu menabrak unique constraint `P2002` di PostgreSQL.
- **Good**: Gunakan operasi atomik Redis `SET key value EX 86400 NX` dan tangani `P2002` secara *graceful*.

```ts
// GOOD
const acquired = await this.redis
  .getClient()
  .set(redisKey, 'processing', 'EX', 24 * 60 * 60, 'NX');
if (acquired !== 'OK') return;
```

---

## 11. Memanggil `PATCH /api/notifications/:id/read` Tanpa Segmen `/v1` di Klien B2B

**Lokasi**: `src/main.ts:36` (`app.setGlobalPrefix('api/v1')`) vs integrasi B2B frontend

- **Bad**: Memanggil `/api/notifications/:id/read` (kurang `/v1`) pada klien B2B sehingga server selalu mengembalikan `404 Not Found` dan badge notifikasi gagal diperbarui.
- **Good**: Selalu gunakan base URL terstandarisasi `/api/v1/notifications/:id/read` melalui instance HTTP client pusat (Axios/fetch wrapper). Lihat detail integrasi di [UI Notification Center B2B](../60-frontend-integration/b2b-notification-center-ui.md).

---

## 12. Handler `@OnEvent` Async Tanpa `try/catch`

**Lokasi**: `src/modules/notification/service/notification.listener.ts:63-545`

- **Bad**: Mengembalikan promise langsung dari method `@OnEvent` tanpa penanganan error (`return this.notify(...)`). Ketika dipicu oleh `eventEmitter.emit(...)` (fire-and-forget), error Prisma/Redis tidak tertangkap oleh pemanggil dan berisiko menjadi *unhandled promise rejection*.
- **Good**: Selalu bungkus tubuh setiap handler `@OnEvent` (atau method helper `notify()`) dengan `try/catch` yang mencatat log error terstruktur beserta `eventName` dan `referenceId`.

```ts
// GOOD
private async notify(...) {
  try {
    await this.notificationService.createAndDispatch({ ... });
  } catch (error) {
    this.logger.error(
      `Notification dispatch failed [${type}] key=${key}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
```

---

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 26 Item](../40-security/security-controls.md)
- [Menambah Tipe Notifikasi Baru](./adding-a-new-notification-type.md)
- [Panduan Pengujian](./testing.md)
- [Audit Orphan Events & Payload Gaps](../99-history/2026-cross-module-orphan-events-and-payload-gaps.md)
