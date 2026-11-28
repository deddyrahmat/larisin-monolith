---
title: "ADR-0001: Transaction-Only Chat MVP (501 Gate) & Jendela Garansi 7 Hari"
module: chat-module
doc_type: adr
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/dto/create-room.dto.ts
  - src/prisma/chat/schema.prisma
---

# ADR-0001: Transaction-Only Chat MVP (501 Gate) & Jendela Garansi 7 Hari

- **Status**: `accepted`
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat`
- **Modul Terdampak**: `ChatModule`, `OrderModule`

---

## 1. Context and Problem Statement

Pada fase awal peluncuran marketplace multi-vendor Larisin, membolehkan seluruh pengguna membuka ruang obrolan bebas ke toko untuk pertanyaan pra-pembelian (*pre-sales product inquiry*) menimbulkan dua risiko besar:

1. **Lonjakan Beban Operasional Penjual & Spam**: Pertanyaan repetitif (*"Apakah stok masih ada?"*, *"Bisa kirim hari ini?"*) mendominasi inbox penjual, mengubur pesan krusial dari pembeli yang sudah membayar pesanan, serta memperbesar volume koneksi WebSocket dan ukuran database `larisin_chats` (`DB_POOL_MAX_CHAT=2`).
2. **Kebutuhan Koordinasi Purnajual & Sengketa 7 Hari**: Di sisi lain, menutup ruang obrolan seketika saat pesanan berstatus `COMPLETED` memutus jalur koordinasi garansi, keluhan barang rusak, atau mediasi retur — padahal *Order Module* menerapkan jendela perlindungan escrow/sengketa selama **7 hari** pasca-penyelesaian pesanan.

Bagaimana desain cakupan ruang obrolan Fase 1 agar melindungi produktivitas penjual sekaligus selaras dengan kebijakan perlindungan konsumen 7 hari?

---

## 2. Decision Drivers

- Fokus pada percakapan bernilai tinggi (*high-intent*) yang langsung terikat pada `subOrderId` aktual.
- Menyelaraskan siklus hidup room chat dengan *7-day dispute/escrow window* pada `OrderModule`.
- Menyediakan kontrak HTTP yang jelas agar frontend dapat membedakan fitur yang memang ditunda (*Phase 2*) dari kesalahan payload klien.
- Mengarahkan pertanyaan umum pra-pembelian ke mekanisme *Two-Tier Help Deflection* (FAQ/deskripsi produk/panduan pengiriman) sebelum membuka fitur tanya produk.

---

## 3. Considered Options

- **Opsi 1 (Dipilih)**: **Transaction-Only Chat MVP + Gerbang `501 Not Implemented` untuk `PRODUCT_INQUIRY` + Jendela Garansi 7 Hari (No-Op `suborder.completed` + Auto-Reopen saat Sengketa)**.
- **Opsi 2**: Membuka `TRANSACTION` dan `PRODUCT_INQUIRY` sekaligus sejak Fase 1 dengan *rate limit* ketat.
- **Opsi 3**: Menutup room `TRANSACTION` seketika saat `suborder.completed` tanpa jendela garansi 7 hari.

---

## 4. Decision Outcome

Dipilih **Opsi 1**:

1. **Gerbang `501 Not Implemented` untuk `PRODUCT_INQUIRY`**:
   - Skema Prisma (`RoomType.TRANSACTION` & `RoomType.PRODUCT_INQUIRY`) dan `CreateRoomDto` (`@IsIn(['TRANSACTION', 'PRODUCT_INQUIRY'])`) tetap mempertahankan nilai enum agar migrasi ke Fase 2 bersifat *non-breaking*.
   - Di `RoomService.createOrGetRoom` (`src/modules/chat/service/room.service.ts:35-41`), setiap permintaan `dto.type === 'PRODUCT_INQUIRY'` ditolak dengan `501 Not Implemented` (`code: 'FEATURE_NOT_AVAILABLE'`, `details: { plannedRelease: 'Q1 2027', currentPhase: 1 }`). Pertanyaan non-transaksi dialihkan melalui pola *Two-Tier Help Deflection* di UI.
2. **Siklus Hidup Berbasis Status `SubOrder` & Jendela 7 Hari**:
   - **Status In-Flight** (`PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`) dan **Status Sengketa/Retur** (`RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`) selalu *eligible* untuk membuka atau membuka kembali (*auto-reopen*) room (`room.service.ts:68-78,97-100`).
   - **`suborder.completed` = Intentional No-Op**: `ChatListener.handleOrderCompleted` (`src/modules/chat/service/chat.listener.ts:12-20`) sengaja **tidak menutup room** agar room tetap `ACTIVE` selama `GUARANTEE_WINDOW_MS` (`7 * 24 * 60 * 60 * 1000` ms) dihitung dari `order.updatedAt`.
   - **`suborder.cancelled` & `suborder.returned` = Penutupan Permanen Seketika**: `ChatListener` menutup room (`RoomStatus.CLOSED`), menyimpan pesan `SYSTEM`, dan menyiarkan event WebSocket `room_closed` (`chat.listener.ts:22-43`).
   - **Evaluasi Lazy `GUARANTEE_EXPIRED`**: Jika pengguna mencoba membuat/membuka kembali room setelah > 7 hari sejak `COMPLETED`, `RoomService.createOrGetRoom` menolak dengan `422 Unprocessable Entity` (`GUARANTEE_EXPIRED`).

### Positive Consequences

- Inbox penjual tetap bersih dari spam pra-pembelian; setiap room memiliki konteks `orderInfo` yang jelas.
- Pembeli dan penjual tetap dapat menyelesaikan kendala purnajual selama 7 hari tanpa harus langsung eskalasi ke admin.
- *Auto-reopen* memastikan ruang komunikasi kembali aktif otomatis jika klaim retur/mediasi dibuka sebelum batas waktu.
- Skema database `larisin_chats` siap untuk aktivasi Fase 2 (`PRODUCT_INQUIRY`) tanpa *breaking migration*.

### Negative Consequences

- Pembeli belum dapat menanyakan detail produk khusus (mis. kecocokan ukuran atau kustomisasi) sebelum *checkout*.
- Evaluasi kedaluwarsa 7 hari yang bersifat *lazy* tanpa scheduler mengakibatkan room lama yang sudah pernah dibuka tetap berstatus `ACTIVE` di database.

> [!WARNING] Implementation Note: Celah Penutupan Otomatis Pasca 7 Hari (Temuan P2-7)
> Hingga tinjauan 2026-11-27, **belum ada `@Cron` scheduler** untuk menutup room `ACTIVE` yang melewati 7 hari pasca-`COMPLETED`, dan `ChatMessagingService.sendMessage` **belum mengecek ulang** apakah `GUARANTEE_WINDOW_MS` telah habis. Akibatnya, peserta yang sudah memegang `roomId` lama tetap dapat mengirim pesan WebSocket melewati hari ke-7 sampai cron harian atau *lazy guard* pada `sendMessage` ditambahkan. Selain itu, `ChatGateway.broadcastRoomClosed` (`src/modules/chat/gateway/chat.gateway.ts:269-276`) belum memiliki key pesan khusus untuk `ORDER_RETURNED` (**P2-9**).

### Revisit Triggers

- Saat bisnis menyetujui peluncuran Fase 2 (*Product Inquiry Chat*, target awal `Q1 2027`) dengan dukungan anti-spam, *auto-reply template*, dan *rate limiting* WebSocket (**P1-6**).
- Saat cron harian penutupan `GUARANTEE_EXPIRED` ditambahkan untuk menutup celah **P2-7**.

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: Transaction-Only + 7-Day Window (Dipilih)** | Mengurangi noise inbox penjual; selaras 100% dengan escrow 7 hari; hemat koneksi DB/WS. | Tidak mendukung tanya produk pra-pembelian; butuh cron tambahan untuk penutupan penuh hari ke-7. |
| **Opsi 2: Buka Semua Tipe Chat Sejak Hari 1** | UX eksplorasi produk terasa akrab bagi pembeli. | Membutuhkan anti-spam, bot/template balasan, moderasi, dan kapasitas infrastruktur WS/DB jauh lebih besar sejak MVP. |
| **Opsi 3: Tutup Room Seketika saat `COMPLETED`** | Implementasi sangat sederhana (1 event tutup). | Merusak pengalaman purnajual dan memaksa pembeli langsung membuka tiket sengketa untuk masalah sepele. |

---

## 6. Referensi Silang

- [Alur Bisnis: Siklus Hidup Room & Jendela Garansi 7 Hari](../20-business-flows/room-lifecycle-and-guarantee-window.md)
- [Order Module ADR-0006: Pembatalan Berbasis Fase & Proteksi Sengketa Escrow 7 Hari](../../order-module/90-decisions/ADR-0006-phase-based-cancellation-and-7day-dispute-escrow.md)
- [Kontrol Keamanan & Backlog 24 Temuan (P2-7 & P2-9)](../40-security/security-controls.md)
- [Histori Migrasi Monolith & Fix Bug HTTP 400](../99-history/2026-monolith-migration-and-chat-400-fix.md)
