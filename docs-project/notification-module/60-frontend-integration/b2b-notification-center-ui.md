---
title: Integrasi UI Notification Center pada Portal B2B (Admin & Seller)
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Integrasi UI Notification Center pada Portal B2B (Admin & Seller)

Panduan ini menjelaskan implementasi aktual *Notification Center* pada monorepo portal B2B (`b2b-workspace`), pemetaan kontrak API ke `larisin-monolith`, daftar bug produksi yang terverifikasi langsung di kode, serta pola perbaikan dan standar UI/UX bel notifikasi (*bell notification*) kelas industri.

---

## 1. Arsitektur Komponen B2B (Actual Code Map)

Portal B2B menggunakan arsitektur *microfrontend* (Vite + React + TanStack Query + Ant Design). Seluruh logika notifikasi dipusatkan di dua paket bersama (*shared packages*), lalu dipasang (*mounted*) pada header aplikasi remote masing-masing:

| Repositori & File (`b2b-workspace/`) | Tanggung Jawab | Status Penggunaan |
|---|---|---|
| `packages/shared-api/src/notifications.ts` | Definisi tipe TypeScript, fungsi `normalizeNotification()`, dan objek `notificationService` (7 method HTTP ke `b2bApi`). | Aktif (4 method dipakai, 3 method belum pernah dipanggil UI) |
| `packages/shared-api/src/useNotifications.ts` | Factory `NOTIFICATION_QUERY_KEYS` serta 3 hook TanStack Query (`useNotificationList`, `useUnreadNotificationCount`, `useNotificationActions`). | Aktif di `NotificationCenter` |
| `packages/shared-ui/src/components/notification/NotificationCenter.tsx` | Komponen UI `<NotificationCenter />` berbasis Ant Design `<Popover>`, `<Badge>`, `<Tabs>`, dan `<Skeleton>`. | Aktif |
| `apps/remote-admin/src/components/layout/AdminHeader.tsx:135` | Memasang `<NotificationCenter title="Notifikasi Platform" onNavigate={(url) => navigate(url)} />`. | Aktif |
| `apps/remote-vendor/src/components/layout/VendorHeader.tsx:301` | Memasang `<NotificationCenter title="Notifikasi Merchant" onNavigate={(url) => navigate(url)} />`. | Aktif |
| `apps/host-shell/` | Tidak merender `<NotificationCenter />` secara langsung — pendelegasian penuh berada di header remote masing-masing. | Tidak Mounted |

```mermaid
flowchart TB
    subgraph B2B ["B2B Microfrontend (b2b-workspace)"]
        AH["AdminHeader.tsx:135<br/>title: Notifikasi Platform"]
        VH["VendorHeader.tsx:301<br/>title: Notifikasi Merchant"]
        NC["NotificationCenter.tsx<br/>Popover + Badge + Tabs"]
        HK["useNotifications.ts<br/>TanStack Query Hooks"]
        API["notifications.ts<br/>b2bApi Axios Client"]
    end

    subgraph Monolith ["larisin-monolith (PORT=8010)"]
        CTRL["NotificationController<br/>/api/v1/notifications/*"]
        SVC["NotificationService"]
        DB[("PostgreSQL<br/>larisin_notifications")]
    end

    AH --> NC
    VH --> NC
    NC --> HK
    HK --> API
    API -->|"GET /api/v1/notifications/unread-count<br/>GET /api/v1/notifications<br/>PATCH /api/v1/notifications/read-all"| CTRL
    API -.->|"BUG P1: PATCH /api/notifications/:id/read<br/>(HTTP 404 — hilang /v1)"| CTRL
    CTRL --> SVC
    SVC --> DB
```

---

## 2. Alur Sinkronisasi & Kontrak HTTP Aktual

### 2.1 Amplop Respons Standar Monolith

`b2bApi` menerima respons standar `ResponseInterceptor` dari `larisin-monolith`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "OK",
  "data": {
    "items": [
      {
        "id": "notif-uuid-1",
        "userId": "user-uuid-1",
        "type": "VENDOR_VERIFICATION_APPROVED",
        "category": "TRANSACTIONAL",
        "priority": "TRANSACTIONAL",
        "title": "Toko Anda Resmi Terverifikasi!",
        "body": "Selamat! Verifikasi dokumen toko telah disetujui.",
        "actionUrl": "/vendor/dashboard",
        "isRead": false,
        "readAt": null,
        "createdAt": "2026-11-27T05:00:00.000Z"
      }
    ],
    "unreadCount": 3
  },
  "meta": {
    "timestamp": "2026-11-27T05:10:00.000Z",
    "path": "/api/v1/notifications",
    "requestId": "req-abc123",
    "durationMs": 14
  }
}
```

### 2.2 Perilaku Caching & Fetch (`useNotifications.ts`)

| Hook | Query Key | `staleTime` | Strategi Refresh Saat Ini |
|---|---|---|---|
| `useUnreadNotificationCount()` | `['notifications', 'unread-count']` | `60_000 ms` | `refetchInterval: false`, `refetchOnWindowFocus: false` — hanya fetch saat mount awal, saat popover dibuka (`onOpenChange`), atau klik tombol muat ulang manual. |
| `useNotificationList(params)` | `['notifications', 'list', params]` | `15_000 ms` | `enabled: open` — hanya mengambil `page: 1, limit: 15` ketika popover sedang terbuka. |
| `useNotificationActions()` | Mutasi `markAsRead` & `markAllAsRead` | N/A | Melakukan *optimistic decrement* pada `unreadCount` lalu meng-invalidasi `['notifications']` dan `['notifications', 'unread-count']` pada `onSettled`. |

---

## 3. Daftar Bug & Keterbatasan Terverifikasi (Wajib Diperhatikan)

> [!WARNING] Implementation Note: Enam Temuan Kritis pada Integrasi B2B Saat Ini
> Seluruh temuan berikut diverifikasi langsung dari file sumber di `b2b-workspace` dan `larisin-monolith`:
>
> 1. **BUG P1 — `markAsRead` Selalu Gagal `404 Not Found` (`packages/shared-api/src/notifications.ts:202`)**:
>    Method `markAsRead` memanggil `b2bApi.patch(\`/api/notifications/${notificationId}/read\`)` **tanpa segmen `/v1/`**, padahal seluruh route backend memiliki prefix global `/api/v1` (`PATCH /api/v1/notifications/:id/read`). Akibatnya, setiap kali admin/seller mengklik item notifikasi, angka badge sempat turun sesaat (*optimistic update*), lalu langsung di-*rollback* kembali oleh `onError` ketika server membalas `404`.
> 2. **BUG P1 — Invisibility Notifikasi In-App Seller (`userId = shopId`)**:
>    Di `src/modules/notification/service/notification.listener.ts`, notifikasi seller (`ORDER_NEW_SELLER`, `VENDOR_WALLET_DISBURSEMENT`, `ORDER_CANCELLED` seller, `suborder.cancel_requested` seller) disimpan dengan kolom `userId = event.shopId`. Ketika pemilik toko membuka `VendorHeader`, backend memfilter `WHERE userId = req.user.userId`, sehingga **notifikasi pesanan baru & pencairan dana tidak pernah muncul di `NotificationCenter` Seller**. Lihat [Security Controls SEC-07](../40-security/security-controls.md).
> 3. **Keterbatasan Sinkronisasi (No Real-Time & Polling Dimatikan)**:
>    Footer `NotificationCenter.tsx:435` menampilkan teks *"Disinkronkan otomatis dengan Notification Center"*, padahal `refetchInterval: false` dan `refetchOnWindowFocus: false` (`useNotifications.ts:43-44`) dan tidak ada koneksi WebSocket/SSE. Badge tidak akan pernah berubah sampai pengguna membuka popover, memuat ulang halaman, atau menekan ikon *refresh*.
> 4. **Filter `category` pada `markAllAsRead` Diabaikan Backend (`notifications.ts:211-212`)**:
>    Ketika pengguna memilih tab **Transaksi** lalu menekan **"Tandai Semua Dibaca"**, frontend mengirim `PATCH /api/v1/notifications/read-all` dengan body `{ category: 'TRANSACTIONAL' }`. Namun `NotificationController.markAllAsRead()` tidak membaca `@Body()`, sehingga **seluruh notifikasi dari semua kategori ikut ditandai terbaca** sekaligus.
> 5. **Tab Kategori Tidak Lengkap (`NotificationCenter.tsx:273-278`)**:
>    Tab hanya menampilkan `ALL`, `TRANSACTIONAL`, `SYSTEM`, dan `MARKETING`. Kategori `SECURITY` (seperti `VENDOR_SUSPENDED` dan `USER_SECURITY_ALERT`) serta `REMINDER` tidak memiliki tab filter khusus — pengguna hanya bisa menemukannya di tab `Semua`.
> 6. **Potensi Open Redirect / XSS pada Fallback Navigasi (`NotificationCenter.tsx:123`)**:
>    Jika komponen dipakai tanpa prop `onNavigate` dan `actionUrl` tidak diawali `/`, `http://`, atau `https://` (misalnya payload berbahaya `javascript:...`), cabang `else` mengeksekusi `window.location.href = targetPath` secara langsung. Selain itu, blok `new URL(targetPath)` pada baris 109-111 tidak memvalidasi whitelist origin.

---

## 4. Method `notificationService` yang Belum Memiliki UI

Tiga method di `packages/shared-api/src/notifications.ts` sudah tersedia secara kode tetapi **belum dihubungkan ke halaman pengaturan mana pun di Admin maupun Seller**:

- `notificationService.getPreferences()` → `GET /api/v1/notifications/preferences`
- `notificationService.updatePreferences(payload)` → `PUT /api/v1/notifications/preferences` *(catatan: perbaiki dulu celah mass assignment P0 SEC-01 di backend sebelum mengekspos UI pengaturan!)*
- `notificationService.registerDeviceToken(payload)` → `POST /api/v1/notifications/devices` *(tidak ada pendaftaran Web Push/FCM di portal B2B)*

---

## 5. Resep Perbaikan Konkret (Clean Code Fixes)

### 5.1 Perbaikan Bug 404 `markAsRead` (`packages/shared-api/src/notifications.ts`)

```ts
// BEFORE (BUG P1 — HTTP 404 karena hilang /v1):
markAsRead: async (notificationId: string): Promise<NotificationItem> => {
  const res: any = await b2bApi.patch(`/api/notifications/${notificationId}/read`);
  const data = res?.data || res || {};
  return normalizeNotification(data);
},

// AFTER (FIXED — cocok dengan NotificationController):
markAsRead: async (notificationId: string): Promise<NotificationItem> => {
  const res: any = await b2bApi.patch(`/api/v1/notifications/${notificationId}/read`);
  const data = res?.data || res || {};
  return normalizeNotification(data);
},
```

### 5.2 Sanitasi `actionUrl` Anti-XSS & Anti Open Redirect (`NotificationCenter.tsx`)

```ts
function resolveSafeInternalPath(actionUrl: string): string | null {
  const trimmed = actionUrl.trim();
  if (!trimmed) return null;

  // Tolak protocol-relative URL (//evil.com) dan skema berbahaya (javascript:, data:)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const allowedHosts = new Set([
      window.location.host,
      'admin.larisin.com',
      'seller.larisin.com',
      'vendor.larisin.com',
    ]);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      allowedHosts.has(parsed.host)
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    return null;
  }

  return null;
}
```

### 5.3 Mengaktifkan Sinkronisasi Hemat Server (Focus Refetch + Visibility-Aware Polling)

Alih-alih mematikan seluruh sinkronisasi, aktifkan *window focus refetch* serta *polling ringan* yang otomatis berhenti saat tab browser tidak aktif (*visibility-aware*):

```ts
export const useUnreadNotificationCount = (options?: {
  refetchInterval?: number | false;
  refetchOnWindowFocus?: boolean;
  enabled?: boolean;
}) => {
  return useQuery({
    queryKey: NOTIFICATION_QUERY_KEYS.unreadCount(),
    queryFn: () => notificationService.getUnreadCount(),
    refetchInterval: options?.refetchInterval ?? 60_000,
    refetchIntervalInBackground: false, // Otomatis jeda saat tab tidak aktif
    refetchOnWindowFocus: options?.refetchOnWindowFocus ?? true,
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  });
};
```

---

## 6. Rekomendasi Standar UI/UX Bell Notification (Shopee / Tokopedia Pattern)

Untuk meningkatkan pengalaman operasional Admin dan Seller tanpa membebani server:

1. **Pisahkan Indikator Unread pada List + Optimistic Item Update**: Selain mengurangi `unreadCount`, perbarui properti `isRead: true` pada item yang diklik di cache `NOTIFICATION_QUERY_KEYS.list(...)` agar titik biru menghilang seketika tanpa menunggu refetch.
2. **Lengkapi Tab Kategori (`SECURITY`)**: Tambahkan tab **Keamanan** (`SECURITY`) agar peringatan kritis seperti penangguhan toko atau login mencurigakan tidak tenggelam di antara notifikasi transaksi rutin.
3. **Dukung Paginasi "Muat Lebih Banyak" (*Load More*) & Halaman Riwayat Penuh**: Popover saat ini berhenti pada `limit: 15` tanpa tombol *"Lihat Semua Notifikasi"* ke halaman `/notifications`.
4. **Sertakan Halaman Preferensi Notifikasi**: Setelah backend menambahkan `UpdateNotificationPreferencesDto` (menutup SEC-01), sediakan toggle kategori per kanal (`EMAIL`, `IN_APP`) dan tombol *Mute / Do Not Disturb* (`isMuted`, `mutedUntil`) pada halaman pengaturan akun B2B.

---

## 7. Referensi Silang

- Kontrak API REST User & Devices: [User Notifications & Devices API](../30-api-reference/user-notifications-and-devices.md)
- Alur Inbox & Unread Sync: [Notification Inbox & Unread Sync](../20-business-flows/notification-inbox-and-unread-sync.md)
- Backlog Keamanan (SEC-01, SEC-07, TD-24): [Security Controls](../40-security/security-controls.md)
- Keputusan Arsitektur Real-Time: [ADR-0006 — Polling & On-Demand Inbox vs Real-Time Gateway](../90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md)
