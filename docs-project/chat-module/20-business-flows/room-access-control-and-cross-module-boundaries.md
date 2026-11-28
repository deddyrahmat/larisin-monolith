---
title: Kontrol Akses Room, RBAC Tenant & Batas Lintas-Modul
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/repository/room.repository.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - scripts/seed/seed-user.ts
---

# Kontrol Akses Room, RBAC Tenant & Batas Lintas-Modul

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin isolasi privasi percakapan antar transaksi (*tenant & user isolation*) sehingga hanya pembeli pemilik pesanan, pemilik toko (*Vendor Owner*), dan staf toko yang memiliki izin RBAC tenant yang sah yang dapat membaca atau membalas pesan di dalam sebuah room chat, sambil menjaga batas komunikasi antar modul di dalam **Larisin Monolith**.
- **Aktor Terlibat**:
  - **Pembeli (`BUYER`)**: Berhak mengakses room di mana `room.buyerId === userId`.
  - **Pemilik Toko (`Vendor Owner`)**: Berhak mengakses room di mana `room.vendorId === userId` (berasal dari `VENDOR_CONTRACT.getShopById(shopId).userId`).
  - **Staf Toko (`Admin Toko`, `Layanan Pelanggan`)**: Memiliki izin tenant `chat:read` dan `chat:reply` (serta `order:read`) di `scripts/seed/seed-user.ts`.
  - **Super Admin / Platform Moderator**: Saat ini **terkunci keluar** dari `validateRoomAccess` (tidak memiliki bypass peran global).
  - **RoomService, USER_CONTRACT, VENDOR_CONTRACT, OrderPrismaService**: Menjalankan verifikasi akses dan pengayaan data lintas-modul.
- **Prakondisi**:
  - Pengguna telah terautentikasi melalui `JwtAuthGuard` (REST) atau `SocketAuthService` (WebSocket).
  - Data peran dan izin tenant sudah ter-seed melalui `scripts/seed/seed-user.ts`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Authenticated User (userId)
    participant Caller as Controller / ChatGateway / ChatMessagingService
    participant RS as RoomService.validateRoomAccess
    participant RDS as RedisService
    participant RR as RoomRepository (larisin_chats)
    participant UC as USER_CONTRACT (UserModule)

    Caller->>RS: validateRoomAccess(roomId, userId)
    RS->>RDS: GET room_access:{roomId}:{userId}
    alt cached === '1'
        RDS-->>RS: '1' (TTL 300s)
        RS-->>Caller: true (Fast Path)
    else Cache Miss (atau cached === '0' — Dead Negative Cache!)
        RS->>RR: findParticipant(roomId, userId)
        alt Record RoomParticipant Ada
            RR-->>RS: participant (Termasuk staf yang sudah dicabut!)
            RS->>RDS: SET room_access:{roomId}:{userId} '1' EX 300
            RS-->>Caller: true
        else Bukan Participant Tersimpan
            RS->>RR: findById(roomId)
            alt room.buyerId === userId || room.vendorId === userId
                RS->>RR: createParticipants(roomId, [{ userId, role }])
                RS->>RDS: SET room_access:{roomId}:{userId} '1' EX 300
                RS-->>Caller: true
            else Cek Staf Toko via USER_CONTRACT
                RS->>UC: validateUserPermissions(userId, ['chat:read', 'order:read'], room.shopId)
                alt check.is_authorized === true
                    RS->>RR: createParticipants(roomId, [{ userId, role: 'VENDOR' }])
                    RS->>RDS: SET room_access:{roomId}:{userId} '1' EX 300
                    RS-->>Caller: true
                else Ditolak
                    RS->>RDS: SET room_access:{roomId}:{userId} '0' EX 5 (Tidak pernah dibaca!)
                    RS-->>Caller: false
                end
            end
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Matriks Akses `validateRoomAccess(roomId, userId)` (`RoomService:150-189`)

| Aktor | Kondisi Evaluasi Aktual | Hasil Akses Read (`GET`) | Hasil Akses Write (`send_message` / `upload`) | Catatan Audit |
|---|---|---|---|---|
| **Buyer Pemilik Order** | `room.buyerId === userId` (auto-insert `RoomParticipant` jika hilang) | Diizinkan | Diizinkan | Juga dapat menutup room di `PATCH /:roomId/close` (P1). |
| **Vendor Owner** | `room.vendorId === userId` (auto-insert `RoomParticipant` jika hilang) | Diizinkan | Diizinkan | Resolved dari `VENDOR_CONTRACT.getShopById(shopId)`. |
| **Staf Toko (`Admin Toko` / `Layanan Pelanggan`)** | `USER_CONTRACT.validateUserPermissions(userId, ['chat:read', 'order:read'], room.shopId)` → `is_authorized: true` | Diizinkan | Diizinkan | `chat:reply` **tidak pernah dicek**; di-insert permanen ke `room_participants`! |
| **Staf Toko Lain (`Operasional Gudang` / `Keuangan Toko`)** | Tidak memiliki `chat:read` | Ditolak (`false`) | Ditolak (`false`) | Ditolak dengan `403 ACCESS_DENIED`. |
| **Staf yang Dicabut Aksesnya** | Jika sebelumnya pernah membuka room → sudah punya baris di `room_participants` | **Tetap Diizinkan (Bug P1!)** | **Tetap Diizinkan (Bug P1!)** | Baris `room_participants` diperiksa **sebelum** `USER_CONTRACT`. |
| **Super Admin / Platform Staff** | Bukan `buyerId`, bukan `vendorId`, bukan staf tenant toko tersebut | **Ditolak (`false`)** | **Ditolak (`false`)** | **Super Admin Lockout (P1)** — menghambat mediasi sengketa. |

### 3.2 Penegakan RBAC Tenant: Definisi vs Runtime

Pada `scripts/seed/seed-user.ts` (`L1957-2023`), dua izin tenant chat didefinisikan:

- `chat:read` (*Read customer chat messages and conversations*) — dimiliki oleh `Vendor Owner`, `Admin Toko`, `Layanan Pelanggan`.
- `chat:reply` (*Reply to customer chat messages*) — dimiliki oleh `Vendor Owner`, `Admin Toko`, `Layanan Pelanggan`.

Di runtime `src/modules/chat/`, hanya kombinasi `['chat:read', 'order:read']` yang pernah dikirim ke `USER_CONTRACT.validateUserPermissions()` (di `RoomService:86`, `L109`, `L175`). Izin **`chat:reply` tidak pernah diperiksa di mana pun** — baik di `ChatMessagingService.sendMessage()`, `MessageController.uploadFile()`, maupun `ChatGateway`.

### 3.3 Batas Lintas-Modul Aktual

- **Kontrak Resmi (Compliant)**:
  - `USER_CONTRACT` (`UserModule`): `getUserById()` dan `validateUserPermissions()`.
  - `VENDOR_CONTRACT` (`VendorModule`): `getShopById()`.
  - `EventEmitter2` (`OrderModule` → `ChatModule`): `suborder.completed`, `suborder.cancelled`, `suborder.returned`.
  - `CHAT_CONTRACT` (`ChatModule` → ekspor): `createRoom()`, `sendSystemMessage()` (saat ini **0 pemanggil eksternal**).
- **Utang Teknis Lintas-Modul (`OrderPrismaService`)**:
  - `RoomService` menginjeksi langsung `OrderPrismaService` pada **3 titik**:
    1. `L50`: `createOrGetRoom()` → cek keberadaan & status `SubOrder`.
    2. `L222`: `enrichRoomDetail()` → ambil `SubOrder` + `items` untuk `orderInfo`.
    3. `L273`: `findRoomsByUserId()` → ambil `SubOrder` + `items` di dalam `Promise.all(result.rooms.map(...))` (**N+1 query** lintas database!).

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Side-Effect Tersembunyi pada Operasi Baca**: Memanggil `validateRoomAccess()` untuk staf toko atau buyer/vendor yang belum ada di `room_participants` akan melakukan `INSERT INTO room_participants` (`createParticipants`) meskipun caller hanya memanggil endpoint `GET`!
- **Redis Cache**: `room_access:{roomId}:{userId}` menyimpan `'1'` selama 300 detik dan `'0'` selama 5 detik (namun `'0'` tidak pernah dibaca kembali).

---

## 5. Penanganan Error & Edge Cases

- **Gagal memanggil `USER_CONTRACT.validateUserPermissions()`**: Blok `try/catch` (`RoomService:88, 111, 181`) menelan galat secara diam-diam (*fail-closed*) sehingga akses ditolak (`false` / `403`).
- **Endpoint Tanpa `validateRoomAccess`**:
  - `ChatMediaController.uploadAttachment` (`POST /chats/:chatId/media/attachment`) — P0 IDOR.
  - `ChatGateway.handleTypingStart`, `handleTypingStop`, `handleMarkAsRead` — P1 membership bypass.
  - `MessageController.abortVideoUpload` — P1 (hanya memverifikasi kepemilikan sesi Redis).

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 5 Temuan Kritis Akses & Batas Lintas-Modul
>
> 1. **P0 Cross-Tenant Inbox IDOR (`RoomController.getRooms`, `room.controller.ts:68` & `room.repository.ts:57`)**:
>    - `RoomController.getRooms()` meneruskan `request.headers?.['x-shop-id'] || request.headers?.['x-tenant-id'] || queryShopId || request.user?.shopId` langsung ke `RoomRepository.findRoomsByUserId()` **tanpa memverifikasi** apakah `request.user.sub` adalah pemilik atau staf toko tersebut!
>    - Di `RoomRepository:53-58`, klausa query adalah `OR: [{ buyerId: userId }, { vendorId: userId }, { participants: { some: { userId } } }, ...(shopId ? [{ shopId }] : [])]`.
>    - **Dampak Eksploitasi**: Pelanggan biasa mana pun dapat mengirim `GET /api/v1/chat/rooms?shopId=<TARGET_SHOP_ID>` atau header `x-shop-id: <TARGET_SHOP_ID>` dan langsung melihat seluruh daftar percakapan, pratinjau pesan terakhir (`lastMessage`), nama pelanggan, dan `orderInfo` milik toko pesaing!
> 2. **P1 Retensi Akses Permanen Staf yang Dicabut (`RoomService:155-159`)**:
>    - Karena `findParticipant(roomId, userId)` dicek lebih dulu daripada `USER_CONTRACT.validateUserPermissions()`, mantan staf toko yang pernah membuka room sebelum dinonaktifkan akan terus lolos `validateRoomAccess` selamanya (dan juga lolos kueri inbox `{ participants: { some: { userId } } }`).
> 3. **P1 `chat:reply` Tidak Ditegakkan di Runtime**:
>    - Staf dengan peran *read-only* di masa depan tidak dapat dibedakan dari staf yang berhak membalas pesan karena `ChatMessagingService.sendMessage()` dan `MessageController.uploadFile()` hanya memanggil `validateRoomAccess` (yang mengecek `chat:read`).
> 4. **P1 Super Admin Lockout**:
>    - Tidak ada pengecekan `isPlatformAdminOrStaff(role)` pada `validateRoomAccess` maupun `createOrGetRoom`, sehingga tim CS platform / mediator sengketa tidak bisa menginspeksi percakapan tanpa query DB manual.
> 5. **P2 Dead Negative Cache `'0'` & N+1 `OrderPrismaService` (`L273`)**:
>    - Nilai `'0'` di `room_access:{roomId}:{userId}` tidak pernah dibaca (`L153`), dan setiap pemanggilan `GET /chat/rooms?limit=50` menembakkan 50 query paralel ke `larisin_orders` melalui `OrderPrismaService`.

---

## 7. Referensi Lintas-Dokumen

- [Permission Catalog (chat:read & chat:reply)](../40-security/permission-catalog.md)
- [Security Controls & 24 Temuan Audit](../40-security/security-controls.md)
- [Panduan Hardening Endpoints & WebSocket](../50-guides/protecting-chat-endpoints-and-ws.md)
- [ADR-0006: OrderPrismaService Direct Injection Tech Debt](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)
- [Refactoring OrderPrismaService & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
- [User Module](../../user-module/README.md) | [Vendor Module](../../vendor-module/README.md) | [Order Module](../../order-module/README.md) | [Notification Module](../../notification-module/README.md) | [Payment Module](../../payment-module/README.md)
