---
title: Alur Bisnis Preferensi Notifikasi & Registrasi Token Perangkat
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/device.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/prisma/notification/schema.prisma
---

# Alur Bisnis Preferensi Notifikasi & Registrasi Token Perangkat

Dokumen ini menjelaskan siklus pengelolaan preferensi notifikasi pengguna (`GET /preferences`, `PUT /preferences`), cara `filterChannelsByPreference()` menyaring kanal pengiriman, serta alur pendaftaran token perangkat FCM (`POST /devices`), beserta temuan kerentanan keamanan P0 (*Mass Assignment*) dan celah siklus hidup token pada kode aktual.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan kendali kepada pengguna atas kanal notifikasi yang ingin mereka terima (Email, Push, In-App) dan mode senyap (*mute*), serta mendaftarkan perangkat Mobile/Web untuk menerima push notification FCM.
- **Endpoint Terkait (`NotificationController`, seluruhnya dilindungi `JwtAuthGuard`)**:
  - `GET /api/v1/notifications/preferences` — Membaca (atau otomatis membuat default) preferensi pengguna.
  - `PUT /api/v1/notifications/preferences` — Memperbarui preferensi pengguna.
  - `POST /api/v1/notifications/devices` — Mendaftarkan atau memperbarui token perangkat FCM.
- **Prakondisi**:
  - Pengguna terautentikasi dengan sesi JWT valid (`req.user.userId`).
  - Tidak ada endpoint `DELETE /api/v1/notifications/devices/:token` saat ini di monolith.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien Web / Mobile
    participant Ctrl as NotificationController (JwtAuthGuard)
    participant Svc as NotificationService
    participant DB as PostgreSQL (larisin_notifications)

    Note over Client,Ctrl: 1. Baca Preferensi (Auto-Upsert)
    Client->>Ctrl: GET /api/v1/notifications/preferences
    Ctrl->>Svc: getUserPreferences(req.user.userId)
    Svc->>DB: UPSERT user_notification_preferences (where: { userId }, update: {}, create: { userId })
    DB-->>Svc: UserNotificationPreference (15 boolean defaults)
    Svc-->>Client: 200 OK { data: preference }

    Note over Client,Ctrl: 2. Ubah Preferensi (PERINGATAN P0: Tanpa DTO Whitelist!)
    Client->>Ctrl: PUT /api/v1/notifications/preferences { body: any }
    Ctrl->>Svc: updateUserPreferences(req.user.userId, body)
    Svc->>DB: UPSERT user_notification_preferences (update: body, create: { userId, ...body })
    DB-->>Svc: Updated preference (atau 500 jika field tidak dikenal Prisma)
    Svc-->>Client: 200 OK { data: preference }

    Note over Client,Ctrl: 3. Daftarkan Token Perangkat FCM
    Client->>Ctrl: POST /api/v1/notifications/devices { token, platform, deviceName? }
    Ctrl->>Svc: registerDeviceToken(userId, body.token, body.platform, body.deviceName)
    Note right of Ctrl: appVersion di-drop; tidak memanggil DeviceService.registerToken()
    Svc->>DB: UPSERT device_tokens (where: { token }, update: { userId, platform, deviceName, isActive: true, lastUsedAt }, create: ...)
    DB-->>Svc: DeviceToken
    Svc-->>Client: 201 Created { data: deviceToken }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Auto-Upsert 15 Boolean Defaults (`GET /preferences`)

Pengguna tidak perlu membuat record preferensi saat registrasi. Pada pemanggilan pertama `GET /api/v1/notifications/preferences` (atau saat notifikasi pertama masuk lewat `filterChannelsByPreference()`), Prisma melakukan `upsert` dengan default skema berikut:

| Kategori | `email*` | `push*` | `inApp*` |
|---|---|---|---|
| `TRANSACTIONAL` | `true` | `true` | `true` |
| `SECURITY` | `true` | `true` | `true` |
| `REMINDER` | `true` | `true` | `true` |
| `SYSTEM` | `true` | `true` | `true` |
| `MARKETING` | **`false`** *(opt-in)* | **`false`** *(opt-in)* | **`true`** |

Selain 15 boolean tersebut, nilai awal `isMuted = false`, `mutedUntil = null`, dan `notificationEmail = null`.

### 3.2 Logika Pemfilteran Kanal (`filterChannelsByPreference`)

Pada `src/modules/notification/service/notification.service.ts` (baris 198–243), pemfilteran berjalan sebagai berikut:

1. Jika `!userId || userId === 'system'`, seluruh `requestedChannels` langsung dikembalikan tanpa menyentuh database.
2. Melakukan `upsert` preferensi pengguna (dengan penanganan fallback `P2002` jika terjadi balapan insert paralel).
3. **Evaluasi Mode Mute**:
   - Jika `prefs.isMuted === true` dan `category !== NotificationCategory.SECURITY`:
     - Jika `mutedUntil` kosong atau masih di masa depan (`mutedUntil > new Date()`), mengembalikan array kosong `[]` (seluruh kanal diblokir).
     - Jika `mutedUntil` sudah lewat, sistem otomatis mengupdate `isMuted: false, mutedUntil: null` dan melanjutkan proses.
   - Kategori `SECURITY` **kebal terhadap mode mute**.
4. **Evaluasi Toggle Per Kanal**:
   - Jika `category === TRANSACTIONAL` atau `category === SECURITY`, kode langsung mengembalikan **`true`** untuk semua kanal (mengabaikan flag `emailTransactional`, `pushTransactional`, `inAppTransactional`, `emailSecurity`, `pushSecurity`, `inAppSecurity`).
   - Untuk kategori `REMINDER`, `MARKETING`, dan `SYSTEM`, kode membangun nama properti dinamis (`emailReminder`, `pushMarketing`, `inAppSystem`, dst.) dan meloloskan kanal selama `(prefs as any)[prefKey] !== false`.
   - Untuk kanal `SMS` atau `WHATSAPP`, `prefKey` bernilai `''` sehingga `(prefs as any)[''] !== false` (`undefined !== false`) selalu bernilai **`true`**.

### 3.3 Registrasi & Re-assignment Token Perangkat (`POST /devices`)

- `NotificationService.registerDeviceToken()` melakukan `upsert` berdasarkan kolom unik `token`:
  - Jika perangkat yang sama berpindah akun (misalnya user A logout lalu user B login di HP yang sama dengan token FCM identik), cabang `update` menimpa `userId` ke user B, mengaktifkan kembali `isActive: true`, dan memperbarui `lastUsedAt`.
  - Jika token invalid dilaporkan oleh FCM (`messaging/registration-token-not-registered` atau `messaging/invalid-registration-token`), `PushService` menghapusnya secara otomatis melalui `DeviceService.removeInvalidTokens()` (hanya berjalan jika Firebase Admin SDK sudah diinisialisasi).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Aktual Sistem | HTTP Status | Dampak |
|---|---|---|---|
| Klien mengirim field terlarang di `PUT /preferences`, mis. `{ "userId": "korban-uuid" }` | `body` diteruskan langsung ke Prisma `update` & `create` | `200 OK` atau `500` (`P2002` jika `userId` sudah ada) | **Kerentanan P0 Mass Assignment** |
| Klien mengirim properti tidak dikenal di `PUT /preferences`, mis. `{ "foo": true }` | Prisma menolak unknown argument | `500 Internal Server Error` | Tidak ada validasi `400 Bad Request` |
| Pengguna mematikan `emailTransactional: false` lewat `PUT /preferences` | Tersimpan `false` di DB, namun `filterChannelsByPreference()` tetap mengembalikan `true` | `200 OK` | **Broken UX**: preferensi transaksional & keamanan yang dimatikan user tidak berpengaruh |
| Pengguna mengisi `notificationEmail: "alt@mail.com"` | Tersimpan di DB, namun tidak pernah dibaca oleh `NotificationService` maupun `ChannelDispatcherService` | `200 OK` | **Dead Field**: email tetap dikirim ke alamat dari payload event |
| Klien mengirim `POST /devices` dengan body kosong `{}` atau `platform: 123` | Tidak ada DTO `class-validator` (hanya inline TypeScript type) | `500 Internal Server Error` | Prisma error alih-alih `400 Bad Request` |
| Klien mengirim `appVersion` pada `POST /devices` | Diabaikan oleh `NotificationController.registerDevice()` | `201 Created` | Kolom `device_tokens.appVersion` selalu `null` |
| Pengguna logout di aplikasi Mobile | Tidak ada endpoint `DELETE /api/v1/notifications/devices/:token` | `404 Not Found` (jika dipanggil) | Token perangkat tetap aktif menempel pada akun lama hingga user lain login di HP sama atau FCM menolak token |

> [!WARNING] Implementation Note: Kerentanan P0 — Mass Assignment pada `PUT /api/v1/notifications/preferences`
> Pada `src/modules/notification/controller/notification.controller.ts` baris 63–69:
>
> ```ts
> @Put('preferences')
> async updatePreferences(@Req() req: any, @Body() body: any) {
>   return this.notificationService.updateUserPreferences(req.user.userId, body);
> }
> ```
>
> Karena tidak menggunakan DTO `class-validator` dengan `whitelist: true` dan `forbidNonWhitelisted: true`, klien dapat mengirimkan kolom internal seperti `id`, `userId`, `createdAt`, atau `updatedAt` secara langsung ke `prisma.userNotificationPreference.upsert({ where: { userId }, update: data, create: { userId, ...data } })`. Pengguna jahat dapat memodifikasi `userId` pada record miliknya sendiri (menimpa kepemilikan record atau memicu error unik) maupun memalsukan timestamp audit. **Remediasi wajib**: buat `UpdateNotificationPreferencesDto` yang hanya mengizinkan 15 boolean + `isMuted` + `mutedUntil` + `notificationEmail` secara eksplisit.

> [!WARNING] Implementation Note: Duplikasi Kode `DeviceService.registerToken()` vs `NotificationService.registerDeviceToken()`
> `DeviceService.registerToken()` (`src/modules/notification/service/device.service.ts:29`) sudah mendukung parameter ke-5 `appVersion`, tetapi **tidak pernah dipanggil** oleh `NotificationController` maupun `NotificationService`. Sebaliknya, `NotificationService` mendefinisikan method duplikat `registerDeviceToken()` tanpa `appVersion`. Hapus duplikasi ini dan delegasikan `NotificationController.registerDevice()` (dengan `RegisterDeviceDto` bervalidasi enum `ios | android | web`) ke `DeviceService`, serta tambahkan `DELETE /api/v1/notifications/devices/:token` untuk alur logout mobile.

---

## 5. Concurrency & Race Conditions

1. **Upsert Race pada `filterChannelsByPreference()`**:
   - Sudah ditangani dengan benar oleh blok `try/catch` yang menangkap Prisma `P2002` lalu fallback ke `findUnique({ where: { userId } })`.
2. **Upsert Race pada `getUserPreferences()` & `updateUserPreferences()`**:
   - Berbeda dengan `filterChannelsByPreference()`, kedua endpoint HTTP ini **tidak** memiliki penanganan fallback `P2002`. Jika klien membuka dua tab serentak untuk user baru pertama kali, salah satu request `GET /preferences` berpotensi mengembalikan `500` akibat konflik unique `userId`.
3. **Auto-Unmute Race**:
   - Ketika `mutedUntil` baru saja kedaluwarsa dan dua notifikasi tiba bersamaan, keduanya dapat memanggil `update({ data: { isMuted: false, mutedUntil: null } })` secara paralel (aman karena idempoten).

---

## 6. Observability, Audit & Domain Events

- **Audit Database**: Perubahan preferensi memperbarui `user_notification_preferences.updatedAt`, dan registrasi perangkat memperbarui `device_tokens.lastUsedAt` & `updatedAt`.
- **Logging**: `NotificationService` hanya mencatat `logger.log("No active channels for user ...")` ketika seluruh kanal terblokir oleh preferensi/mute.
- **Domain Events**: Tidak ada domain event yang dipancarkan saat preferensi diubah atau perangkat didaftarkan.

---

## 7. Referensi Silang

- Kontrak API Preferensi & Devices: [User Notifications & Devices API](../30-api-reference/user-notifications-and-devices.md)
- Audit Keamanan Mass Assignment & Kontrol Akses: [Security Controls](../40-security/security-controls.md)
- Integrasi Mobile Push & Logout Gap: [Mobile Notification & Push Integration](../60-frontend-integration/mobile-notification-and-push-integration.md)
- Utang Skema Tabel `device_tokens` & `user_notification_preferences`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
