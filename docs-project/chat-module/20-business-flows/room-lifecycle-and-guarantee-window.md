---
title: Siklus Hidup Room Transaksi & Jendela Garansi 7 Hari
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/repository/room.repository.ts
  - src/modules/chat/dto/create-room.dto.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/prisma/chat/schema.prisma
---

# Siklus Hidup Room Transaksi & Jendela Garansi 7 Hari

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mengatur pembukaan, pemakaian ulang (*idempotent get-or-create*), pembukaan kembali otomatis (*auto-reopen*), dan penutupan ruang percakapan berbasis transaksi (`RoomType.TRANSACTION`) mengikuti standar perlindungan konsumen e-commerce 2026 (jendela garansi purnajual **7 hari** setelah pesanan selesai), sekaligus memblokir *pre-purchase spam* di Fase 1 melalui gerbang `501 PRODUCT_INQUIRY` dan strategi **Two-Tier Help Deflection**.
- **Aktor Terlibat**:
  - **Pembeli (`BUYER`)**: Membuka room dari halaman detail pesanan B2C Storefront (`subOrderId`), atau diarahkan ke FAQ/bantuan terstruktur (Tier 1) sebelum chat transaksi (Tier 2).
  - **Pemilik Toko / Staf Toko Berizin (`VENDOR`)**: Membuka atau menanggapi room transaksi toko di B2B Seller Center.
  - **Order Module (`EventEmitter2`)**: Memancarkan event `suborder.completed`, `suborder.cancelled`, dan `suborder.returned` yang didengarkan oleh `ChatListener`.
  - **RoomController, RoomService, RoomRepository, ChatListener & ChatGateway**: Menegakkan aturan kelayakan status pesanan, perubahan status `ACTIVE` ↔ `CLOSED`, penulisan pesan sistem, dan penyiaran `room_closed`.
- **Prakondisi**:
  - Klien terautentikasi via `JwtAuthGuard` untuk panggilan REST (`POST /api/v1/chat/rooms`, `PATCH /api/v1/chat/rooms/:roomId/close`).
  - `SubOrder` sudah ada di `larisin_orders` dan `Shop` valid di `VendorModule`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Buyer / Vendor Staff
    participant RC as RoomController
    participant RS as RoomService
    participant OP as OrderPrismaService (Tech Debt)
    participant VC as VENDOR_CONTRACT
    participant UC as USER_CONTRACT
    participant RR as RoomRepository (larisin_chats)
    participant CL as ChatListener (EventEmitter2)
    participant GW as ChatGateway

    rect rgb(240, 248, 255)
        Note over User,RR: Fase 1 — POST /api/v1/chat/rooms (Create, Get, atau Auto-Reopen)
        User->>RC: POST /api/v1/chat/rooms { type, orderId, shopId }
        RC->>RS: createOrGetRoom(dto, request.user.sub)
        alt dto.type === 'PRODUCT_INQUIRY'
            RS-->>RC: 501 NotImplementedException (FEATURE_NOT_AVAILABLE, Q1 2027)
        else dto.type === 'TRANSACTION'
            RS->>OP: subOrder.findUnique(orderId)
            RS->>VC: getShopById(shopId) -> actualVendorId
            RS->>RS: Hitung isOrderEligibleForChat (In-Flight / Dispute / Completed <= 7d)
            RS->>RR: findByOrderId(orderId)
            alt Room Sudah Ada (existingRoom)
                RS->>UC: Cek buyer/vendorId atau validateUserPermissions(['chat:read','order:read'], shopId)
                opt existingRoom.status === 'CLOSED' && isOrderEligibleForChat
                    RS->>RR: reopenRoom(existingRoom.id) -> ACTIVE
                end
                RS-->>RC: { ...room, isExisting: true }
            else Room Belum Ada
                RS->>UC: Verifikasi otorisasi user
                alt !isOrderEligibleForChat
                    RS-->>RC: 403 GUARANTEE_EXPIRED (jika COMPLETED > 7d) atau ORDER_NOT_ACTIVE
                else Eligible
                    RS->>RR: create(Room) + createParticipants([BUYER, VENDOR])
                    RS-->>RC: { ...room, isExisting: false }
                end
            end
        end
    end

    rect rgb(255, 248, 240)
        Note over CL,GW: Fase 2 — Transisi Otomatis dari Event OrderModule
        CL->>CL: @OnEvent('suborder.completed') -> Log & NO-OP (Tetap ACTIVE 7 hari)
        CL->>RS: @OnEvent('suborder.cancelled' / 'suborder.returned') -> closeTransactionRoom(orderId, reason)
        RS->>RR: closeRoom(room.id, reason) -> CLOSED
        CL->>RS: sendSystemMessage(room.id, closedMessage)
        CL->>GW: broadcastRoomClosed(room.id, reason) -> emit('room_closed')
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Gerbang `PRODUCT_INQUIRY` (501) & Two-Tier Help Deflection

1. `CreateRoomDto` menerima `type` bernilai `'TRANSACTION'` atau `'PRODUCT_INQUIRY'`.
2. Di baris paling awal `RoomService.createOrGetRoom()` (`L35-41`), jika `dto.type === 'PRODUCT_INQUIRY'`, server langsung melempar `NotImplementedException` (HTTP `501`) dengan payload `{ code: 'FEATURE_NOT_AVAILABLE', message: 'Product Inquiry Chat belum tersedia. Fitur ini akan hadir di Fase 2.', details: { plannedRelease: 'Q1 2027', currentPhase: 1 } }`.
3. Di sisi B2C Storefront, penolakan ini dipasangkan dengan pola **Two-Tier Help Deflection**:
   - **Tier 1 (Self-Service Deflection)**: Halaman produk dan pusat bantuan menyediakan spesifikasi produk, estimasi ongkir, kebijakan garansi, dan FAQ tanpa membuka sesi chat.
   - **Tier 2 (Transaction Escalation)**: Setelah pembeli membuat pesanan (`subOrderId` terbentuk), tombol **"Chat Penjual"** memanggil `POST /api/v1/chat/rooms` dengan `type: 'TRANSACTION'`.

### 3.2 Matriks Kelayakan Status Pesanan & Jendela Garansi 7 Hari

`RoomService.createOrGetRoom()` (`L68-78`) mengevaluasi kelayakan pesanan (`isOrderEligibleForChat`) dari 3 kelompok status `SubOrder`:

| Kelompok Status | Nilai Status `SubOrder` | Boleh Buat Room Baru? | Memicu Auto-Reopen Room `CLOSED`? |
|---|---|---|---|
| **In-Flight (6 status)** | `PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED` | Ya | Ya |
| **Dispute & Return (4 status)** | `RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION` | Ya | Ya |
| **Completed <= 7 Hari** | `COMPLETED` dengan `Date.now() - updatedAt <= 7 * 24 * 60 * 60 * 1000` | Ya | Ya |
| **Completed > 7 Hari** | `COMPLETED` melewati 7 hari | Tidak (`403 GUARANTEE_EXPIRED`) | Tidak (mengembalikan room `CLOSED` read-only bila sudah ada) |
| **Terminal Lainnya** | `CANCELLED`, `RETURNED`, `REFUNDED`, dll. | Tidak (`403 ORDER_NOT_ACTIVE`) | Tidak (mengembalikan room `CLOSED` read-only bila sudah ada) |

### 3.3 Perilaku `ChatListener` terhadap 3 Event `OrderModule`

`src/modules/chat/service/chat.listener.ts` mendaftarkan tepat **3 `@OnEvent` handler**:

1. **`@OnEvent('suborder.completed')` (`L12-20`)**: **Intentional NO-OP**. Hanya mencatat log bahwa room dibiarkan tetap `ACTIVE` untuk jendela garansi 7 hari.
2. **`@OnEvent('suborder.cancelled')` (`L22-25`)**: Memanggil `handleOrderEvent(payload, 'ORDER_CANCELLED')` → menutup room (`status: 'CLOSED'`, `closedAt`, `closedReason: 'ORDER_CANCELLED'`), menulis pesan sistem (`MessageType.SYSTEM`), lalu menyiarkan event WS `room_closed` ke seluruh socket dalam room.
3. **`@OnEvent('suborder.returned')` (`L27-30`)**: Memanggil `handleOrderEvent(payload, 'ORDER_RETURNED')` → menutup room, menulis pesan sistem, lalu menyiarkan `room_closed`.

### 3.4 Penutupan Manual via `PATCH /api/v1/chat/rooms/:roomId/close`

`RoomController.closeRoom()` (`L101-121`) memeriksa `validateRoomAccess`, mencari room aktif dengan `findActiveById`, lalu memanggil `closeTransactionRoom(room.orderId, reason ?? 'MANUAL')`.

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Database `larisin_chats`**:
  - `POST /chat/rooms` (baru): `INSERT INTO rooms` + `INSERT INTO room_participants` (2 baris: `BUYER` dan `VENDOR`).
  - `POST /chat/rooms` (auto-reopen): `UPDATE rooms SET status = 'ACTIVE', closed_at = NULL, closed_reason = NULL`.
  - `suborder.cancelled` / `suborder.returned`: `UPDATE rooms SET status = 'CLOSED', closed_at = NOW(), closed_reason = ...` + `INSERT INTO messages (sender_id='SYSTEM', sender_role='SYSTEM', type='SYSTEM', ...)`.
- **WebSocket Broadcast**:
  - `ChatGateway.broadcastRoomClosed(roomId, reason)` memancarkan event `room_closed` dengan `{ roomId, reason, message }` ke room `roomId`.
  - Perhatikan ketidaksinkronan peta pesan: `ChatListener.getRoomClosedMessage()` mengenali `ORDER_RETURNED` & `GUARANTEE_EXPIRED`, sedangkan `ChatGateway.getRoomClosedMessage()` (`L269-277`) hanya memetakan `ORDER_COMPLETED`, `ORDER_CANCELLED`, `MANUAL` (selain itu jatuh ke fallback `'Chat ini telah ditutup.'`).
- **Database `larisin_orders` (Read-Only Tech Debt)**:
  - `RoomService` membaca `subOrder` langsung via `OrderPrismaService` (`L50`).

---

## 5. Penanganan Error & Edge Cases

| Kasus / Kondisi | HTTP / Kode Error | Perilaku Aktual |
|---|---|---|
| `type === 'PRODUCT_INQUIRY'` | `501 FEATURE_NOT_AVAILABLE` | Ditolak eksplisit dengan informasi `plannedRelease: 'Q1 2027'`. |
| `orderId` kosong pada `TRANSACTION` | `400 INVALID_REQUEST` | Ditolak oleh `CreateRoomDto` atau `RoomService:47`. |
| `SubOrder` tidak ditemukan | `404 ORDER_NOT_FOUND` | Ditolak sebelum membuat room. |
| `order.shopId !== dto.shopId` | `422 INVALID_SHOP` | Mencegah pengikatan pesanan ke toko yang salah. |
| User bukan buyer, bukan owner, dan tidak punya `['chat:read', 'order:read']` | `403 ORDER_ACCESS_DENIED` | Ditolak baik saat room sudah ada maupun belum ada. |
| Pesanan `COMPLETED` > 7 hari & room belum pernah dibuat | `403 GUARANTEE_EXPIRED` | Evaluasi *lazy* saat pembukaan room baru. |
| Pesanan `CANCELLED` / `RETURNED` & room belum pernah dibuat | `403 ORDER_NOT_ACTIVE` | Mengembalikan daftar `allowedStatuses` pada `details`. |
| Room sudah ada & `CLOSED`, pesanan sudah `COMPLETED` > 7 hari | `201` (body `statusCode: 200`, `isExisting: true`) | Room tetap dikembalikan dalam status `CLOSED` agar riwayat bisa dibaca (*read-only*). |

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 4 Gap Siklus Hidup Room di Kode Aktual
>
> 1. **Tidak Ada Cron Auto-Close Pasca 7 Hari (0 `@Cron` Tasks)**: Karena `suborder.completed` adalah NO-OP dan belum ada *scheduled job* di `ChatModule`, room dari pesanan yang sudah melewati 7 hari tetap berstatus `ACTIVE` di database (pembeli/penjual masih dapat mengirim pesan bila room sudah pernah dibuat sebelum hari ke-7!). Evaluasi `GUARANTEE_EXPIRED` saat ini hanya berjalan *lazy* saat `POST /chat/rooms` untuk room yang belum pernah ada.
> 2. **Non-Transactional Race Condition pada `createOrGetRoom()`**: Cek `findByOrderId`, `create`, dan `createParticipants` (`L81`, `L136`, `L143`) tidak dibungkus transaksi Prisma dan tidak menangkap galat `P2002` pada constraint `unique_transaction_room`. Dua klik serentak pada tombol "Chat Penjual" dapat memicu `500 Internal Server Error` atau room tanpa baris `RoomParticipant` jika proses terhenti di antara `L136` dan `L143`.
> 3. **Celah `PATCH /chat/rooms/:roomId/close` (Temuan P1)**:
>    - Hanya mengecek `validateRoomAccess`, sehingga **pembeli (`BUYER`) juga dapat menutup room secara sepihak** (tidak dibatasi ke admin/vendor).
>    - Tidak menulis `MessageType.SYSTEM` dan **tidak memanggil `chatGateway.broadcastRoomClosed()`**, sehingga lawan bicara tidak mendapat notifikasi realtime saat room ditutup manual.
>    - Mengirim `room.orderId` ke `closeTransactionRoom(room.orderId, ...)` — jika di Fase 2 ada room tanpa `orderId`, penutupan akan gagal.
> 4. **Anomali HTTP Status `POST /chat/rooms`**: Meskipun `RoomController.createRoom()` mengembalikan `statusCode: 200` pada objek return saat `isExisting === true`, ketiadaan dekorator `@HttpCode` dan ketiadaan properti `meta` membuat `ResponseInterceptor` selalu mengirim HTTP status `201 Created` dan `body.statusCode: 201`.

---

## 7. Referensi Lintas-Dokumen

- [Order Module — Order State Machine & Fulfillment](../../order-module/20-business-flows/order-state-machine-and-fulfillment.md)
- [Order Module — Disputes, Returns & Evidence Media](../../order-module/20-business-flows/disputes-returns-and-evidence-media.md)
- [ADR-0001: Transaction-Only MVP & 7-Day Guarantee Window](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md)
- [Referensi REST Rooms & Messages](../30-api-reference/rooms-and-messages-rest.md)
- [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
