---
title: Sengketa, Retur Barang & Bukti Media (Disputes, Returns & Evidence Media)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/dto/dispute.dto.ts
  - src/prisma/order/schema.prisma
---

# Sengketa, Retur Barang & Bukti Media (Disputes, Returns & Evidence Media)

Dokumen ini menjelaskan alur lengkap komplain dan retur pesanan di `OrderModule`: jendela perlindungan pembeli **7 hari kalender** pasca-`COMPLETED` (`isDisputable`), pilihan solusi `REFUND_ONLY` vs `RETURN_AND_REFUND`, 6 kode alasan komplain, pembekuan status escrow (`RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`), seluruh **9 nilai `DisputeStatus`**, evaluasi SLA 3x24 jam secara *lazy* (`evaluateExpiredDisputes()`), serta arsitektur unggah bukti foto (WebP maks 10 MB) dan video *unboxing* *3-phase chunked multipart* (maks 50 MB) melalui `DisputeMediaController` (`ORDER_FILE_GATEWAY_TOKEN`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan mekanisme penyelesaian sengketa yang adil, transparan, dan terukur (*Shopee & Tokopedia 2026 Parity*) apabila pembeli menerima barang rusak, salah kirim, kurang lengkap, atau tidak sesuai deskripsi, lengkap dengan bukti foto/video unboxing dan eskalasi arbitrase ke Platform Admin.
- **Aktor Terlibat**:
  - **Customer (Pembeli)**: Mengunggah bukti foto/video, mengajukan komplain (`POST /api/v1/orders/suborder/:subOrderId/dispute` atau alias `/return`), memantau detail komplain (`GET .../dispute`), dan menginput resi kirim balik (`POST .../dispute/ship-return`).
  - **Vendor Owner / Staff (`order:process`)**: Merespons komplain (`POST /api/v1/orders/suborder/:id/dispute/respond`), mengunggah foto bukti sanggahan/packing, dan mengonfirmasi barang retur diterima (`POST .../dispute/confirm-receipt`).
  - **Platform Admin (`order:manage_all`)**: Memutuskan sengketa pada tahap mediasi (`POST /api/v1/admin/orders/suborder/:id/dispute/mediate`) dengan memilih pemenang `BUYER` atau `SELLER`.
  - **File Gateway (`ORDER_FILE_GATEWAY_TOKEN`)**: Layanan penyimpanan objek stateless (MinIO) untuk menyimpan bukti gambar dan video secara terpisah (*decoupled URLs*).
- **Prakondisi**:
  - `SubOrder.status` wajib `DELIVERED` atau `COMPLETED` (dengan syarat `Date.now() - updatedAt <= 7 hari kalender`).
  - Belum terdapat `SubOrderDispute` aktif (hanya diizinkan mengajukan ulang via `upsert` jika sengketa sebelumnya berstatus `CANCELLED_BY_BUYER` atau `RESOLVED_REJECTED`).

---

## 2. Diagram Alur (State Diagram & Sequence Diagram)

### 2.1 Siklus Hidup 9 Status `DisputeStatus`

```mermaid
stateDiagram-v2
    [*] --> PENDING_SELLER_REVIEW: Pembeli ajukan komplain (SLA 3x24 jam)

    PENDING_SELLER_REVIEW --> RESOLVED_REFUNDED: Seller ACCEPT / ACCEPT_REFUND atau SLA 3x24h habis (REFUND_ONLY)
    PENDING_SELLER_REVIEW --> SELLER_APPROVED: Seller ACCEPT_RETURN_GOODS atau SLA 3x24h habis (RETURN_AND_REFUND)
    PENDING_SELLER_REVIEW --> ADMIN_MEDIATION: Seller REJECT (langsung eskalasi)

    SELLER_APPROVED --> BUYER_SHIPPED_BACK: Pembeli input resi retur (ship-return)
    BUYER_SHIPPED_BACK --> RESOLVED_REFUNDED: Seller confirm-receipt (SubOrder -> RETURNED)

    ADMIN_MEDIATION --> RESOLVED_REFUNDED: Admin pilih winner = BUYER
    ADMIN_MEDIATION --> RESOLVED_REJECTED: Admin pilih winner = SELLER (SubOrder -> COMPLETED)

    note right of PENDING_SELLER_REVIEW
        Nilai enum tambahan di schema:
        SELLER_RECEIVED, REJECTED_BY_SELLER,
        CANCELLED_BY_BUYER (belum dipicu endpoint)
    end note

    RESOLVED_REFUNDED --> [*]
    RESOLVED_REJECTED --> [*]
```

### 2.2 Sequence Diagram: Unggah Media Bukti hingga Penyelesaian Sengketa

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer
    participant Media as DisputeMediaController (FileGateway)
    participant Svc as ParentOrderService
    participant DB as OrderPrismaService (PostgreSQL)
    actor Vendor as Vendor (order:process)
    actor Admin as Admin (order:manage_all)
    participant Evt as EventEmitter2

    Note over Buyer,Media: Fase 1 — Unggah Bukti (Decoupled URLs)
    Buyer->>Media: POST /orders/suborder/:id/dispute/media/photo (WebP max 10MB)
    Media-->>Buyer: { url: "https://.../photo.webp" }
    opt Video Unboxing (3-Phase Chunked Multipart, max 50MB)
        Buyer->>Media: POST .../media/video/initiate -> { uploadId, filePath, parts }
        loop Untuk setiap chunk 5MB
            Buyer->>Media: POST .../media/video/part (multipart form) -> { etag }
        end
        Buyer->>Media: POST .../media/video/complete -> { url: "https://.../video.mp4" }
    end

    Note over Buyer,DB: Fase 2 — Pengajuan Komplain & Pembekuan Escrow
    Buyer->>Svc: POST /api/v1/orders/suborder/:id/dispute (CreateSubOrderDisputeDto)
    Svc->>Svc: Cek status DELIVERED/COMPLETED (<= 7 hari) & hitung maxRefund (buyerPaidAmount)
    Svc->>DB: $transaction: upsert SubOrderDispute (PENDING_SELLER_REVIEW, SLA +72h) + SubOrder -> RETURN_REQUESTED
    Svc->>Evt: emit("suborder.dispute_created") [Orphan — Belum Ada Listener]

    Note over Vendor,Evt: Fase 3 — Respons Penjual atau Arbitrase Admin
    alt Seller Setuju Refund Langsung (ACCEPT / ACCEPT_REFUND)
        Vendor->>Svc: POST .../dispute/respond { action: "ACCEPT_REFUND" }
        Svc->>DB: $transaction: Dispute -> RESOLVED_REFUNDED, SubOrder -> RETURNED + REFUNDED
        Svc->>Evt: emit("suborder.cancelled_refund_required") & emit("suborder.returned")
    else Seller Minta Barang Dikembalikan (ACCEPT_RETURN_GOODS)
        Vendor->>Svc: POST .../dispute/respond { action: "ACCEPT_RETURN_GOODS" }
        Svc->>DB: Dispute -> SELLER_APPROVED, SubOrder -> RETURN_APPROVED
        Buyer->>Svc: POST .../dispute/ship-return { courierName, trackingNumber }
        Svc->>DB: Dispute -> BUYER_SHIPPED_BACK, SubOrder -> RETURN_SHIPPED
        Vendor->>Svc: POST .../dispute/confirm-receipt
        Svc->>DB: Dispute -> RESOLVED_REFUNDED, SubOrder -> RETURNED + REFUNDED
        Svc->>Evt: emit("suborder.cancelled_refund_required") & emit("suborder.returned")
    else Seller Menolak (REJECT) -> Mediasi Admin
        Vendor->>Svc: POST .../dispute/respond { action: "REJECT", rejectReason, counterProofUrls }
        Svc->>DB: Dispute -> ADMIN_MEDIATION, SubOrder -> DISPUTE_IN_MEDIATION
        Admin->>Svc: POST /admin/orders/suborder/:id/dispute/mediate { winner: "BUYER" | "SELLER", notes }
        alt winner === "BUYER"
            Svc->>DB: Dispute -> RESOLVED_REFUNDED, SubOrder -> RETURNED + REFUNDED
            Svc->>Evt: emit("suborder.cancelled_refund_required") & emit("suborder.returned")
        else winner === "SELLER"
            Svc->>DB: Dispute -> RESOLVED_REJECTED
            Svc->>Svc: markSubOrderAsCompleted() -> SubOrder -> COMPLETED + emit("suborder.completed")
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Jendela Perlindungan 7 Hari (`isDisputable`), Tipe Solusi & 6 Kode Alasan

1. **Kelayakan Pengajuan (`isDisputable`)**:
   - Pada `formatSubOrderResponse()`, properti `isDisputable` bernilai `true` apabila:
     - `status === 'DELIVERED'`, **atau** `status === 'COMPLETED'` dengan `(Date.now() - updatedAt) <= 7 × 24 × 60 × 60 × 1000` (7 hari kalender); **dan**
     - Status `SubOrder` tidak sedang `CANCELLED`, `RETURNED`, atau dalam status sengketa aktif.
2. **Dua Tipe Solusi (`DisputeSolutionType`)**:
   - `REFUND_ONLY` (default): Pengembalian dana tanpa kirim balik barang (mis. barang kurang/pecah total).
   - `RETURN_AND_REFUND`: Pembeli wajib mengirim kembali barang fisik dengan nomor resi sebelum dana direfund.
3. **6 Kode Alasan Standar (`reasonCode`)**:
   - `DAMAGED` (Barang rusak), `WRONG_ITEM` (Barang salah kirim), `INCOMPLETE` (Jumlah/kelengkapan kurang), `NOT_AS_DESCRIBED` (Tidak sesuai deskripsi), `DEFECTIVE` (Cacat fungsi), `OTHER` (Lainnya, default fallback).
4. **Batas Atas Refund (`maxRefund`)**:
   - Dihitung identik dengan `effectiveBuyerPaidAmount` (`subtotal + shippingCost - allocatedDiscount`). Jika pembeli meminta `requestedRefundAmount` lebih besar dari `maxRefund`, sistem memotongnya menjadi `Math.min(rawRequested, maxRefund)`.

### 3.2 Pembekuan Status Escrow & Transisi 9 `DisputeStatus`

Saat komplain diajukan, `SubOrder.status` segera dipindahkan ke status sengketa (`RETURN_REQUESTED` → `RETURN_APPROVED` → `RETURN_SHIPPED` → `DISPUTE_IN_MEDIATION`) sehingga terhitung dalam kelompok sengketa/escrow dan tidak dianggap selesai normal hingga ada resolusi akhir (`RETURNED` atau `COMPLETED`).

Status `DisputeStatus` di Prisma Schema memiliki **9 nilai**:

| `DisputeStatus` | Status `SubOrder` Pasangan | Keterangan Aktual di Kode |
|---|---|---|
| `PENDING_SELLER_REVIEW` | `RETURN_REQUESTED` | Status awal; `sellerResponseDeadline` diset `+72 jam` (3x24 jam). |
| `SELLER_APPROVED` | `RETURN_APPROVED` | Penjual memilih `ACCEPT_RETURN_GOODS` (atau auto-approve SLA untuk `RETURN_AND_REFUND`). |
| `BUYER_SHIPPED_BACK` | `RETURN_SHIPPED` | Pembeli telah mengisi `returnCourierName`, `returnTrackingNumber`, `returnShippedAt`. |
| `ADMIN_MEDIATION` | `DISPUTE_IN_MEDIATION` | Penjual memilih `REJECT` (langsung lompat ke mediasi admin beserta `sellerRejectReason` & `sellerCounterProofUrls`). |
| `RESOLVED_REFUNDED` | `RETURNED` (`REFUNDED`) | Resolusi akhir memenangkan pembeli (via seller accept, confirm-receipt, auto-SLA, atau arbitrase admin). |
| `RESOLVED_REJECTED` | `COMPLETED` | Resolusi akhir arbitrase admin memenangkan penjual; memanggil `markSubOrderAsCompleted()`. |
| `SELLER_RECEIVED` | — | Tersedia di enum DB; saat `confirmSubOrderReturnReceived()`, kode langsung melompat dari `BUYER_SHIPPED_BACK` ke `RESOLVED_REFUNDED`. |
| `REJECTED_BY_SELLER` | — | Tersedia di enum DB; saat `action === 'REJECT'`, kode langsung mengatur `ADMIN_MEDIATION`. |
| `CANCELLED_BY_BUYER` | — | Tersedia di enum DB (diperiksa agar pembeli bisa buka komplain baru), namun belum ada endpoint penarikan komplain oleh pembeli. |

### 3.3 Evaluasi SLA 3x24 Jam Secara Lazy (`evaluateExpiredDisputes`)

`ParentOrderService.evaluateExpiredDisputes()` mencari semua `SubOrderDispute` dengan `status: 'PENDING_SELLER_REVIEW'` dan `sellerResponseDeadline <= new Date()`, lalu secara otomatis memanggil `respondSubOrderDispute()` dengan aktor admin sintetis:

- Jika `solutionType === 'RETURN_AND_REFUND'` → eksekusi aksi `ACCEPT_RETURN_GOODS` (`SELLER_APPROVED`).
- Jika `solutionType === 'REFUND_ONLY'` → eksekusi aksi `ACCEPT_REFUND` (`RESOLVED_REFUNDED` + Closed-Loop Refund).

Metode ini **tidak** dijalankan oleh `@Cron`, melainkan dipicu secara *lazy heartbeat* (*fire-and-forget*: `this.evaluateExpiredDisputes().catch(() => {})`) setiap kali endpoint daftar pesanan toko `getShopOrders()` (`GET /api/v1/shops/:shopId/orders`) dipanggil.

### 3.4 Unggah Bukti Foto & Video 3-Fase (`DisputeMediaController`)

Semua rute berada di bawah prefix `/api/v1/orders/suborder/:subOrderId/dispute/media` (`JwtAuthGuard`, dengan `validateAccess()`):

| Endpoint | Fungsi & Kebijakan | Folder Target di MinIO |
|---|---|---|
| `POST .../media/photo` | Unggah foto bukti (auto-compress WebP kualitas 80, maks **10 MB**) via `uploadImageFromRequest()`. | `orders/disputes/{subOrderId}/photos` |
| `POST .../media/upload` | Unggah serbaguna foto/video (`image/jpeg`, `image/png`, `image/webp`, `video/mp4`, `video/webm`, `video/quicktime`). | `orders/disputes/{subOrderId}/media` |
| `POST .../media/video/initiate` | **Fase 1 Video**: Validasi `fileSize <= 50 MB`, hitung `totalParts = Math.ceil(fileSize / 5MB)`, kembalikan `{ uploadId, filePath, parts, totalParts }`. | `orders/disputes/{subOrderId}/videos` |
| `POST .../media/video/part` | **Fase 2 Video**: Terima `multipart/form-data` berisi `uploadId`, `filePath`, `partNumber`, dan chunk file (5 MB), stream ke `ORDER_FILE_GATEWAY_TOKEN`. | `orders/disputes/{subOrderId}/videos` |
| `POST .../media/video/complete` | **Fase 3 Video**: Gabungkan seluruh `{ part_number, etag }` di MinIO dan kembalikan `{ fileId, url, type: 'VIDEO', size }`. | `orders/disputes/{subOrderId}/videos` |
| `POST .../media/video/abort` | Batalkan sesi multipart yang gagal/dibatalkan pengguna agar tidak meninggalkan *orphan parts* di MinIO. | `orders/disputes/{subOrderId}/videos` |

> [!WARNING] Implementation Note
> Beberapa keterbatasan teknis pada implementasi sengketa & media saat ini:
> 1. **Orphan Event `suborder.dispute_created`**: `requestSubOrderDispute()` memancarkan `suborder.dispute_created`, tetapi **belum ada satu pun listener (`@OnEvent('suborder.dispute_created')`)** di `NotificationModule`, `ChatModule`, maupun modul lain dalam monolith saat ini.
> 2. **Lazy SLA Tanpa `@Cron` dan Tanpa Distributed Lock**: Karena `evaluateExpiredDisputes()` hanya berjalan saat `getShopOrders()` dipanggil (dan bersifat global tanpa filter `shopId`), jika tidak ada vendor yang membuka halaman daftar pesanan, komplain kedaluwarsa tidak akan pernah di-auto-approve. Sebaliknya, jika beberapa vendor membuka `getShopOrders()` bersamaan, beberapa eksekusi paralel dapat memproses sengketa kedaluwarsa yang sama sekaligus.
> 3. **Inkonsistensi Pengecekan Kepemilikan `user?.shopId` pada Penjual/Staf**: `getSubOrderDispute()`, `respondSubOrderDispute()`, `confirmSubOrderReturnReceived()`, dan `DisputeMediaController.validateAccess()` mengecek `const isSeller = subOrder.shopId === user?.shopId;` — berbeda dengan `updateSubOrderStatus()` yang memeriksa `user.tenant_permissions?.[subOrder.shopId]` dengan fallback `USER_CONTRACT.validateUserPermissions()`. Jika payload JWT pemilik toko atau staf toko tidak membawa properti datar `user.shopId`, penjual akan terkena **`403 Forbidden`** secara tidak terduga saat merespons komplain atau mengunggah foto sanggahan!
> 4. **Tidak Ada DTO Validation pada Endpoint Video Upload**: `initiateVideoUpload()`, `completeVideoUpload()`, dan `abortVideoUpload()` menerima tipe inline `@Body() body: { ... }` (bukan class DTO `class-validator`), sehingga hanya mengandalkan pengecekan manual `if (!body.uploadId ...)` dan belum memvalidasi whitelist `mimeType` di `initiateVideoUpload()`.
> 5. **Komplain Pasca-`COMPLETED` Tidak Memotong `SellerWallet` Otomatis**: Jika pembeli mengajukan komplain pada masa garansi 7 hari *setelah* `SubOrder` berstatus `COMPLETED` (di mana `SellerWallet` sudah terlanjur dikredit via `suborder.completed`), resolusi `RETURNED` memicu `suborder.cancelled_refund_required` ke `PaymentModule`, tetapi belum ada event debit balik otomatis ke `SellerWallet` di `VendorModule` (memerlukan rekonsiliasi saldo buffer Rp 600.000).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Pembeli mengajukan komplain saat status masih `SHIPPED` atau sudah > 7 hari sejak `COMPLETED` | Ditolak dengan `BadRequestException` | `400 BAD_REQUEST` | Tidak ada `SubOrderDispute` tercipta |
| Pembeli mengajukan komplain kedua saat komplain pertama masih `PENDING_SELLER_REVIEW` / `ADMIN_MEDIATION` | Ditolak dengan pesan status dispute aktif | `400 BAD_REQUEST` | Tidak menimpa sengketa berjalan |
| Pembeli meminta `requestedRefundAmount` melebihi `maxRefund` | Nominal otomatis dibatasi (*clamped*) ke `maxRefund` (`buyerPaidAmount`) | `201 Created` | Mencegah klaim refund melebihi pembayaran riil |
| Ukuran video > 50 MB di `POST .../video/initiate` | Ditolak sebelum menghubungi File Gateway | `400 BAD_REQUEST` | Tidak ada sesi multipart dibuat di MinIO |
| Staf/Vendor yang JWT-nya tidak memiliki `user.shopId` mengakses dispute/media | Gagal cek `subOrder.shopId === user?.shopId` | `403 FORBIDDEN` | Lihat *Implementation Note* #3 untuk perbaikan berbasis `tenant_permissions` |
| Klien gagal di tengah upload part 3 dari 5 | Klien wajib memanggil `POST .../media/video/abort` dengan `{ uploadId, filePath }` | `200 OK` / `201 Created` | Sisa part dibersihkan dari MinIO |

---

## 5. Concurrency & Race Conditions

1. **Lazy SLA `evaluateExpiredDisputes()` Konkuren**:
   - Karena `getShopOrders()` memicu `evaluateExpiredDisputes()` secara asinkron tanpa Redis lock maupun filter `where: { status: 'PENDING_SELLER_REVIEW' }` saat `tx.subOrderDispute.update()`, dua request paralel dapat sama-sama menemukan sengketa kedaluwarsa yang sama dan memanggil `respondSubOrderDispute()` bersamaan.
   - `respondSubOrderDispute()` mengecek `if (subOrder.dispute.status !== 'PENDING_SELLER_REVIEW')` sebelum transaksi, sehingga masih ada jendela *race condition* sempit yang dapat memancarkan `suborder.cancelled_refund_required` dua kali.
2. **Penjual Merespons Bersamaan dengan Auto-Approve SLA**:
   - Apabila penjual menekan `REJECT` tepat pada detik ke-72 jam saat `evaluateExpiredDisputes()` berjalan, status akhir bergantung pada transaksi yang commit terakhir (*last-write-wins*). Solusi yang disarankan: gunakan conditional update `updateMany({ where: { subOrderId, status: 'PENDING_SELLER_REVIEW' } })`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Seluruh jejak bukti (`evidenceImageUrls`, `evidenceVideoUrl`, `sellerCounterProofUrls`), alasan penolakan (`sellerRejectReason`), resi retur (`returnCourierName`, `returnTrackingNumber`, `returnShippedAt`, `returnReceivedAt`), dan putusan arbitrase (`adminNotes`, `arbitratedBy`, `arbitratedAt`) tersimpan permanen di tabel `sub_order_disputes`.
- **Domain Events (`EventEmitter2`)**:
  - `suborder.dispute_created`: Dipancarkan saat pembeli mengajukan komplain (**orphan event**, belum memiliki listener).
  - `suborder.cancelled_refund_required`: Dipancarkan saat sengketa selesai dengan hasil refund (`RETURNED`) → didengar oleh `PaymentService` untuk Closed-Loop Refund.
  - `suborder.returned`: Dipancarkan saat `SubOrder` menjadi `RETURNED` → didengar oleh `ChatListener` (`src/modules/chat/service/chat.listener.ts:27`).
  - `suborder.completed`: Dipancarkan jika arbitrase admin memenangkan `SELLER` (melalui `markSubOrderAsCompleted()`).
- **Sinyal Monitoring**:
  - Pantau log `[AutoApproveDispute] Auto approving dispute` dan `[AutoApproveDispute] Failed to auto-approve dispute` untuk memastikan SLA 3x24 jam berjalan tanpa kegagalan berulang.
  - Pantau jumlah dispute berstatus `ADMIN_MEDIATION` yang belum diputuskan agar SLA arbitrase tetap terkendali.

---

## 7. Referensi Silang

- Pembatalan sebelum barang dikirim: [Cancellation & Closed-Loop Refund](./cancellation-and-closed-loop-refund.md)
- State machine 13 status `SubOrder`: [Order State Machine & Fulfillment](./order-state-machine-and-fulfillment.md)
- Saldo buffer pengaman sengketa Rp 600.000 di VendorModule: [Wallet Ledger & Escrow Settlement](../../vendor-module/20-business-flows/wallet-ledger-and-escrow-settlement.md)
- Skema tabel `SubOrderDispute`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrak internal & daftar event: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
