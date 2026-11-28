---
title: Panduan Menambah Tipe Notifikasi Baru & Menghubungkan Orphan Event
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/notification/schema.prisma
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/order/service/parent-order.service.ts
  - templates/email/base.hbs
---

# Panduan Menambah Tipe Notifikasi Baru & Menghubungkan Orphan Event

Panduan praktis ini menjelaskan langkah demi langkah cara menambahkan `NotificationType` baru **atau** menghubungkan *orphan event* yang sudah dipancarkan oleh modul lain (seperti `review.reminder` D3/D14/D25 dari `ReviewModule` atau `suborder.dispute_created` dari `OrderModule`) ke **Notification Module** dengan pola yang bersih dan bebas bug.

---

## Checklist Singkat 5 Langkah

1. **Periksa / perbarui enum `NotificationType`** di `src/prisma/notification/schema.prisma` (lalu generate & push schema).
2. **Buat template email Handlebars (`.hbs`)** di `templates/email/<kebab-case-type>.hbs` dan tambahkan default subject di `EmailTemplateService.getDefaultSubject()`.
3. **Pastikan payload produsen lengkap** (`userId` = ID user asli — **bukan `shopId`** — serta email penerima eksplisit).
4. **Tambahkan handler `@OnEvent` di `NotificationListener`** lengkap dengan `try/catch`, kunci idempotency deterministik, dan `overrideEmail` eksplisit.
5. **Verifikasi dengan unit test (`node:test`) dan pengujian lokal**.

---

## Langkah 1: Periksa atau Tambahkan `NotificationType` di Prisma Schema

Buka `src/prisma/notification/schema.prisma` dan cek apakah enum `NotificationType` sudah memuat tipe yang Anda butuhkan:

- Untuk `review.reminder`, tipe **`REVIEW_REMINDER_D3`**, **`REVIEW_REMINDER_D14`**, dan **`REVIEW_REMINDER_D25`** **sudah ada** di `schema.prisma:33-35` (tidak perlu migrasi enum!).
- Untuk `suborder.dispute_created`, Anda perlu menambahkan enum baru, misalnya `ORDER_DISPUTE_CREATED`:

```prisma
enum NotificationType {
  // ... enum lain yang sudah ada
  ORDER_CANCELLED
  ORDER_DISPUTE_CREATED
  ORDER_NEW_SELLER
  // ...
}
```

Jika Anda mengubah `schema.prisma`, jalankan ulang generator dan push database:

```powershell
# Windows PowerShell
pnpm run prisma:generate
$env:PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public"
npx.cmd prisma db push --schema=src/prisma/notification/schema.prisma
```

```bash
# Bash / macOS / Linux
pnpm run prisma:generate
PRISMA_DB_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public" \
  npx prisma db push --schema=src/prisma/notification/schema.prisma
```

---

## Langkah 2: Buat Template Email `.hbs` & Default Subject

`EmailTemplateService.render()` (`email-template.service.ts:180`) otomatis memetakan nama enum ke nama file *kebab-case*:

- `REVIEW_REMINDER_D3` → `templates/email/review-reminder-d3.hbs`
- `ORDER_DISPUTE_CREATED` → `templates/email/order-dispute-created.hbs`

Template body otomatis dibungkus ke dalam `templates/email/base.hbs` (yang sudah menyediakan header & footer partial). Anda dapat memakai helper bawaan `formatRupiah`, `formatDate`, `eq`, `defaultVal`, dan `concat`.

### Contoh Template `templates/email/order-dispute-created.hbs`

```handlebars
<div style="padding: 8px 0;">
  <span class="badge badge-warning">Komplain Pesanan</span>
  <h2 style="margin-top: 12px; color: #0f172a;">Pengajuan Komplain Pesanan #{{orderNumber}}</h2>
  <p style="color: #475569; font-size: 14px; line-height: 1.6;">
    Halo <strong>{{defaultVal recipientName "Pengguna Larisin"}}</strong>,
    terdapat pengajuan komplain/retur untuk pesanan <strong>#{{orderNumber}}</strong>.
  </p>

  <div class="info-box" style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin: 16px 0;">
    <p style="margin: 4px 0;"><strong>Alasan:</strong> {{defaultVal reason "Kendala produk"}}</p>
    <p style="margin: 4px 0;"><strong>Nominal Pengajuan:</strong> {{formatRupiah refundAmount}}</p>
    <p style="margin: 4px 0;"><strong>Batas Respons:</strong> {{formatDate deadline}}</p>
  </div>

  {{#if actionUrl}}
    <div style="margin-top: 20px;">
      <a href="{{actionUrl}}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">
        Tinjau Komplain Sekarang
      </a>
    </div>
  {{/if}}
</div>
```

Selanjutnya, daftarkan default subject di `EmailTemplateService.getDefaultSubject()` (`src/modules/notification/service/channels/email/email-template.service.ts:237-277`):

```ts
ORDER_DISPUTE_CREATED: '[Larisin] Pengajuan Komplain Pesanan #{{orderNumber}}',
REVIEW_REMINDER_D14: '[Larisin] Masih Ada Waktu untuk Mengulas Pesananmu!',
REVIEW_REMINDER_D25: '[Larisin] Kesempatan Terakhir Mengulas Pesanan #{{orderNumber}}',
```

> [!TIP] Pengujian Tanpa Membuat File `.hbs`
> Jika file `.hbs` belum dibuat, `EmailTemplateService` memiliki fallback HTML generik (`email-template.service.ts:186-196`) yang merender `{{title}}`, `{{body}}`, dan tombol `{{actionUrl}}`. Namun untuk produksi, selalu buat file `.hbs` khusus agar visual konsisten dengan desain brand Larisin.

---

## Langkah 3: Verifikasi Payload di Modul Produsen

Sebelum menulis listener, periksa payload yang dipancarkan produsen! Dua aturan emas yang wajib dipenuhi:

1. **Gunakan `userId` milik user asli — JANGAN pernah kirim `shopId` sebagai `userId`!**
   Notifikasi in-app hanya bisa dibaca oleh `GET /api/v1/notifications` jika `notifications.userId === req.user.userId`. Jika targetnya adalah pemilik toko (*seller*), sertakan field eksplisit `sellerUserId` (hasil resolusi `shop.userId`) dan `vendorEmail` dari `VENDOR_CONTRACT` / `USER_CONTRACT`.
2. **Sertakan email penerima eksplisit** (`customerEmail` untuk pembeli, `vendorEmail` untuk penjual) agar `ChannelDispatcherService` tidak menandai email sebagai `SKIPPED`.

Contoh pemeriksaan untuk `review.reminder` (`src/modules/review/service/review.scheduler.ts:53-58`):

```ts
// Saat ini review.scheduler.ts mengirim:
this.eventEmitter.emit('review.reminder', {
  userId: el.userId,
  subOrderId: el.subOrderId,
  reminderType, // 'D3' | 'D14' | 'D25'
  timestamp: new Date().toISOString(),
});
// Tips: tambahkan `customerEmail` (lookup via USER_CONTRACT) jika ingin channel EMAIL aktif,
// atau kirim hanya [NotificationChannel.IN_APP, NotificationChannel.PUSH] bila email tidak tersedia.
```

---

## Langkah 4: Tambahkan `@OnEvent` Handler di `NotificationListener`

Tambahkan handler di `src/modules/notification/service/notification.listener.ts` dengan **4 standar wajib**:

1. **Bungkus dalam `try/catch`** agar error tidak menjadi *unhandled promise rejection* di `EventEmitter2`.
2. **Kunci `idempotencyKey` deterministik** (misal `REVIEW_REMINDER:${event.subOrderId}:${event.reminderType}`) — **hindari** `Date.now()` pada event yang seharusnya hanya terkirim sekali.
3. **Jangan bergantung pada fallback silang `customerEmail`/`vendorEmail`** — kirim alamat email eksplisit sesuai penerima.
4. **Pilih `NotificationCategory` yang tepat**:
   - `TRANSACTIONAL` (pesanan, pembayaran, pencairan, komplain)
   - `SECURITY` (OTP, alert keamanan, suspend — menembus mode `isMuted`)
   - `REMINDER` (pengingat ulasan — menghormati toggle preferensi user!)
   - `SYSTEM` / `MARKETING`

### Contoh A — Menghubungkan Orphan Event `review.reminder` (D3 / D14 / D25)

```ts
@OnEvent('review.reminder')
async handleReviewReminder(event: {
  userId: string;
  subOrderId: string;
  reminderType: 'D3' | 'D14' | 'D25';
  customerEmail?: string;
  actionUrl?: string;
  timestamp?: string;
}) {
  try {
    const typeMap: Record<'D3' | 'D14' | 'D25', NotificationType> = {
      D3: NotificationType.REVIEW_REMINDER_D3,
      D14: NotificationType.REVIEW_REMINDER_D14,
      D25: NotificationType.REVIEW_REMINDER_D25,
    };
    const notifType = typeMap[event.reminderType] ?? NotificationType.REVIEW_REMINDER_D3;

    const channels: NotificationChannel[] = [
      NotificationChannel.IN_APP,
      NotificationChannel.PUSH,
    ];
    if (event.customerEmail) {
      channels.unshift(NotificationChannel.EMAIL);
    }

    await this.notificationService.createAndDispatch({
      userId: event.userId,
      type: notifType,
      category: NotificationCategory.REMINDER,
      priority: NotificationPriority.TRANSACTIONAL,
      channels,
      idempotencyKey: `REVIEW_REMINDER:${event.subOrderId}:${event.reminderType}`,
      title: 'Yuk, Berikan Ulasan untuk Pesananmu!',
      body: `Bagikan pengalaman belanjamu untuk pesanan #${event.subOrderId} agar membantu pembeli lain.`,
      actionUrl: event.actionUrl || `/orders/${event.subOrderId}/review`,
      sourceService: 'review-service',
      referenceType: 'ORDER',
      referenceId: event.subOrderId,
      templateData: {
        ...event,
        orderNumber: event.subOrderId,
      },
      overrideEmail: event.customerEmail,
    });
  } catch (error) {
    this.logger.error(
      `Failed handling review.reminder for subOrder ${event?.subOrderId}: ${error instanceof Error ? error.message : String(error)}`,
      error instanceof Error ? error.stack : undefined,
    );
  }
}
```

### Contoh B — Menghubungkan `suborder.dispute_created` untuk Seller (Dengan `sellerUserId` Benar)

```ts
@OnEvent('suborder.dispute_created')
async handleSubOrderDisputeCreated(event: {
  subOrderId: string;
  parentOrderId: string;
  shopId: string;
  sellerUserId?: string;
  vendorEmail?: string;
  reason?: string;
  refundAmount?: number;
  deadline?: string;
}) {
  try {
    if (!event.sellerUserId) {
      this.logger.warn(
        `suborder.dispute_created missing sellerUserId for subOrder ${event.subOrderId}; skipping inbox dispatch.`,
      );
      return;
    }

    await this.notificationService.createAndDispatch({
      userId: event.sellerUserId, // WAJIB userId pemilik toko, BUKAN shopId!
      type: NotificationType.ORDER_DISPUTE_CREATED,
      category: NotificationCategory.TRANSACTIONAL,
      priority: NotificationPriority.TRANSACTIONAL,
      channels: [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      idempotencyKey: `ORDER_DISPUTE_CREATED:${event.subOrderId}:seller`,
      title: `Komplain Baru pada Pesanan #${event.subOrderId}`,
      body: `Pembeli mengajukan komplain: ${event.reason || 'Kendala produk'}. Harap tanggapi sebelum batas waktu.`,
      actionUrl: `/seller/orders/${event.subOrderId}/dispute`,
      sourceService: 'order-service',
      referenceType: 'ORDER',
      referenceId: event.subOrderId,
      templateData: {
        ...event,
        orderNumber: event.subOrderId,
      },
      overrideEmail: event.vendorEmail, // Eksplisit vendorEmail, TANPA fallback ke customerEmail
    });
  } catch (error) {
    this.logger.error(
      `Failed handling suborder.dispute_created for ${event?.subOrderId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
```

---

## Langkah 5: Verifikasi Lokal & Unit Test

1. Jalankan static check untuk memastikan tipe Prisma dan TypeScript valid:

```bash
pnpm run typecheck
pnpm run lint
```

2. Tulis unit test menggunakan `node:test` (lihat pola di [Panduan Pengujian](./testing.md)) yang memverifikasi:
   - `idempotencyKey` terbentuk sesuai format deterministik.
   - `userId` yang diteruskan ke `createAndDispatch()` adalah userId asli (bukan `shopId`).
   - Error di `createAndDispatch()` tertangkap `try/catch` dan tidak melempar *unhandled rejection*.
3. Trigger event di lingkungan lokal dengan `MAIL_DRIVER=console` atau Mailtrap Sandbox, lalu periksa baris baru pada tabel `notifications` dan `notification_deliveries`:

```sql
SELECT id, "userId", type, category, "idempotencyKey", "createdAt"
FROM notifications
ORDER BY "createdAt" DESC
LIMIT 5;

SELECT "notificationId", channel, status, "failureReason", "sentAt"
FROM notification_deliveries
ORDER BY "createdAt" DESC
LIMIT 5;
```

---

## Dokumen Terkait

- [Katalog Notifikasi Lintas Modul](../20-business-flows/cross-module-notification-catalog.md)
- [Pengiriman Multi-Channel & Template](../20-business-flows/multi-channel-delivery-and-templates.md)
- [Internal DI & Domain Events](../30-api-reference/internal-di-and-events.md)
- [Kesalahan Umum (Common Pitfalls)](./common-pitfalls.md)
