---
title: ERD, Kamus Data & Kebijakan Database Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/notification/schema.prisma
  - src/modules/notification/repository/notification-prisma.service.ts
  - src/core/database/database-pool.helper.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/device.service.ts
---

# ERD, Kamus Data & Kebijakan Database Notification Module

Dokumen ini mendokumentasikan skema PostgreSQL aktual yang dimiliki **Notification Module** pada database terdedikasi `larisin_notifications` (`NOTIFICATION_DATABASE_URL`), mencakup Entity-Relationship Diagram (ERD), 6 model Prisma, 5 enum (termasuk seluruh 34 nilai `NotificationType`), konfigurasi connection pool, klasifikasi PII UU PDP, dan catatan utang skema (*schema debt*).

---

## 1. Entity-Relationship Diagram (ERD)

Dari 6 tabel di `src/prisma/notification/schema.prisma`, hanya `notifications` dan `notification_deliveries` yang memiliki relasi *foreign key* eksplisit (`1:N` dengan `onDelete: Cascade`). Empat tabel lainnya berdiri secara independen (*logical reference* melalui `userId`, `notificationId`, atau `type`).

```mermaid
erDiagram
    NOTIFICATION ||--o{ NOTIFICATION_DELIVERY : "has deliveries (CASCADE)"

    NOTIFICATION {
        string id PK "cuid()"
        string userId "Logical ref ke User/Shop/system/unregistered"
        NotificationType type
        NotificationCategory category
        NotificationPriority priority "default TRANSACTIONAL"
        string title "VarChar(200)"
        string body "Text (plaintext OTP tersimpan di sini!)"
        string imageUrl "nullable"
        string actionUrl "nullable"
        string sourceService
        string sourceEventId "nullable"
        string referenceId "nullable"
        string referenceType "nullable"
        string idempotencyKey UK
        boolean isRead "default false"
        datetime readAt "nullable"
        NotificationChannel[] requestedChannels
        datetime scheduledAt "nullable (unused)"
        datetime sentAt "nullable (unused)"
        datetime createdAt
        datetime updatedAt
    }

    NOTIFICATION_DELIVERY {
        string id PK "cuid()"
        string notificationId FK
        NotificationChannel channel "UK(notificationId, channel)"
        DeliveryStatus status "default QUEUED"
        string recipientAddress "nullable (unused)"
        string providerMessageId "nullable"
        json providerResponse "nullable"
        int attemptCount "default 0"
        int maxAttempts "default 3"
        datetime nextRetryAt "nullable"
        datetime lastAttemptAt "nullable"
        string failureReason "nullable"
        datetime queuedAt
        datetime sentAt "nullable"
        datetime deliveredAt "nullable"
        datetime failedAt "nullable"
        datetime createdAt
        datetime updatedAt
    }

    NOTIFICATION_TEMPLATE {
        string id PK "cuid()"
        NotificationType type UK "Schema debt: 1 template per type"
        NotificationChannel channel
        string subjectTemplate "nullable"
        string titleTemplate
        string bodyTemplate "Text"
        string language "default id"
        int version "default 1"
        boolean isActive "default true"
        string createdBy "nullable"
        string updatedBy "nullable"
        datetime createdAt
        datetime updatedAt
    }

    USER_NOTIFICATION_PREFERENCE {
        string id PK "cuid()"
        string userId UK
        boolean emailTransactional "default true"
        boolean emailSecurity "default true"
        boolean emailReminder "default true"
        boolean emailMarketing "default false"
        boolean emailSystem "default true"
        boolean pushTransactional "default true"
        boolean pushSecurity "default true"
        boolean pushReminder "default true"
        boolean pushMarketing "default false"
        boolean pushSystem "default true"
        boolean inAppTransactional "default true"
        boolean inAppSecurity "default true"
        boolean inAppReminder "default true"
        boolean inAppMarketing "default true"
        boolean inAppSystem "default true"
        boolean isMuted "default false"
        datetime mutedUntil "nullable"
        string notificationEmail "nullable (unused)"
        datetime createdAt
        datetime updatedAt
    }

    DEVICE_TOKEN {
        string id PK "cuid()"
        string userId
        string token UK
        string platform "ios | android | web"
        string deviceName "nullable"
        string appVersion "nullable"
        boolean isActive "default true"
        datetime lastUsedAt
        datetime expiresAt "nullable"
        datetime createdAt
        datetime updatedAt
    }

    NOTIFICATION_DLQ {
        string id PK "cuid()"
        string notificationId "nullable (logical ref)"
        NotificationChannel channel
        NotificationType type
        json payload
        string failureReason "Text"
        int attemptCount
        datetime lastAttemptAt
        boolean isResolved "default false"
        datetime resolvedAt "nullable"
        string resolvedBy "nullable"
        string resolutionNote "nullable"
        datetime createdAt
    }
```

---

## 2. Konfigurasi Database, Connection Pool & Seeding

| Properti | Nilai Aktual (Code-Verified) | Sumber Kode |
|---|---|---|
| **Database Engine** | PostgreSQL 16 (Dedicated DB: `larisin_notifications`) | `src/prisma/notification/schema.prisma` |
| **Environment Variable** | `NOTIFICATION_DATABASE_URL` | `src/modules/notification/repository/notification-prisma.service.ts` |
| **Prisma Client Output** | `@prisma/client-notification` (`engineType = "binary"`, Prisma 7 `@prisma/adapter-pg`) | `src/prisma/notification/schema.prisma` |
| **Max Pool Size** | `DB_POOL_MAX_NOTIFICATION` → fallback `DB_POOL_MAX_DEFAULT` → `defaultMax = 2` | `src/core/database/database-pool.helper.ts`, `NotificationPrismaService` |
| **Warm Standby Min Pool** | `DB_POOL_MIN_NOTIFICATION` → fallback `DB_POOL_MIN_DEFAULT` → `defaultMin = 1` | `src/core/database/database-pool.helper.ts` |
| **Idle & Connect Timeout** | `idleTimeoutMillis = 30000`, `connectionTimeoutMillis = 5000` | `src/core/database/database-pool.helper.ts` |
| **Slow Query Logger** | Aktif (`attachQueryPerformanceLogger(this, { moduleName: 'Notification' })`) | `NotificationPrismaService` |
| **Master Data Seeder** | **0 script seeder** — tabel `notification_templates` kosong secara default; email memakai fallback 26 file `.hbs` di `templates/email/` | Verifikasi `scripts/` & `EmailTemplateService` |

---

## 3. Kamus Enum (5 Enum Prisma)

### 3.1 `NotificationType` (34 Nilai Lengkap)

| Domain | Nilai Enum `NotificationType` | Total |
|---|---|---|
| **User & Auth (5)** | `USER_WELCOME`, `USER_PASSWORD_RESET`, `USER_EMAIL_VERIFICATION`, `USER_SECURITY_ALERT`, `USER_STAFF_INVITATION` | 5 |
| **Order (7)** | `ORDER_CREATED`, `ORDER_CONFIRMED`, `ORDER_SHIPPED`, `ORDER_ARRIVED`, `ORDER_COMPLETED`, `ORDER_CANCELLED`, `ORDER_NEW_SELLER` | 7 |
| **Payment (6)** | `PAYMENT_CREATED`, `PAYMENT_SUCCESS`, `PAYMENT_FAILED`, `PAYMENT_EXPIRED`, `PAYMENT_REFUND_INITIATED`, `PAYMENT_REFUND_SUCCESS` | 6 |
| **Review (5)** | `REVIEW_REMINDER_D3`, `REVIEW_REMINDER_D14`, `REVIEW_REMINDER_D25`, `REVIEW_RECEIVED`, `REVIEW_REPLY_RECEIVED` | 5 |
| **Vendor & Wallet (9)** | `VENDOR_REGISTERED`, `VENDOR_VERIFICATION_SUBMITTED`, `VENDOR_VERIFICATION_APPROVED`, `VENDOR_VERIFICATION_REJECTED`, `VENDOR_SUSPENDED`, `VENDOR_WALLET_DISBURSEMENT`, `VENDOR_WITHDRAWAL_SUCCESS`, `VENDOR_WITHDRAWAL_FAILED`, `VENDOR_ACCOUNT_VERIFIED` | 9 |
| **System (2)** | `SYSTEM_MAINTENANCE`, `SYSTEM_ANNOUNCEMENT` | 2 |

> [!NOTE] Catatan Pemakaian Enum
> Tidak seluruh 34 nilai enum memiliki listener atau template aktif saat ini (misalnya seluruh 5 tipe `REVIEW_*`, `SYSTEM_*`, `ORDER_CONFIRMED`, `ORDER_ARRIVED`, `PAYMENT_CREATED`, `PAYMENT_REFUND_INITIATED`, dan `VENDOR_ACCOUNT_VERIFIED` belum terhubung ke `NotificationListener`). Pemetaan lengkap 1-lawan-1 tersedia di [20-business-flows/cross-module-notification-catalog.md](../20-business-flows/cross-module-notification-catalog.md).

### 3.2 Empat Enum Pendukung

| Enum | Nilai Lengkap | Keterangan |
|---|---|---|
| **`NotificationCategory`** | `TRANSACTIONAL`, `SECURITY`, `REMINDER`, `SYSTEM`, `MARKETING` | Menentukan aturan filter preferensi. `SECURITY` selalu lolos meskipun `isMuted=true`; `TRANSACTIONAL` & `SECURITY` mengabaikan toggle per-kanal di kode saat ini. |
| **`NotificationChannel`** | `EMAIL`, `PUSH`, `IN_APP`, `SMS`, `WHATSAPP` | Hanya `EMAIL`, `PUSH`, dan `IN_APP` yang memiliki cabang pemrosesan di `ChannelDispatcherService`. `SMS` dan `WHATSAPP` belum diimplementasikan. |
| **`NotificationPriority`** | `CRITICAL`, `TRANSACTIONAL`, `MARKETING` | Default `TRANSACTIONAL`. `NotificationListener` memberi `CRITICAL` hanya bila `category === SECURITY`. Belum digunakan untuk antrean prioritas. |
| **`DeliveryStatus`** | `QUEUED`, `SENDING`, `SENT`, `DELIVERED`, `READ`, `FAILED`, `SKIPPED` | `EMAIL`/`PUSH` berakhir di `SENT` atau `SKIPPED`; `IN_APP` berakhir di `DELIVERED`; `READ` tidak pernah ditulis ke `notification_deliveries` (status baca hanya di `notifications.isRead`). |

---

## 4. Kamus Data Model (6 Tabel)

### 4.1 Model `Notification` (`notifications`)

Menyimpan rekaman utama setiap notifikasi beserta status baca inbox.

| Kolom | Tipe Prisma / SQL | Constraint / Default | Keterangan |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key notifikasi. |
| `userId` | `String` | Required | ID pemilik notifikasi. Bisa bernilai UUID user, `shopId` (bug seller in-app), `'system'` (fallback bila event tidak membawa `userId`), atau `'unregistered'` (OTP via `OtpService`). |
| `type` | `NotificationType` | Required | Jenis bisnis notifikasi (1 dari 34 enum). |
| `category` | `NotificationCategory` | Required | Kategori filter preferensi dan inbox. |
| `priority` | `NotificationPriority` | `@default(TRANSACTIONAL)` | Prioritas notifikasi. |
| `title` | `String` | `@db.VarChar(200)` | Judul notifikasi (maks 200 karakter). |
| `body` | `String` | `@db.Text` | Isi teks notifikasi. **Peringatan PII**: Untuk `OtpService`, kode OTP 6-digit plaintext ikut tersimpan di kolom ini. |
| `imageUrl` | `String?` | Nullable | URL gambar opsional untuk banner/thumbnail notifikasi. |
| `actionUrl` | `String?` | Nullable | Deep link / URL tujuan saat notifikasi diklik. |
| `sourceService` | `String` | Required | Nama modul sumber (`order-service`, `payment-service`, `user-service`, `vendor-service`, atau `'unknown'` untuk `OtpService`). |
| `sourceEventId` | `String?` | Nullable | ID event hulu opsional (tidak diisi oleh listener saat ini). |
| `referenceId` | `String?` | Nullable | ID entitas bisnis terkait (`parentOrderId`, `subOrderId`, `paymentId`, `shopId`, `withdrawalId`, `userId`). |
| `referenceType` | `String?` | Nullable | Tipe entitas (`ORDER`, `PAYMENT`, `USER`, `VENDOR`, `WITHDRAWAL`). |
| `idempotencyKey` | `String` | `@unique` | Kunci unik pencegah duplikasi di level database. |
| `isRead` | `Boolean` | `@default(false)` | Status baca untuk kotak masuk pengguna. |
| `readAt` | `DateTime?` | Nullable | Waktu saat pengguna menandai notifikasi terbaca. |
| `requestedChannels` | `NotificationChannel[]` | Required | Array PostgreSQL berisi kanal yang lolos filter preferensi. |
| `scheduledAt` | `DateTime?` | Nullable (**Dead Column**) | Tidak pernah ditulis maupun dibaca oleh kode aktual. |
| `sentAt` | `DateTime?` | Nullable (**Dead Column**) | Tidak pernah diperbarui oleh `NotificationService` maupun `ChannelDispatcherService`. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Timestamp audit standar. |

**Indeks Tabel `notifications`:**

- `@@unique([idempotencyKey])`
- `@@index([userId, isRead])` — mendukung `GET /unread-count` dan `PATCH /read-all`
- `@@index([userId, category])` — mendukung filter kategori di `GET /notifications`
- `@@index([userId, createdAt])` — mendukung pagination `orderBy: { createdAt: 'desc' }`
- `@@index([type])`, `@@index([referenceId])`, `@@index([scheduledAt])`

### 4.2 Model `NotificationDelivery` (`notification_deliveries`)

Mencatat eksekusi dan status pengiriman per kanal untuk satu `Notification`.

| Kolom | Tipe Prisma / SQL | Constraint / Default | Keterangan |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key delivery log. |
| `notificationId` | `String` | FK → `notifications.id` (`Cascade`) | Referensi ke induk notifikasi. |
| `channel` | `NotificationChannel` | Required | Kanal pengiriman (`EMAIL`, `PUSH`, `IN_APP`, dll.). |
| `status` | `DeliveryStatus` | `@default(QUEUED)` | Status pengiriman saat ini. |
| `recipientAddress` | `String?` | Nullable (**Dead Column**) | Tidak pernah diisi oleh `ChannelDispatcherService`. |
| `providerMessageId` | `String?` | Nullable | `messageId` dari Nodemailer (atau `console-{timestamp}`). |
| `providerResponse` | `Json?` | Nullable | Diisi `{ sent, failed }` pada kanal `PUSH`. |
| `attemptCount` | `Int` | `@default(0)` | Jumlah percobaan pengiriman (`increment: 1` sebelum eksekusi). |
| `maxAttempts` | `Int` | `@default(3)` | Batas maksimal percobaan sebelum masuk DLQ. |
| `nextRetryAt` | `DateTime?` | Nullable | Jadwal retry eksponensial (`5^(attempt-1)` menit), tetapi tidak ada worker yang membacanya. |
| `lastAttemptAt` | `DateTime?` | Nullable | Timestamp percobaan terakhir. |
| `failureReason` | `String?` | Nullable | Pesan error saat gagal atau alasan `SKIPPED`. |
| `queuedAt` / `sentAt` / `deliveredAt` / `failedAt` | `DateTime` / `DateTime?` | Default `now()` untuk `queuedAt` | Jejak waktu siklus hidup delivery. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Timestamp audit standar. |

**Indeks Tabel `notification_deliveries`:**

- `@@unique([notificationId, channel])`
- `@@index([notificationId])`, `@@index([status])`, `@@index([channel])`, `@@index([nextRetryAt])`

### 4.3 Model `NotificationTemplate` (`notification_templates`)

Menyimpan override template di database (Tier 1 pada `EmailTemplateService`). Secara default kosong (0 seeder).

| Kolom | Tipe Prisma / SQL | Constraint / Default | Keterangan |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key template. |
| `type` | `NotificationType` | `@unique` (**Schema Debt**) | Karena `@unique` hanya pada `type`, DB tidak bisa menyimpan beberapa kanal/bahasa untuk `NotificationType` yang sama. |
| `channel` | `NotificationChannel` | Required | Kanal target template. |
| `subjectTemplate` | `String?` | Nullable | Template subject email Handlebars. |
| `titleTemplate` | `String` | Required | Template judul (tidak dibaca oleh `EmailTemplateService`). |
| `bodyTemplate` | `String` | `@db.Text` | Template isi HTML Handlebars. |
| `language` | `String` | `@default("id")` | Kode bahasa (tidak difilter saat query `findUnique({ where: { type } })`). |
| `version` | `Int` | `@default(1)` | Nomor versi template. |
| `isActive` | `Boolean` | `@default(true)` | Flag aktif (tidak dicek pada `EmailTemplateService.render()`!). |
| `createdBy` / `updatedBy` | `String?` | Nullable | ID admin pembuat/pengubah (belum ada endpoint admin). |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Timestamp audit standar. |

**Indeks:** `@@index([type, channel, language])`.

### 4.4 Model `UserNotificationPreference` (`user_notification_preferences`)

Menyimpan pengaturan opt-in/opt-out 15 kombinasi (3 kanal × 5 kategori) dan mode senyap (*mute*) per pengguna.

| Kelompok Kolom | Daftar Kolom | Nilai Default |
|---|---|---|
| Identitas | `id` (`cuid()`), `userId` (`@unique`) | — |
| Kanal Email (5) | `emailTransactional`, `emailSecurity`, `emailReminder`, `emailMarketing`, `emailSystem` | Semua `true`, **kecuali `emailMarketing = false`** |
| Kanal Push (5) | `pushTransactional`, `pushSecurity`, `pushReminder`, `pushMarketing`, `pushSystem` | Semua `true`, **kecuali `pushMarketing = false`** |
| Kanal In-App (5) | `inAppTransactional`, `inAppSecurity`, `inAppReminder`, `inAppMarketing`, `inAppSystem` | **Semua `true`** (termasuk `inAppMarketing = true`) |
| Mute & Override | `isMuted` (`false`), `mutedUntil` (`DateTime?`), `notificationEmail` (`String?`, **belum digunakan**) | `false` / `null` / `null` |
| Audit | `createdAt`, `updatedAt` | `@default(now())` / `@updatedAt` |

### 4.5 Model `DeviceToken` (`device_tokens`)

Menyimpan token registrasi FCM milik perangkat pengguna (Android/iOS/Web).

| Kolom | Tipe Prisma / SQL | Constraint / Default | Keterangan |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key. |
| `userId` | `String` | Required | Pemilik perangkat saat ini (di-reassign otomatis jika token sama login akun lain). |
| `token` | `String` | `@unique` | Token registrasi FCM. |
| `platform` | `String` | Required | String bebas (belum divalidasi enum di `POST /devices`). |
| `deviceName` | `String?` | Nullable | Nama perangkat opsional. |
| `appVersion` | `String?` | Nullable | Versi aplikasi (di-drop oleh `NotificationController.registerDevice()`, hanya didukung di `DeviceService.registerToken()` yang tidak dipakai). |
| `isActive` | `Boolean` | `@default(true)` | Status aktif token. |
| `lastUsedAt` | `DateTime` | `@default(now())` | Diperbarui setiap `upsert` token. |
| `expiresAt` | `DateTime?` | Nullable | Batas kedaluwarsa opsional yang dicek oleh `DeviceService.getActiveTokens()`. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Timestamp audit standar. |

**Indeks:** `@@unique([token])`, `@@index([userId])`, `@@index([token])` *(redundan)*, `@@index([userId, platform])`, `@@index([isActive])`.

### 4.6 Model `NotificationDLQ` (`notification_dlq`)

Menampung catatan kegagalan permanen pengiriman untuk investigasi operasional.

| Kolom | Tipe Prisma / SQL | Constraint / Default | Keterangan |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key DLQ. |
| `notificationId` | `String?` | Nullable | Referensi logis ke `notifications.id` (bukan FK). |
| `channel` / `type` | `NotificationChannel` / `NotificationType` | Required | Kanal & tipe notifikasi yang gagal. |
| `payload` | `Json` | Required | Hanya menyimpan `{ title, body }` (kehilangan `templateData` dan `overrideEmail` asli). |
| `failureReason` | `String` | `@db.Text` | Pesan kegagalan terakhir. |
| `attemptCount` / `lastAttemptAt` | `Int` / `DateTime` | Required | Jumlah percobaan dan waktu kegagalan. |
| `isResolved` / `resolvedAt` / `resolvedBy` / `resolutionNote` | `Boolean` / `DateTime?` / `String?` / `String?` | Default `false` | Metadata resolusi manual (belum ada endpoint admin DLQ). |
| `createdAt` | `DateTime` | `@default(now())` | Waktu masuk DLQ. |

**Indeks:** `@@index([isResolved])`, `@@index([channel])`, `@@index([type])`, `@@index([createdAt])`.

---

## 5. Klasifikasi Data Pribadi (UU PDP) & Risiko Privasi

> [!WARNING] Implementation Note: Celah Kepatuhan UU PDP (UU No. 27 Tahun 2022)
> Audit kode sumber menemukan tiga celah privasi signifikan pada penyimpanan database `larisin_notifications`:
>
> 1. **Kode OTP Plaintext Tersimpan di PostgreSQL (`notifications.body`)**: Setiap pemanggilan `OtpService.sendOtp()` menyimpan kalimat `"Kode OTP ... Anda adalah 123456. Berlaku selama 5 menit."` secara permanen di kolom `notifications.body` dengan `userId: 'unregistered'`, tanpa mekanisme masking maupun pembersihan berkala (TTL/retention job).
> 2. **PII & Secret Token di `notifications.idempotencyKey`**: Format kunci seperti `OTP_DISPATCH:{email}:{purpose}:{ts}`, `USER_STAFF_INVITATION:{email}:...`, `USER_SECURITY_ALERT:{email}:...`, dan (pada dormant handler) `USER_PASSWORD_RESET:{userId}:{resetToken}` menyimpan alamat email maupun token reset langsung pada kolom indeks `idempotencyKey`.
> 3. **Tidak Ada Listener `user.deleted` (Right to Erasure)**: `UserService` memancarkan event `user.deleted`, namun `NotificationListener` belum mendengarkannya. Akibatnya, rekaman `notifications`, `user_notification_preferences`, dan `device_tokens` milik akun yang dihapus tetap tertinggal di database.

Detail kebijakan retensi dan rencana mitigasi UU PDP dibahas pada [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md).

---

## 6. Ringkasan Utang Skema (Schema Debt)

| Kategori | Lokasi di `schema.prisma` | Masalah & Rekomendasi |
|---|---|---|
| **Constraint Terlalu Ketat** | `NotificationTemplate.type @unique` | Memblokir penyimpanan multi-kanal (`EMAIL` vs `PUSH`) atau multi-bahasa (`id` vs `en`) untuk `NotificationType` yang sama. Ubah menjadi `@@unique([type, channel, language])` dan tambahkan pengecekan `isActive: true` di `EmailTemplateService`. |
| **Indeks Redundan** | `DeviceToken`: `token @unique` + `@@index([token])` | PostgreSQL sudah otomatis membuat B-Tree unique index untuk `@unique`. Hapus `@@index([token])` agar hemat ruang dan overhead penulisan. |
| **Kolom Mati (*Dead Columns*)** | `Notification.scheduledAt`, `Notification.sentAt`, `NotificationDelivery.recipientAddress`, `UserNotificationPreference.notificationEmail` | Didefinisikan di skema tetapi tidak pernah diisi atau dibaca oleh service mana pun. Aktifkan (khususnya `recipientAddress` untuk audit email dan `notificationEmail` untuk override preferensi) atau hapus bila tidak direncanakan. |
| **Payload DLQ Tidak Lengkap** | `NotificationDLQ.payload` | Hanya menyimpan `{ title, body }`, sehingga tidak cukup untuk me-replay email Handlebars yang membutuhkan `templateData` dan `overrideEmail`. |
