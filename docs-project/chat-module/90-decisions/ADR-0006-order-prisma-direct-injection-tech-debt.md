---
title: "ADR-0006: Pengecualian Sementara Injeksi Langsung OrderPrismaService di RoomService (Tech Debt)"
module: chat-module
doc_type: adr
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/chat.module.ts
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
---

# ADR-0006: Pengecualian Sementara Injeksi Langsung `OrderPrismaService` di `RoomService` (Tech Debt)

- **Status**: `accepted` *(Tracked Technical Debt — Ditargetkan untuk `superseded` setelah migrasi ke `ORDER_CONTRACT`)*
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat` & `@team-order`
- **Modul Terdampak**: `ChatModule` (`RoomService`), `OrderModule` (`OrderPrismaService`, `ORDER_CONTRACT`)

---

## 1. Context and Problem Statement

Prinsip inti arsitektur **Modular Monolith Larisin** adalah **Database-per-Module Isolation**: setiap modul hanya boleh mengakses database Prisma miliknya sendiri (`larisin_chats` untuk `ChatModule`, `larisin_orders` untuk `OrderModule`), dan seluruh pertukaran data sinkron antar modul wajib melewati *Internal Contract* (`USER_CONTRACT`, `VENDOR_CONTRACT`, `ORDER_CONTRACT`).

Namun, pada saat stabilisasi pasca-migrasi monolith (Oktober 2026), antarmuka B2C Storefront (`ChatRoomHeader`) dan B2B Remote Vendor memerlukan data `orderInfo` (nomor pesanan, status, total harga, item pertama, foto produk, dan `updatedAt` untuk perhitungan jendela garansi 7 hari). Pada waktu tersebut, `ORDER_CONTRACT` belum menyediakan method pembacaan *sub-order* secara spesifik maupun *batch lookup*. Untuk memulihkan fitur chat secara cepat, `OrderPrismaService` diekspor sementara oleh `OrderModule` dan diinjeksikan langsung ke `RoomService` (`src/modules/chat/service/room.service.ts:14,26`).

Hasil audit 9/9 modul monolith membuktikan bahwa ini adalah **satu-satunya pelanggaran aturan Database-per-Module yang masih tersisa di seluruh codebase Larisin Monolith** (temuan **P1-9**).

---

## 2. Decision Drivers

- **Transparansi Arsitektur**: Mendokumentasikan secara jujur pengecualian aktual di kode produksi agar developer baru tidak mengira injeksi `PrismaService` lintas modul adalah pola yang dibolehkan.
- **Perlindungan Stabilitas Pool Database**: `larisin_orders` berjalan dengan pool sangat ketat (`DB_POOL_MAX_ORDER=3`), sehingga pola kueri N+1 dari `RoomService` berisiko memicu *connection pool exhaustion* pada proses checkout/fulfillment `OrderModule`.
- **Jalur Keluar (*Exit Criteria*) yang Jelas**: Menetapkan kontrak pasti pada `ORDER_CONTRACT` agar pelanggaran ini dapat dihapus secara aman tanpa regresi.

---

## 3. Considered Options

- **Opsi 1 (Status Aktual — Accepted as Tracked Tech Debt)**: **Mempertahankan sementara injeksi langsung `OrderPrismaService` di 3 titik `RoomService` dengan catatan ADR eksplisit, larangan mutlak menambah call site baru, dan rencana migrasi terukur ke `ORDER_CONTRACT`**.
- **Opsi 2 (Target Akhir)**: **Menambahkan `getSubOrderChatEligibility` dan `getSubOrdersBatchForChat` ke `ORDER_CONTRACT`, lalu menghapus `OrderPrismaService` dari `RoomService` dan dari `exports` `OrderModule`**.
- **Opsi 3**: Mempertahankan injeksi `OrderPrismaService` secara permanen sebagai pola standar lintas modul.

---

## 4. Decision Outcome

Dipilih **Opsi 1 sebagai keputusan sementara (*Tracked Tech Debt*)** dengan komitmen migrasi penuh ke **Opsi 2** sebelum peluncuran beban tinggi.

### Peta Lengkap 3 Call Site `OrderPrismaService` di `RoomService`

| # | Lokasi (`src/modules/chat/service/room.service.ts`) | Method | Kueri ke `larisin_orders` | Masalah Performa & Coupling |
| --- | --- | --- | --- | --- |
| **1** | `L50-53` | `createOrGetRoom` | `this.orderPrisma.subOrder.findUnique({ where: { id: dto.orderId }, select: { id, userId, status, shopId, updatedAt } })` | Menembus skema tabel internal `OrderModule` langsung. |
| **2** | `L222-225` | `getRoom` | `this.orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: { take: 1 } } })` | Bergantung langsung pada struktur relasi `subOrder.items` milik Prisma Order. |
| **3** | `L273-276` | `findRoomsByUserId` | `this.orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: { take: 1 } } })` di dalam `Promise.all(rooms.map(...))` | **Kueri N+1 Kritis**: 1 request `GET /api/v1/chat/rooms?limit=50` menembakkan **50 kueri paralel** ke `larisin_orders` (`DB_POOL_MAX_ORDER=3`)! |

### Aturan Keras Selama Tech Debt Masih Aktif

1. **Dilarang Menambah Call Site Baru**: Tidak ada service lain di `ChatModule` maupun modul lain yang boleh mengimpor `OrderPrismaService`.
2. **Read-Only Strict**: Tiga titik eksisting hanya boleh melakukan operasi baca (`findUnique`) dan dilarang keras melakukan mutasi (`update`/`create`/`delete`) pada tabel `larisin_orders`.

### Positive Consequences

- Memungkinkan perbaikan cepat UI detail pesanan (`orderInfo`) pada fase stabilisasi pasca-migrasi Oktober 2026 tanpa memblokir peluncuran chat transaksi.
- Seluruh tim kini memiliki visibilitas penuh terhadap lokasi eksak 3 titik kebocoran dan risiko N+1 terhadap pool `larisin_orders`.

### Negative Consequences

- **Pelanggaran Batas Bounded Context**: Perubahan skema kolom/relasi `SubOrder` di `src/prisma/order/schema.prisma` dapat langsung mematahkan kompilasi dan runtime `ChatModule`.
- **Risiko Degradasi Checkout**: Lonjakan trafik pembukaan halaman `/chat` (`GET /api/v1/chat/rooms`) berpotensi menyedot seluruh 3 koneksi pool `larisin_orders` akibat pola N+1 pada `L273`.
- **Menghambat Ekstraksi Masa Depan**: `ChatModule` tidak dapat diekstrak menjadi service mandiri selama masih menginjeksikan `OrderPrismaService`.

### Exit Criteria & Revisit Triggers (Menuju `superseded`)

ADR ini akan ditandai **`superseded`** segera setelah 4 syarat berikut terpenuhi (panduan langkah demi langkah tersedia di [Panduan Refactor OrderPrisma](../50-guides/refactoring-order-prisma-and-scaling-ws.md)):

1. `IOrderContract` (`src/modules/order/contract/order.contract.ts`) menyediakan method `getSubOrderChatEligibility(subOrderId)` dan `getSubOrdersBatchForChat(subOrderIds: string[])` menggunakan satu kueri `WHERE id IN (...)` (menghilangkan N+1).
2. `RoomService` mengganti 3 panggilan `this.orderPrisma.subOrder.findUnique` (`L50`, `L222`, `L273`) dengan `@Inject(ORDER_CONTRACT)`.
3. `OrderPrismaService` dihapus dari konstruktor `RoomService`, `ChatModule`, dan dihapus dari daftar `exports` di `OrderModule`.
4. Uji regresi `POST /chat/rooms`, `GET /chat/rooms`, dan `GET /chat/rooms/:roomId` lulus dengan `<= 1` kueri `sub_orders` per request daftar room.

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: Tracked Tech Debt Sementara (Status Aktual)** | Mempercepat pemulihan UI pasca-migrasi; risiko terdokumentasi eksplisit dan terukur. | Risiko N+1 ke `DB_POOL_MAX_ORDER=3` dan pelanggaran Database-per-Module tetap ada sampai refaktor selesai. |
| **Opsi 2: Migrasi ke `ORDER_CONTRACT` Batch (Target Akhir)** | Menegakkan isolasi Database-per-Module 100% di 9/9 modul; mengeliminasi N+1 (50 query → 1 query `IN`). | Membutuhkan koordinasi perubahan kecil pada `OrderModule` dan `ChatModule` beserta uji regresi. |
| **Opsi 3: Permanenkan Injeksi `PrismaService` Lintas Modul** | Cepat untuk fitur jangka pendek. | Menghancurkan batas arsitektur modular monolith (*big ball of mud*) dan menimbulkan *cascading failure* antar pool DB. |

---

## 6. Referensi Silang

- [Panduan Refactor `OrderPrismaService` & Scaling WebSocket](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
- [Order Module: Referensi Internal Contract & Events](../../order-module/30-api-reference/internal-contract-and-events.md)
- [Alur Bisnis: Kontrol Akses Room & Batas Lintas Modul](../20-business-flows/room-access-control-and-cross-module-boundaries.md)
- [Kontrol Keamanan & Backlog 24 Temuan (P1-9)](../40-security/security-controls.md)
- [Histori Migrasi Monolith & Fix Bug HTTP 400](../99-history/2026-monolith-migration-and-chat-400-fix.md)
