---
title: ERD & Kamus Data Chat Module (Prisma 7 PostgreSQL)
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/chat/schema.prisma
  - src/modules/chat/repository/chat-prisma.service.ts
  - src/modules/chat/repository/room.repository.ts
  - src/modules/chat/repository/message.repository.ts
  - src/core/database/database-pool.helper.ts
  - .env.example
---

# ERD & Kamus Data Chat Module

**Chat Module** menggunakan database PostgreSQL terdedikasi bernama **`larisin_chats`** melalui **Prisma Client v7** dengan driver adapter **`@prisma/adapter-pg`** (`output = "../../../node_modules/@prisma/client-chat"`). Skema ini secara sengaja **tidak menggunakan Foreign Key fisik** ke database modul lain (`larisin_users`, `larisin_vendors`, `larisin_orders`, `larisin_products`); seluruh referensi lintas-modul disimpan sebagai kolom `String` UUID/ID.

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    Room ||--o{ RoomParticipant : "has participants (ON DELETE CASCADE)"
    Room ||--o{ Message : "contains messages (ON DELETE CASCADE)"

    Room {
        string id PK "UUID"
        RoomType type "TRANSACTION | PRODUCT_INQUIRY"
        RoomStatus status "ACTIVE (default) | CLOSED | ARCHIVED"
        string order_id "Nullable, ref SubOrder.id"
        string product_id "Nullable, ref Product.id (Fase 2)"
        string shop_id "Ref Shop.id"
        string buyer_id "Ref User.id (Pembeli)"
        string vendor_id "Ref User.id (Pemilik Toko)"
        datetime last_message_at "Nullable (NO INDEX!)"
        datetime closed_at "Nullable"
        string closed_reason "Nullable"
        datetime created_at "Default now()"
        datetime updated_at "Auto updatedAt"
    }

    RoomParticipant {
        string id PK "UUID"
        string room_id FK "Ref rooms.id"
        string user_id "Ref User.id (Buyer / Owner / Staff)"
        ParticipantRole role "BUYER | VENDOR | SYSTEM"
        datetime last_read_at "Nullable"
        datetime joined_at "Default now()"
    }

    Message {
        string id PK "UUID"
        string room_id FK "Ref rooms.id"
        string sender_id "Ref User.id atau 'SYSTEM'"
        ParticipantRole sender_role "BUYER | VENDOR | SYSTEM"
        MessageType type "TEXT | IMAGE | VIDEO | DOCUMENT | SYSTEM"
        text content "Plaintext teks atau URL media"
        json metadata "Nullable (filename, size, mimeType, fileId)"
        varchar client_message_id "Nullable, max 64 chars"
        boolean is_deleted "Default false (Unused)"
        datetime deleted_at "Nullable (Unused)"
        datetime created_at "Default now()"
    }
```

---

## 2. Daftar Enum Prisma (4 Enum)

| Enum | Nilai | Penggunaan Aktual di Runtime |
|---|---|---|
| `RoomType` | `TRANSACTION`, `PRODUCT_INQUIRY` | Hanya `TRANSACTION` yang aktif di Fase 1. Permintaan `PRODUCT_INQUIRY` ditolak `501 FEATURE_NOT_AVAILABLE` oleh `RoomService.createOrGetRoom()`. |
| `RoomStatus` | `ACTIVE`, `CLOSED`, `ARCHIVED` | Hanya `ACTIVE` dan `CLOSED` yang digunakan di repository/controller. Nilai **`ARCHIVED` tidak pernah dipakai** di kode sumber saat ini. |
| `MessageType` | `TEXT`, `IMAGE`, `VIDEO`, `DOCUMENT`, `SYSTEM` | Seluruh 5 nilai aktif. Catatan keamanan: `ChatMessagingService` tidak melarang klien mengirim `type: 'SYSTEM'` melalui WebSocket (temuan P1). |
| `ParticipantRole` | `BUYER`, `VENDOR`, `SYSTEM` | `BUYER` untuk pembeli, `VENDOR` untuk pemilik toko maupun staf toko yang lolos izin, `SYSTEM` untuk pesan sistem (`senderId = 'SYSTEM'`). |

---

## 3. Kamus Data Detail (3 Model)

### 3.1 Model `Room` (Tabel `rooms`)

| Kolom Prisma | Kolom SQL | Tipe | Nullable | Default / Constraint | Deskripsi |
|---|---|---|---|---|---|
| `id` | `id` | `String` | Tidak | `@id @default(uuid())` | Primary key room chat. |
| `type` | `type` | `RoomType` | Tidak | — | Jenis percakapan (`TRANSACTION` / `PRODUCT_INQUIRY`). |
| `status` | `status` | `RoomStatus` | Tidak | `@default(ACTIVE)` | Status aktif atau tertutup. |
| `orderId` | `order_id` | `String` | Ya | `@@index`, `@@unique([orderId, type])` | ID `SubOrder` dari `OrderModule` (wajib saat `TRANSACTION`). |
| `productId` | `product_id` | `String` | Ya | `@@index` | ID produk untuk Fase 2 (`PRODUCT_INQUIRY`); saat ini selalu `NULL`. |
| `shopId` | `shop_id` | `String` | Tidak | `@@index` | ID toko dari `VendorModule`. |
| `buyerId` | `buyer_id` | `String` | Tidak | `@@index` | ID akun pembeli (`User.id`). |
| `vendorId` | `vendor_id` | `String` | Tidak | `@@index` | ID akun pemilik toko (`shop.userId`). |
| `lastMessageAt` | `last_message_at` | `DateTime` | Ya | — | Timestamp pesan terakhir untuk pengurutan inbox (tidak punya indeks!). |
| `closedAt` | `closed_at` | `DateTime` | Ya | — | Waktu penutupan room; di-reset ke `NULL` saat *auto-reopen*. |
| `closedReason` | `closed_reason` | `String` | Ya | — | Alasan penutupan (`ORDER_CANCELLED`, `ORDER_RETURNED`, `MANUAL`, dll.). |
| `createdAt` | `created_at` | `DateTime` | Tidak | `@default(now())` | Waktu pembuatan room. |
| `updatedAt` | `updated_at` | `DateTime` | Tidak | `@updatedAt` | Waktu pembaruan terakhir baris room. |

### 3.2 Model `RoomParticipant` (Tabel `room_participants`)

| Kolom Prisma | Kolom SQL | Tipe | Nullable | Default / Constraint | Deskripsi |
|---|---|---|---|---|---|
| `id` | `id` | `String` | Tidak | `@id @default(uuid())` | Primary key entri partisipan. |
| `roomId` | `room_id` | `String` | Tidak | FK → `rooms.id` (`Cascade`), `@@unique([roomId, userId])` | Referensi ke room chat. |
| `userId` | `user_id` | `String` | Tidak | `@@index`, `@@unique([roomId, userId])` | ID pengguna (`buyerId`, `vendorId`, atau staf toko yang pernah membuka room). |
| `role` | `role` | `ParticipantRole` | Tidak | — | Peran partisipan di dalam room (`BUYER` atau `VENDOR`). |
| `lastReadAt` | `last_read_at` | `DateTime` | Ya | — | Waktu terakhir pengguna membaca room; dipakai sebagai fallback hitung unread saat key Redis kosong. |
| `joinedAt` | `joined_at` | `DateTime` | Tidak | `@default(now())` | Waktu pengguna ditambahkan sebagai partisipan. |

### 3.3 Model `Message` (Tabel `messages`)

| Kolom Prisma | Kolom SQL | Tipe | Nullable | Default / Constraint | Deskripsi |
|---|---|---|---|---|---|
| `id` | `id` | `String` | Tidak | `@id @default(uuid())` | Primary key pesan; dipakai juga sebagai `cursor` paginasi riwayat. |
| `roomId` | `room_id` | `String` | Tidak | FK → `rooms.id` (`Cascade`), `@@index([roomId, createdAt])` | Referensi ke room chat. |
| `senderId` | `sender_id` | `String` | Tidak | `@@index`, `@@unique([senderId, clientMessageId])` | ID pengirim pesan atau string literal `'SYSTEM'`. |
| `senderRole` | `sender_role` | `ParticipantRole` | Tidak | — | Peran pengirim (`BUYER`, `VENDOR`, `SYSTEM`). |
| `type` | `type` | `MessageType` | Tidak | `@default(TEXT)` | Jenis konten pesan. |
| `content` | `content` | `String` (`@db.Text`) | Tidak | — | Isi pesan teks (*plaintext*, maks 2000 karakter di validasi `ChatMessagingService`) atau URL publik lampiran. |
| `metadata` | `metadata` | `Json` | Ya | — | Metadata lampiran (`filename`, `size`, `mimeType`, `fileId`) atau atribut tambahan tak tervalidasi. |
| `clientMessageId` | `client_message_id` | `String` (`@db.VarChar(64)`) | Ya | `@@index`, `@@unique([senderId, clientMessageId])` | Kunci idempotensi buatan klien untuk mencegah duplikasi saat retry WebSocket. |
| `isDeleted` | `is_deleted` | `Boolean` | Tidak | `@default(false)` | Flag *soft-delete* (belum digunakan di endpoint/query mana pun). |
| `deletedAt` | `deleted_at` | `DateTime` | Ya | — | Timestamp *soft-delete* (belum digunakan di endpoint/query mana pun). |
| `createdAt` | `created_at` | `DateTime` | Tidak | `@default(now())`, `@@index([roomId, createdAt])` | Waktu pembuatan pesan (diurutkan `DESC` di `MessageRepository`). |

---

## 4. Constraint Unik, Indeks & Anomali PostgreSQL

### 4.1 Daftar Indeks & Unique Constraints Aktual

- **`rooms`**:
  - `@@unique([orderId, type], name: "unique_transaction_room")`
  - `@@index([orderId])`, `@@index([productId])`, `@@index([buyerId])`, `@@index([vendorId])`, `@@index([shopId])`, `@@index([status])`, `@@index([type, status])`
- **`room_participants`**:
  - `@@unique([roomId, userId])`, `@@index([userId])`
- **`messages`**:
  - `@@unique([senderId, clientMessageId])`, `@@index([roomId, createdAt])`, `@@index([senderId])`, `@@index([clientMessageId])`

### 4.2 Nuansa & Temuan Audit Skema

> [!WARNING] Implementation Note: 4 Anomali Skema & Query Aktual
>
> 1. **Nuansa PostgreSQL `NULL != NULL` pada `unique_transaction_room`**: Karena PostgreSQL standar menganggap setiap `NULL` berbeda pada *unique index*, beberapa room `PRODUCT_INQUIRY` dengan `orderId = NULL` diizinkan berdampingan pada Fase 2. Namun untuk `TRANSACTION`, `orderId` selalu terisi sehingga keunikan 1 room per `subOrderId` tetap terjaga (meski `createOrGetRoom` belum menangani error Prisma `P2002` saat *race condition*).
> 2. **Hilangnya Indeks `lastMessageAt` & Bug `NULLS FIRST`**: `RoomRepository.findRoomsByUserId()` (`L64`) mengurutkan inbox dengan `orderBy: { lastMessageAt: 'desc' }`. Di PostgreSQL, `ORDER BY last_message_at DESC` secara bawaan menerapkan **`NULLS FIRST`**, sehingga room yang baru dibuat (belum ada pesan, `lastMessageAt = NULL`) justru melompat ke paling atas inbox, dan tanpa indeks komposit (mis. `@@index([buyerId, status, lastMessageAt])` atau `@@index([shopId, status, lastMessageAt])`) kueri memicu *sort* di memori.
> 3. **Kolom & Enum Belum Terpakai**: `Message.isDeleted`, `Message.deletedAt`, dan `RoomStatus.ARCHIVED` tersedia di skema, tetapi belum ada endpoint *delete/archive* dan `MessageRepository.findByRoomId()` belum memfilter `isDeleted: false`.
> 4. **Akses Staf Permanen via `RoomParticipant`**: Saat staf toko mengakses room, `RoomService.validateRoomAccess()` (`L177`) menulis baris permanen di `room_participants`. Karena tidak ada mekanisme penghapusan saat staf dicabut perannya di `VendorModule`, baris ini membuat akses tetap terbuka selamanya (temuan P1).

---

## 5. Konfigurasi Connection Pool & Seeding

Konfigurasi di `src/modules/chat/repository/chat-prisma.service.ts` dan `.env.example`:

- **Variabel Lingkungan**: `CHAT_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_chats?schema=public"`
- **Pool Limits (`createOptimizedPgPool`)**:
  - `moduleName: 'chat'` → membaca `DB_POOL_MAX_CHAT` (default `2` di `ChatPrismaService:22` dan `.env.example:33`) dan `DB_POOL_MIN_DEFAULT` (default `1`).
  - `DB_POOL_IDLE_TIMEOUT_MS=30000` (30 detik) dan `DB_POOL_CONNECTION_TIMEOUT_MS=5000` (5 detik).
  - **Observability**: `attachQueryPerformanceLogger(this, { moduleName: 'Chat' })` mencatat peringatan otomatis bila kueri melebihi `DB_SLOW_QUERY_THRESHOLD_MS=150`.
  - **Graceful Shutdown**: `onModuleDestroy()` memanggil `closePrismaAndPool(this, this.pool, 'Chat')`.
- **Seed Scripts**: Saat ini terdapat **0 script seeder** untuk database `larisin_chats` di `scripts/seed/`. Tabel `rooms`, `room_participants`, dan `messages` kosong secara default setelah migrasi dan terisi secara organik saat transaksi berlangsung.

---

## 6. Klasifikasi Data Privasi & Kepatuhan UU PDP

| Tabel & Kolom | Klasifikasi PII | Status Enkripsi & Retensi Aktual | Risiko & Rekomendasi |
|---|---|---|---|
| `messages.content` | **PII Sensitif (Potensial)** — Pembeli/penjual kerap bertukar alamat rumah, nomor telepon, nomor rekening pengembalian, atau foto KTP/resi. | Disimpan sebagai **plaintext** (`TEXT`) di PostgreSQL tanpa enkripsi *at-rest* tingkat kolom dan tanpa TTL retensi. | Dokumentasikan retensi data sesuai UU PDP; pertimbangkan *redaction*/masking PII otomatis atau enkripsi kolom sensitif di fase berikutnya. |
| `messages.metadata` | **Metadata Lampiran** (`filename`, `fileId`, URL publik File Gateway). | Disimpan sebagai `JSONB` terbuka; URL publik File Gateway dapat diakses tanpa *signed URL* berbatas waktu. | Tambahkan *signed URL* / TTL akses media untuk bukti transaksi & sengketa. |
| `rooms.buyer_id`, `vendor_id`, `room_participants.user_id` | **Identifier Pseudonim (UUID)** | Tidak menyimpan nama/email langsung di `larisin_chats` (diperkaya runtime via `USER_CONTRACT`). | **Gap Penghapusan Akun**: Belum ada `@OnEvent('user.deleted')` di `ChatListener` untuk menganonimkan atau menghapus riwayat pesan pengguna sesuai hak penghapusan UU PDP. |

Lihat panduan operasional dan retensi selengkapnya di [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md).
