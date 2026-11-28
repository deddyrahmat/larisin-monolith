---
title: Integrasi Notifikasi & Push Notification pada Aplikasi Mobile (Expo / React Native)
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/device.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
---

# Integrasi Notifikasi & Push Notification pada Aplikasi Mobile (Expo / React Native)

Panduan ini mendokumentasikan status integrasi aktual aplikasi mobile pembeli (`mobile-larisin-code` berbasis Expo Router + TanStack Query + Zod), kontrak payload FCM dari `PushService` di `larisin-monolith`, kesenjangan yang masih ada di sisi mobile maupun backend, serta *checklist* lengkap untuk mengaktifkan inbox dan push notification *end-to-end*.

---

## 1. Realitas Kode Aktual di `mobile-larisin-code`

Fitur notifikasi mobile berada pada direktori `src/features/notification/` dan sudah mengikuti pola *clean feature slice* (API + DTO Zod + Query Keys + Hook + Screen + Unit Test). Namun, **baru fitur unread badge pada bottom tab yang terhubung ke backend**:

| File (`mobile-larisin-code/`) | Fungsi Aktual | Status Integrasi Backend |
|---|---|---|
| `src/features/notification/api/notification.api.ts` | Memanggil `http.get('/notifications/unread-count')` dan memvalidasi respons secara defensif dengan `unreadCountDtoSchema.safeParse(raw)` (fallback `0` jika payload tidak sesuai). | **Aktif** |
| `src/features/notification/hooks/useUnreadNotificationCount.ts` | Hook TanStack Query dengan `enabled: isAuthenticated`, `staleTime: 30_000`, `refetchInterval: 60_000`, `retry: false` (gagal jaringan diam tanpa mengganggu tab bar). | **Aktif** |
| `src/app/(tabs)/_layout.tsx:15,19-24` | Memanggil `useUnreadNotificationCount()` lalu meneruskan `badges={{ notifications: unreadCount > 0 ? unreadCount : undefined }}` ke `<NavigatorBottomTabBar />`. | **Aktif** |
| `src/features/notification/screens/NotificationsScreen.tsx` | **Placeholder statis** — hanya merender `<Header title="Notifikasi" />` dan `<EmptyState />`. Tidak pernah memanggil `GET /notifications`, `PATCH /:id/read`, maupun `PATCH /read-all`. | **Belum Terhubung** |
| `package.json` | Paket `expo-notifications`, `expo-device`, dan `@react-native-firebase/messaging` **belum terpasang**. | **Belum Terpasang** |
| Registrasi Device Token | **0 pemanggilan** ke `POST /api/v1/notifications/devices` pada seluruh repositori mobile. | **Belum Ada** |

```mermaid
sequenceDiagram
    participant Tab as mobile-larisin-code<br/>(tabs)/_layout.tsx
    participant Screen as NotificationsScreen.tsx
    participant API as larisin-monolith<br/>NotificationController
    participant Push as PushService (FCM)

    Note over Tab,API: Jalur AKTIF (Polling 60 detik saat terotentikasi)
    Tab->>API: GET /api/v1/notifications/unread-count
    API-->>Tab: 200 OK { data: { unreadCount: 4 } }
    Tab->>Tab: Render badge angka 4 di tab Notifikasi

    Note over Screen,API: Jalur BELUM TERHUBUNG
    Screen--xAPI: (Placeholder <EmptyState />, tidak fetch GET /notifications)
    Screen--xAPI: (Belum ada expo-notifications / POST /devices)
    Push--xTab: (firebase-admin belum initializeApp() -> 0 push terkirim)
```

---

## 2. Kontrak Payload FCM Backend (`PushService`)

Ketika backend mengirim push notification melalui `src/modules/notification/service/channels/push/push.service.ts:32-40`, metode `sendEachForMulticast()` membangun struktur payload berikut:

```json
{
  "tokens": ["fcm-device-token-1", "fcm-device-token-2"],
  "notification": {
    "title": "Pesanan Dikirim",
    "body": "Pesanan #LRS-2026-001 telah dikirim via JNE.",
    "imageUrl": "https://cdn.larisin.com/..."
  },
  "data": {
    "type": "ORDER_SHIPPED",
    "orderNumber": "LRS-2026-001",
    "subOrderId": "sub-uuid-1",
    "actionUrl": "/orders/sub-uuid-1",
    "clickAction": "FLUTTER_NOTIFICATION_CLICK"
  }
}
```

### Tiga Peringatan Kritis Kontrak `PushService`

> [!WARNING] Implementation Note: Prasyarat Backend Sebelum Push Mobile Dapat Berjalan
> 1. **Firebase Admin SDK Belum Diinisialisasi (`SEC-10`, `push.service.ts:9-10,30-31`)**:
>    Tidak ada pemanggilan `initializeApp()` di seluruh `larisin-monolith`. Akibatnya `this.messaging` selalu `null`, dan `PushService.send()` mengembalikan `{ sent: tokens.length, failed: 0 }` (*false-positive `SENT`*) tanpa mengirim satu pun pesan ke FCM. Backend wajib menginisialisasi `firebase-admin/app` dari `FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_PROJECT_ID` terlebih dahulu.
> 2. **Tipe Data `data` FCM Wajib String (`Record<string, string>`)**:
>    `ChannelDispatcherService` meneruskan `data: { type, ...data }` (`channel-dispatcher.service.ts:116`) yang dapat berisi angka, objek, atau boolean (mis. `amount: 150000`, `items: [...]`). FCM `sendEachForMulticast` akan melempar error validasi jika ada nilai non-string di field `data`. Backend wajib men-serialisasi seluruh nilai `data` ke `String(val)` sebelum dikirim ke FCM.
> 3. **Key Legacy `clickAction: 'FLUTTER_NOTIFICATION_CLICK'` (`push.service.ts:39`)**:
>    Meskipun nilai ini warisan konvensi Flutter, Expo / React Native tetap dapat membaca properti `data.type`, `data.actionUrl`, dan `data.subOrderId` dari `notification.request.content.data` untuk melakukan *deep-linking* melalui `expo-router`.

---

## 3. Kontrak Registrasi & Siklus Hidup Device Token

### Endpoint Aktif Saat Ini

- **Daftar / Perbarui Token**: `POST /api/v1/notifications/devices` (memerlukan Bearer JWT valid).

```json
{
  "token": "fcm-native-registration-token-string",
  "platform": "ANDROID",
  "deviceName": "Samsung Galaxy S24",
  "appVersion": "1.2.0"
}
```

> [!NOTE] Catatan Implementasi Backend (`TD-14` & `TD-26`)
> - `NotificationController.registerDevice()` saat ini mengoper ke `NotificationService.registerDeviceToken()` yang **belum meneruskan `appVersion`** ke Prisma (hanya `DeviceService.registerToken()` yang menerimanya) dan melakukan `.toUpperCase()` pada `platform` (`ANDROID` | `IOS` | `WEB`).
> - Endpoint pencabutan token **`DELETE /api/v1/notifications/devices/:token` belum tersedia** di backend (`TD-26`). Sebelum push diaktifkan di produksi, endpoint ini wajib ditambahkan dan dipanggil pada alur **Logout** agar pengguna baru yang login di perangkat yang sama tidak menerima push milik akun sebelumnya.

### Auto-Cleanup Token Kedaluwarsa

Saat `firebase-admin` sudah aktif, `PushService` otomatis menandai `isActive = false` via `DeviceService.removeInvalidTokens()` bila FCM mengembalikan kode error:

- `messaging/registration-token-not-registered`
- `messaging/invalid-registration-token`

---

## 4. Checklist End-to-End Mengaktifkan Mobile Inbox & Push Notification

### Bagian A — Menghidupkan `NotificationsScreen.tsx` (REST Inbox — Dapat Dikerjakan Sekarang)

1. **Tambah DTO Zod & API Client** di `src/features/notification/api/`:
   - `getNotifications({ page, limit, category, isRead })` → `GET /notifications`
   - `markNotificationAsRead(id)` → `PATCH /notifications/${id}/read`
   - `markAllNotificationsAsRead()` → `PATCH /notifications/read-all`
2. **Ganti Placeholder `NotificationsScreen.tsx`**:
   - Gunakan `useInfiniteQuery` + `<FlatList>` dengan *pull-to-refresh* (`RefreshControl`) dan *skeleton loader*.
   - Sediakan chip filter kategori (`Semua`, `Transaksi`, `Keamanan`, `Pengingat`, `Promo`, `Sistem`) dan tombol header **"Tandai semua dibaca"**.
   - Saat item diketuk: jalankan `markAsRead` secara *optimistic* (mengurangi badge tab secara instan), lalu navigasi ke layar target via `router.push(...)` berdasarkan pemetaan `type` & `referenceId` (hindari navigasi mentah tanpa validasi rute).
3. **Sinkronisasi saat App Kembali ke Foreground**:
   - Gunakan `AppState.addEventListener('change', ...)` untuk meng-invalidasi `notificationKeys.unreadCount()` ketika pengguna kembali ke aplikasi (*background → active*).

### Bagian B — Mengaktifkan FCM Push Notification (Memerlukan Perbaikan Backend `SEC-10` & `TD-26`)

1. **Backend Prasyarat**:
   - Inisialisasi Firebase Admin SDK di `PushService` (`SEC-10`) dan ubah seluruh value `data` menjadi `string`.
   - Tambahkan `RegisterDeviceDto` (`TD-14`) dan endpoint `DELETE /api/v1/notifications/devices/:token` (`TD-26`).
2. **Konfigurasi Expo (`mobile-larisin-code`)**:
   - Pasang `expo-notifications` dan `expo-device`.
   - Konfigurasikan `google-services.json` (Android) dan APNs Key di Apple Developer + Firebase Console (iOS), lalu build dengan EAS Development Build (bukan Expo Go untuk FCM native).
3. **Siklus Hidup Token di Mobile**:
   - **Setelah Login / Restore Sesi**: Minta izin notifikasi secara kontekstual (*soft prompt* setelah checkout pertama atau di layar pengaturan, bukan langsung saat layar splash), ambil native device push token via `Notifications.getDevicePushTokenAsync()` (mengembalikan token FCM untuk Android / APNs-FCM sesuai konfigurasi), lalu kirim ke `POST /api/v1/notifications/devices`.
   - **Saat Token Di-refresh OS**: Dengarkan `Notifications.addPushTokenListener(...)` untuk memperbarui token terbaru ke backend.
   - **Saat Pengguna Logout**: Panggil `DELETE /api/v1/notifications/devices/:token` sebelum menghapus sesi lokal.
   - **Deep Linking saat Push Diketuk**: Tangani `Notifications.addNotificationResponseReceivedListener(...)` dan `Notifications.getLastNotificationResponseAsync()` (untuk *cold start*) dengan memetakan `data.type` + `data.referenceId` ke rute Expo Router yang aman.

---

## 5. Referensi Silang

- Alur Preferensi & Manajemen Device Token: [Preferences & Device Tokens](../20-business-flows/preferences-and-device-tokens.md)
- Kontrak API REST Notifikasi & Perangkat: [User Notifications & Devices API](../30-api-reference/user-notifications-and-devices.md)
- Alur Multi-Channel & `PushService`: [Multi-Channel Delivery & Templates](../20-business-flows/multi-channel-delivery-and-templates.md)
- Backlog Keamanan (`SEC-10`, `TD-14`, `TD-26`): [Security Controls](../40-security/security-controls.md)
