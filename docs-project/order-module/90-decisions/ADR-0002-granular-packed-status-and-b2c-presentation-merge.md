---
title: "ADR-0002: Status Granular PACKED di Database & Penggabungan Visual Khusus Presentasi B2C"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/dto/report-query.dto.ts
---

# ADR-0002: Status Granular PACKED di Database & Penggabungan Visual Khusus Presentasi B2C

## Context and Problem Statement

Pada portal penjual B2B (`remote-vendor`), operasional gudang membedakan dua tahapan penting sebelum paket diserahkan ke ekspedisi:

1. `PROCESSING`: Pesanan baru diterima dan sedang disiapkan/diambil dari rak gudang.
2. `PACKED`: Barang sudah dikemas rapat dalam kardus/bubble wrap, label resi tercetak, dan tinggal menunggu pickup kurir.

Pada implementasi sebelumnya, `enum SubOrderStatus` di PostgreSQL tidak memiliki nilai `PACKED`, dan `ParentOrderService.updateSubOrderStatus` memakai *workaround* memetakan `PACKED → PROCESSING` agar tampilan pembeli B2C tetap sederhana. Akibatnya, tombol **"Tandai Telah Dikemas"** di Portal Vendor terlihat seolah-olah rusak (status kembali menjadi `PROCESSING` setelah refetch) dan sistem tidak memiliki batas objektif untuk membedakan fase pembatalan instan vs permintaan pembatalan SLA 24 jam.

---

## Decision Drivers

- **Separation of Concerns (Clean Architecture)**: Lapisan domain & database wajib menyimpan fakta operasional yang akurat (*Source of Truth*), sedangkan penyederhanaan tampilan adalah tanggung jawab lapisan presentasi (*Frontend B2C*).
- **Akurasi SLA Gudang B2B**: Vendor perlu memantau waktu pengepakan dan membedakan paket yang belum dikemas vs siap pickup.
- **Batas Hukum Pembatalan Berbasis Fase**: Pembatalan mandiri instan hanya aman sebelum barang dikemas (`PAID` / `PROCESSING`). Begitu barang sudah dikemas (`PACKED`), pembatalan wajib memerlukan persetujuan penjual (SLA 24 jam) karena paket mungkin sudah diserahkan ke kurir.
- **Pengalaman Pengguna B2C yang Sederhana**: Pembeli akhir tidak perlu dibebani istilah internal gudang antara "sedang diambil di rak" dan "sudah dilakban".

---

## Considered Options

- **Opsi 1**: Tetap meniadakan `PACKED` di database dan menghapus tombol *"Tandai Telah Dikemas"* di Portal Vendor.
- **Opsi 2**: Menambahkan `PACKED` di database dan menampilkan status terpisah *"Sedang Dikemas"* secara eksplisit di semua halaman B2C.
- **Opsi 3**: Menyimpan `PACKED` secara native pada `enum SubOrderStatus` di PostgreSQL dan mengembalikannya apa adanya di REST API, lalu menggabungkan `PROCESSING` dan `PACKED` menjadi satu label visual (**"Sedang Diproses Penjual"**) **hanya di lapisan presentasi Frontend B2C** (termasuk filter tab `PROCESSING` pada query riwayat pembeli).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menjaga kemurnian domain logistik di backend sekaligus menjaga kesederhanaan UX pembeli B2C.

Detail yang ditetapkan:

1. **Database & API**: `enum SubOrderStatus` memuat 13 status lengkap termasuk `PACKED`. `ParentOrderService.updateSubOrderStatus` menerima `['PROCESSING', 'PACKED', 'SHIPPED']` secara langsung tanpa normalisasi paksa.
2. **Batas Pembatalan**: `cancelSubOrder` membatalkan seketika pada `PENDING` / `PAID` / `PROCESSING`, sedangkan pada `PACKED` beralih ke mekanisme permintaan pembatalan (`cancelRequestedAt` + SLA 24 jam).
3. **Presentasi B2C**: Query `GET /api/v1/orders/parent/user/:userId?status=PROCESSING` secara inklusif mencakup sub-order berstatus `PAID`, `PROCESSING`, dan `PACKED`, dan komponen UI B2C merender `PROCESSING` serta `PACKED` pada step indikator **"Sedang Diproses Penjual"**.

### Positive Consequences

- Alur operasional gudang vendor B2B bekerja penuh (`PAID` → `PROCESSING` → `PACKED` → `SHIPPED`) tanpa bug tombol macet.
- Risiko sengketa pembatalan sepihak saat paket sudah dibungkus/diserahkan ke kurir ditekan drastis.
- UX pembeli B2C tetap ringkas dan familier setara Shopee/Tokopedia tanpa perubahan alur belanja.

### Negative Consequences

- Frontend B2C wajib memelihara fungsi pemetaan status (*status mapper*) agar `PACKED` tidak tampil sebagai teks mentah ke konsumen, namun tetap membedakan perilaku modal pembatalan antara `PROCESSING` (batal instan) dan `PACKED` (ajukan pembatalan).
- **Revisit Trigger**: Jika di masa depan Larisin meluncurkan integrasi *pickup booking* kurir otomatis (*AWB Auto-Booking*) yang ingin ditampilkan sebagai tahap *"Menunggu Kurir Menjemput"* ke pembeli B2C, tampilan B2C cukup memisahkan label `PACKED` tanpa mengubah skema database.

---

## Pros and Cons of the Options

### Opsi 1: Menghapus Konsep `PACKED`

- **Good**, karena state machine lebih pendek 1 status.
- **Bad**, karena merusak operasional gudang B2B dan menghilangkan batas keamanan sebelum paket diangkut kurir.

### Opsi 2: Menampilkan `PACKED` Terpisah di B2C

- **Good**, karena tidak perlu pemetaan khusus di UI B2C.
- **Bad**, karena menambah kebisingan visual dan tab berlebihan bagi pembeli reguler.

### Opsi 3: Native `PACKED` di Backend + Visual Merge di B2C (Terpilih)

- **Good**, karena mematuhi *Separation of Concerns* secara murni: backend faktual, B2B granular, B2C sederhana.
- **Bad**, karena membutuhkan dokumentasi eksplisit agar engineer B2C tidak lupa menangani `PACKED` di *status stepper* dan modal batal.
