---
title: "Record Histori: Perbaikan Flow Proses Order & Status Granular PACKED (Vendor B2B)"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-09-18
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/vendor.order.controller.ts
supersedes:
  - docs/order-module/fix-flow-proses-order.md
---

# Record Histori: Perbaikan Flow Proses Order & Status Granular `PACKED` (Vendor B2B)

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Audit**: September 2026
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Di Portal Vendor B2B (`remote-vendor`), penjual melaporkan bahwa tombol **"Tandai Telah Dikemas"** seakan tidak berfungsi (halaman sukses merespons 200 OK, namun setelah data dimuat ulang status pesanan tetap tertahan di *"Diproses"* dan tombol *"Tandai Telah Dikemas"* terus muncul kembali). Sementara itu, tombol **"Input Resi & Kirim"** (`SHIPPED`) berfungsi normal.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Investigasi pada lapisan database Prisma dan `ParentOrderService` mengungkap 3 akar masalah berantai:

1. **Nilai `PACKED` Tidak Ada di `enum SubOrderStatus`**: Di file `src/prisma/order/schema.prisma`, enum `SubOrderStatus` sebelumnya langsung melompat dari `PROCESSING` ke `SHIPPED`.
2. **Workaround Normalisasi Paksa di Backend**: Untuk mencegah Prisma error sekaligus menjaga tampilan B2C tetap sederhana, kode lama di `ParentOrderService.updateSubOrderStatus` memetakan `PACKED` kembali menjadi `PROCESSING`. Ketika Portal Vendor mengirim `PUT /api/v1/orders/suborder/:id/status` dengan `{ "status": "PACKED" }`, backend diam-diam menimpanya kembali menjadi `PROCESSING`, menyimpannya ke database, lalu mengembalikan respons sukses.
3. **Pelanggaran Separation of Concerns**: Penyederhanaan tampilan B2C (menggabungkan *Diproses* dan *Dikemas*) seharusnya dilakukan di lapisan presentasi Frontend B2C, bukan dengan menghapus fakta status operasional di database dan domain service.

Potongan *workaround* lama yang menyebabkan insiden:

```ts
// KODE LAMA (SUDAH DIHAPUS)
const normalizedStatus = status === 'PACKED' ? 'PROCESSING' : status;
```

---

## 3. Solusi yang Diterapkan

1. **Penambahan `PACKED` pada `enum SubOrderStatus`**: Memperbarui `src/prisma/order/schema.prisma` dan menjalankan migrasi Prisma sehingga `SubOrderStatus` menyimpan `PACKED` secara native.
2. **Penghapusan Hack Normalisasi di `ParentOrderService.updateSubOrderStatus`**:
   - Menerima `['PROCESSING', 'PACKED', 'SHIPPED']` apa adanya tanpa pemetaan paksa.
   - Menolak eksplisit `DELIVERED` dan `COMPLETED` dari sisi vendor (`400 Bad Request`).
   - Mempertahankan pengecekan permission granular (`order:process` untuk `PROCESSING`/`PACKED`, `order:ship` untuk `SHIPPED`).
3. **Penggabungan Visual Khusus B2C**:
   - Storefront B2C memetakan `PROCESSING` dan `PACKED` ke step visual **"Sedang Diproses Penjual"**, serta filter `GET /api/v1/orders/parent/user/:userId?status=PROCESSING` mencakup `PAID`, `PROCESSING`, dan `PACKED`.
   - Status `PACKED` sekaligus dijadikan batas objektif pembatalan non-instan (mengisi `cancelRequestedAt` dengan SLA 24 jam).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Alur Status Pesanan: [20-business-flows/order-state-machine-and-fulfillment.md](../20-business-flows/order-state-machine-and-fulfillment.md)
- Integrasi B2B Fulfillment: [60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md](../60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md)
- Keputusan Arsitektur: [ADR-0002: Granular PACKED Status & B2C Presentation Merge](../90-decisions/ADR-0002-granular-packed-status-and-b2c-presentation-merge.md)
