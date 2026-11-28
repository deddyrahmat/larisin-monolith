---
title: "Histori 2026: Migrasi Monolith Chat Service & Perbaikan Bug HTTP 400"
module: chat-module
doc_type: history
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/dto/create-room.dto.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/prisma/chat/schema.prisma
---

# Histori 2026: Migrasi Monolith Chat Service & Perbaikan Bug HTTP 400

- **Periode**: September – Oktober 2026
- **Status**: `Resolved` *(dengan 2 backlog lanjutan: hapus `ChatMediaController` [P0-2] dan migrasi `OrderPrismaService` ke `ORDER_CONTRACT` [P1-9])*
- **Dokumen Legacy yang Dikonsolidasikan**: `docs/migration-plans/plan-chat.md`, `docs/migration-plans/chat-service/01-overview.md` s.d. `04-events-and-wiring.md`, dan `docs/fix-plans/chat-400-bug/README.md` + `00..04`

---

## 1. Ringkasan Eksekutif

Pada fase konsolidasi arsitektur dari *microservices* menjadi **Larisin Modular Monolith** (NestJS 12 + Fastify + Prisma 7 `@prisma/adapter-pg` + PostgreSQL 16), `chat-service` yang sebelumnya berdiri sendiri dengan transportasi gRPC, Kafka, Kong, dan JWT `RS256` dipindahkan ke dalam `src/modules/chat/`. Pasca-migrasi awal, terdapat lima insiden dan divergensi utama yang langsung memblokir fungsi pembuatan room chat transaksi (`POST /api/v1/chat/rooms` selalu `400 Bad Request`), memutus *event listener* penutupan room, serta meninggalkan dua utang arsitektur yang masih tercatat hingga audit November 2026.

---

## 2. Kronologi Masalah & Resolusi Teknis

### A. Bug HTTP `400 Bad Request` (`Invalid Room Type`) Akibat ESM `@IsEnum(RoomType)`

- **Gejala**: Setiap percobaan pembeli maupun penjual membuka ruang obrolan transaksi melalui `POST /api/v1/chat/rooms` dengan payload `{ type: "TRANSACTION", orderId, shopId }` gagal dengan `400 Bad Request`.
- **Akar Masalah**: Di dalam lingkungan ESM + Prisma 7 di `larisin-monolith`, `CreateRoomDto` (`src/modules/chat/dto/create-room.dto.ts`) semula mengimpor `RoomType` dari `@prisma/client-chat` dan meneruskannya ke decorator `@IsEnum(RoomType)` milik `class-validator`. Saat resolusi modul ESM berjalan, `RoomType` bertindak sebagai *type-only* atau tidak tersedia sebagai plain JavaScript enum object di runtime sehingga validasi enum gagal.
- **Resolusi**: Mengganti `@IsEnum(RoomType)` pada `CreateRoomDto` dengan validasi array string eksplisit `@IsIn(['TRANSACTION', 'PRODUCT_INQUIRY'])` yang deterministik di runtime ESM.

### B. Penegakan Gerbang `501 Not Implemented` untuk `PRODUCT_INQUIRY`

- **Gejala**: Meskipun keputusan arsitektur MVP Fase 1 menetapkan chat hanya untuk transaksi (`TRANSACTION`), kode lama `RoomService.createOrGetRoom` sebelumnya masih memproses `dto.type === 'PRODUCT_INQUIRY'` hingga menciptakan room tanpa `orderId`.
- **Resolusi**: Memasang gerbang eksplisit di `src/modules/chat/service/room.service.ts:35-41` yang langsung melempar `NotImplementedException` (`501`, `code: 'FEATURE_NOT_AVAILABLE'`, `details: { plannedRelease: 'Q1 2027', currentPhase: 1 }`). Keputusan ini kini dikodifikasi secara formal dalam [ADR-0001](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md).

### C. Migrasi Event Listener `order.*` (Kafka) → `suborder.*` (`EventEmitter2`)

- **Gejala**: Setelah `ClientKafka` dihapus, `ChatListener` (`src/modules/chat/service/chat.listener.ts`) masih mendengarkan nama event lama `@OnEvent('order.completed')` dan `@OnEvent('order.cancelled')` serta membaca `payload.orderId || payload.id`. Padahal `OrderModule` di monolith memancarkan **`suborder.completed`**, **`suborder.cancelled`**, dan **`suborder.returned`** dengan properti **`payload.subOrderId`**. Akibatnya seluruh handler menjadi *zombie code*.
- **Resolusi**:
  1. Memperbarui 3 decorator menjadi `@OnEvent('suborder.completed')`, `@OnEvent('suborder.cancelled')`, dan `@OnEvent('suborder.returned')` dengan pembacaan `payload.subOrderId`.
  2. Mengubah `suborder.completed` menjadi **intentional no-op** agar room tetap aktif selama **jendela garansi 7 hari** pasca-selesai, sedangkan `suborder.cancelled` dan `suborder.returned` langsung menutup room + menulis pesan `SYSTEM` + menyiarkan WS `room_closed`.

### D. Divergensi `ChatMediaController` vs `MessageController`

- **Latar Belakang**: Selama migrasi awal, `ChatMediaController` (`POST /api/v1/chats/:chatId/media/attachment`) dibuat terpisah sebagai pengalih dari *FileInterceptor* era Express, sementara fitur unggah media utama dan *chunked video* dikembangkan pada `MessageController` (`POST /api/v1/chat/rooms/:roomId/upload` + 4 rute `/upload/video/*`).
- **Dampak**: Sempat terjadi *mismatch* URL di B2B Remote Vendor (yang akhirnya dipindahkan ke `/api/v1/chat/rooms/:roomId/upload`), namun `ChatMediaController` tidak pernah dihapus dari `ChatModule.controllers` (`chat.module.ts:35`). Audit November 2026 mengklasifikasikannya sebagai kerentanan kritis **P0-2** (*Unrestricted Media Upload IDOR*).

### E. Asal-Usul Kebocoran `OrderPrismaService` ke `RoomService`

- **Latar Belakang**: Setelah *gRPC Order Client* dihapus saat migrasi ke monolith, header chat B2C kehilangan konteks pesanan (`orderInfo`: nomor pesanan, foto item pertama, total nominal, status, dan `updatedAt` untuk jendela 7 hari). Karena `ORDER_CONTRACT` saat itu belum memiliki method pembacaan `SubOrder` dan *batch lookup*, tim sementara mengekspor `OrderPrismaService` dari `OrderModule` dan menginjeksikannya langsung ke `RoomService` (`L50`, `L222`, `L273`).
- **Status Saat Ini**: Tercatat transparan sebagai satu-satunya pelanggaran *Database-per-Module* di seluruh monolith (**P1-9**) dan memiliki rencana keluar lengkap pada [ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) serta [Panduan Refactor OrderPrisma](../50-guides/refactoring-order-prisma-and-scaling-ws.md).

---

## 3. Pelajaran yang Dipetik (*Lessons Learned*)

1. **Jangan Bergantung pada Prisma Enum Runtime di DTO ESM**: Selalu gunakan daftar nilai eksplisit (`@IsIn([...])`) untuk validasi `class-validator` di lingkungan TypeScript ESM + Prisma 7.
2. **Audit Nama Event Lintas Modul Saat Eliminasi Broker**: Mengganti Kafka dengan `EventEmitter2` menghilangkan *schema registry* eksternal — sehingga keselarasan nama event (`suborder.*` vs `order.*`) dan payload (`subOrderId`) wajib diverifikasi bersama dokumentasi modul pengirim.
3. **Bersihkan Controller Warisan Seketika Setelah Klien Bermigrasi**: Membiarkan `ChatMediaController` aktif tanpa pemanggil frontend membuka celah P0 IDOR di produksi.

---

## 4. Referensi Silang

- [ADR-0001: Transaction-Only MVP & Jendela Garansi 7 Hari](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md)
- [ADR-0005: File Gateway Attachments & Chunked Video](../90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md)
- [ADR-0006: OrderPrismaService Direct Injection Tech Debt](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)
- [Peta Migrasi Dokumen Legacy (MIGRATION-MAP)](../MIGRATION-MAP.md)
