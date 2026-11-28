---
title: Spesifikasi Redis Keys & Pub/Sub Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/infrastructure/redis/redis.module.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
---

# Spesifikasi Redis Keys & Pub/Sub Notification Module

Dokumen ini merupakan referensi kanonik seluruh key dan channel Redis yang digunakan oleh **Notification Module**, menjelaskan posisi fisik `RedisService` yang juga menampung key milik **Chat Module**, serta meluruskan daftar key Redis dari dokumentasi legacy yang **tidak ada** di kode monolith aktual.

---

## 1. Enam Key & Channel Redis Aktif Milik Notification Module

Seluruh operasi Redis di modul ini menggunakan koneksi `ioredis` dari global `RedisModule` (Redis DB 0).

| # | Pola Key / Channel | Tipe Redis | TTL | Penulis / Pembaca | Format Nilai & Fungsi |
|---|---|---|---|---|---|
| 1 | `notif:idempotency:{idempotencyKey}` | String | `86400s` (24 jam) | `NotificationService.createAndDispatch()` | Nilai statis `'processing'`. Mencegah pemrosesan notifikasi ganda dalam jendela 24 jam. |
| 2 | `notif:live:{userId}` | Pub/Sub Channel | N/A (ephemeral) | Publisher: `InAppService.storeAndPublish()` · **Subscriber: 0** | Payload JSON `{ id, ...data, createdAt }`. Saat ini dipublikasikan tanpa ada gateway yang mendengarkannya (*orphan publish*). |
| 3 | `otp:lockout:{identifier}` | String | `900s` (15 menit) | `OtpService.sendOtp()` & `verifyOtp()` | Nilai `'1'`. Diset saat verifikasi OTP gagal `>= 5` kali; memblokir kirim dan verifikasi OTP dengan `403 OTP_LOCKED`. |
| 4 | `otp:cooldown:{identifier}` | String | `60s` (1 menit) | `OtpService.sendOtp()` & `verifyOtp()` | Nilai `'1'`. Mencegah permintaan ulang OTP sebelum 60 detik (`400 OTP_COOLDOWN_ACTIVE`). Dihapus otomatis saat `verifyOtp()` berhasil. |
| 5 | `otp:hourly:{identifier}` | String (Counter) | `3600s` (1 jam) | `OtpService.sendOtp()` | Counter integer (`'1'` → `INCR`). Maksimal **5 permintaan per jam** (`400 OTP_HOURLY_LIMIT_EXCEEDED`). |
| 6 | `otp:data:{identifier}:{purpose}` | String (JSON) | `300s` (5 menit) | `OtpService.sendOtp()` & `verifyOtp()` | JSON `{ "otpHash": "<sha256-hex>", "attempts": 0, "purpose": "...", "createdAt": 1700000000000 }`. Dihapus saat verifikasi sukses atau saat `attempts >= 5`. |

---

## 2. Siklus Hidup & Edge Cases Key Notifikasi

### 2.1 Deduplikasi `notif:idempotency:{idempotencyKey}`

```ts
// src/modules/notification/service/notification.service.ts (baris 45-52)
const redisKey = `notif:idempotency:${payload.idempotencyKey}`;
if (await this.redis.get(redisKey)) {
  return;
}
await this.redis.set(redisKey, 'processing', 24 * 60 * 60);
```

> [!WARNING] Implementation Note: Non-Atomic `GET` + `SET` Race & 24-Hour Idempotency Poison
> 1. **TOCTOU Race Condition**: Karena pengecekan menggunakan dua perintah terpisah (`GET` lalu `SETEX`) dan bukan perintah atomik `SET key "processing" EX 86400 NX`, dua event identik yang tiba dalam milidetik yang sama (seperti dual-emit `withdrawal.completed` dan `vendor.withdrawal_success` pada `withdrawal.service.ts:655-656`) dapat sama-sama melihat `null`, lalu bertabrakan pada constraint unik PostgreSQL (`P2002`).
> 2. **24-Hour Poison**: Nilai `'processing'` ditulis ke Redis **sebelum** `prisma.notification.create()` dijalankan. Jika PostgreSQL sedang timeout atau menolak payload, key tetap tertanam di Redis selama 24 jam tanpa mekanisme rollback `del(redisKey)` di blok `catch`. Akibatnya, retry dengan `idempotencyKey` sama akan dibuang diam-diam selama 24 jam penuh.

### 2.2 Siklus Hidup 4 Key OTP (`otp:*`)

- Seluruh `identifier` dinormalisasi menjadi `dto.identifier.trim().toLowerCase()`.
- `otp:lockout`, `otp:cooldown`, dan `otp:hourly` dikunci per **`identifier`** (lintas `OtpPurpose`), sedangkan `otp:data` dipisahkan per **`identifier` + `purpose`** agar misalnya OTP `LOGIN_2FA` tidak menimpa OTP `WITHDRAWAL`.
- Saat `verifyOtp()` gagal (`attempts < 5`), kode membaca `remainingTtl = await this.redis.ttl(dataKey)` lalu menulis ulang JSON `otpData` dengan `setex(dataKey, remainingTtl, ...)` — operasi read-modify-write ini **tidak atomik** sehingga rentan terhadap permintaan paralel (*brute-force race window*).
- Saat `verifyOtp()` berhasil, hanya `otp:data:{identifier}:{purpose}` dan `otp:cooldown:{identifier}` yang dihapus. Counter `otp:hourly:{identifier}` tetap berjalan sampai TTL 1 jam berakhir.

### 2.3 Channel Pub/Sub `notif:live:{userId}`

`InAppService.storeAndPublish()` menerbitkan pesan ke `notif:live:{userId}` setiap kali kanal `IN_APP` diproses. Karena belum ada `NotificationGateway` (WebSocket) maupun SSE controller yang memanggil `redis.subscribe('notif:live:...')`, perintah `PUBLISH` di Redis selalu mengembalikan `0` (nol penerima).

---

## 3. Batas Kritis: Key Milik Chat Module di `RedisService` & Bug Konfigurasi

Secara fisik, file `src/modules/notification/service/redis.service.ts` disediakan secara global oleh `RedisModule` (`src/core/infrastructure/redis/redis.module.ts`) dan menampung **5 pola key khusus domain `ChatModule`** di bawah ini. Di luar 5 method khusus tersebut, `ChatModule` juga menggunakan **3 pola key tambahan** melalui method generik `get`/`set`/`del` (`room_access:*`, `user_cache:*:*`, dan `chat_video_session:*`), sehingga total terdapat **8 pola key Redis milik Chat** (lihat spesifikasi lengkap TTL & struktur JSON di [Redis Keys & Presence Chat Module](../../chat-module/10-data-model/redis-keys-and-presence.md)):

| Pola Key (Domain Chat) | Tipe Redis | TTL | Method pada `RedisService` |
|---|---|---|---|
| `online:{userId}` | String (`socketId`) | `ONLINE_PRESENCE_TTL` (default `30s`) | `setOnlineStatus()`, `removeOnlineStatus()`, `isUserOnline()`, `refreshOnlineStatus()` |
| `online_map` | Hash (`userId → socketId`) | Tidak ada TTL | `setOnlineStatus()`, `removeOnlineStatus()` |
| `unread_rooms:{userId}` | Hash (`roomId → count`) | Tidak ada TTL | `incrementUnreadCount()`, `resetUnreadCount()`, `getRoomUnreadCount()`, `getTotalUnreadCount()` |
| `unread:{userId}:{roomId}` | String (legacy dual-write) | Tidak ada TTL | `incrementUnreadCount()`, `resetUnreadCount()`, `getRoomUnreadCount()` |
| `typing:{roomId}:{userId}` | String (`'1'`) | `3s` | `setTypingIndicator()`, `removeTypingIndicator()` |

> [!WARNING] Implementation Note: Koneksi Subscriber Menganggur & `REDIS_PASSWORD` / `REDIS_URL` Diabaikan
> Perhatikan implementasi `onModuleInit()` di `src/modules/notification/service/redis.service.ts` (baris 18-27):
>
> ```ts
> const host = this.configService.get<string>('REDIS_HOST', 'localhost');
> const port = this.configService.get<number>('REDIS_PORT', 6379);
> this.client = new Redis({ host, port });
> this.subscriber = new Redis({ host, port });
> ```
>
> 1. **Kredensial Redis Diabaikan**: `RedisService` hanya membaca `REDIS_HOST` dan `REDIS_PORT`. Variabel lingkungan **`REDIS_PASSWORD`** maupun **`REDIS_URL`** tidak pernah diteruskan ke konstruktor `new Redis(...)`. Di environment produksi/managed Redis yang mewajibkan autentikasi password atau TLS, koneksi akan gagal `NOAUTH`.
> 2. **Unused Subscriber Connection**: Koneksi kedua `this.subscriber` selalu dibuka pada startup namun `subscribe()` tidak pernah dipanggil di mana pun di dalam monolith (selain itu, `this.subscriber` tidak memiliki listener `on('error', ...)` sehingga error jaringan pada koneksi subscriber berpotensi menjadi *unhandled error event*).

---

## 4. Klarifikasi Key Legacy yang TIDAK Diimplementasikan

Dokumentasi desain lama (`docs/notification-module/01-database-schema.md` & `03-business-flows.md`) pernah mencantumkan 3 pola key cache Redis berikut. Berdasarkan verifikasi 100% kode sumber `larisin-monolith`, **ketiga key ini TIDAK ADA**:

| Key Legacy (TIDAK ADA di Kode) | Fakta Implementasi Aktual di Monolith |
|---|---|
| `notif:unread:{userId}` | **Tidak ada cache Redis.** `NotificationService.getUnreadCount()` selalu menjalankan query langsung `prisma.notification.count({ where: { userId, isRead: false } })`. |
| `notif:prefs:{userId}` | **Tidak ada cache Redis.** `filterChannelsByPreference()` dan `getUserPreferences()` selalu memanggil `prisma.userNotificationPreference.upsert(...)` langsung ke PostgreSQL. |
| `notif:tokens:{userId}` | **Tidak ada cache Redis.** `DeviceService.getActiveTokens()` selalu menjalankan query langsung `prisma.deviceToken.findMany(...)` ke PostgreSQL. |

---

## 5. Perintah Inspeksi Redis untuk Debugging Lokal

Untuk memeriksa status key OTP dan idempotency secara lokal melalui `redis-cli`:

```bash
# Melihat semua key notifikasi & OTP yang sedang aktif (khusus dev/staging, JANGAN jalankan KEYS di produksi)
redis-cli KEYS "otp:*"
redis-cli KEYS "notif:*"

# Memantau publikasi notif:live secara real-time di terminal saat menguji InAppService
redis-cli PSUBSCRIBE "notif:live:*"

# Menghapus paksa lockout atau cooldown akun QA saat pengujian lokal
redis-cli DEL "otp:lockout:qa.user@larisin.local" "otp:cooldown:qa.user@larisin.local" "otp:hourly:qa.user@larisin.local"
```
