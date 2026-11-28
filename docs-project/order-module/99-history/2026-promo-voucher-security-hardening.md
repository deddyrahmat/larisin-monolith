---
title: "Record Histori: Penguatan Keamanan Promo, Validasi Kategori & Anti-Zombie Voucher"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-10-20
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/voucher.dto.ts
  - src/prisma/order/schema.prisma
supersedes:
  - docs/order-module/PROMO_AND_VOUCHER_SECURITY_ARCHITECTURE_2026.md
---

# Record Histori: Penguatan Keamanan Promo, Validasi Kategori & Anti-Zombie Voucher

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Audit**: Oktober 2026
- **Status**: Selesai (*Partially Resolved* — inti anti-double-spending, validasi kategori, dan anti-zombie aktif; 2 item hardening tercatat di backlog)
- **Ringkasan**: Audit keamanan finansial pada fitur promo dan voucher menambal beberapa celah kritis: risiko *double-spending* 1 voucher di 2 tab checkout simultan, penggunaan voucher kategori Gadget untuk produk non-elektronik, harga payload client yang bisa dimanipulasi, serta insiden *Zombie Voucher* di mana kupon yang sudah terpakai muncul kembali dari `localStorage` dan memicu `400 Bad Request` saat checkout berikutnya.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

1. **Checkout Double-Spending**: Tanpa penguncian kondisional pada baris `user_vouchers`, dua permintaan checkout paralel untuk voucher yang sama berpotensi sama-sama lolos membaca `isUsed === false`.
2. **Celah Kelayakan Kategori & Harga Client**:
   - Skema tabel `vouchers` hanya memiliki kolom nominal (`minPurchase`, `discountAmount`), belum memiliki relasi `categoryId` eksplisit, sehingga voucher bertema *"Khusus Gadget & Elektronik"* sempat dapat dipakai pada produk Fashion/Kuliner.
   - Harga item yang dikirim di body `POST /api/v1/orders/parent` berisiko dimodifikasi oleh client (*price tampering*) jika tidak dicocokkan ulang dengan katalog server.
3. **Insiden Zombie Voucher di Client**:
   - `orderService.getMyVouchers()` sebelumnya menggabungkan (*unconditional merge*) ID voucher dari `localStorage['larisin_claimed_vouchers']` ke respons server dan menelan error `400 Bad Request` saat klaim ulang, sehingga kupon yang sudah dipakai (`isUsed: true`) bangkit kembali di modal checkout.

---

## 3. Solusi yang Diterapkan

1. **Penebusan Atomik Anti-Double-Spending**:
   - Di dalam blok `this.prisma.$transaction(...)` pada `ParentOrderService.createParentOrder`, penandaan voucher terpakai menggunakan pembaruan bersyarat `tx.userVoucher.updateMany({ where: { id: userVoucherToMark, isUsed: false }, data: { isUsed: true } })`. Jika `updatedVoucher.count === 0`, seluruh transaksi `ParentOrder` + `SubOrder` otomatis di-*rollback* (`400 Bad Request`).
2. **Server-Side Price Snapshot & Hierarchical Category Eligibility Engine**:
   - `createParentOrder` memanggil `PRODUCT_CONTRACT.getProductsBatch(productIds)` untuk menimpa harga item yang berbeda `> Rp 1` dari harga katalog resmi (termasuk `discountPercent` toko).
   - `getVoucherTargetCategory` & `validateVoucherEligibility` memeriksa hierarki kategori induk-anak (misalnya `Elektronik & Gadget` mencakup `Laptop & Komputer`, `Smartphone`, `Audio`, `Smart Home`, `Gaming Gear`) serta aturan eksklusi non-elektronik.
   - Menyediakan endpoint pra-validasi `POST /api/v1/vouchers/validate` untuk umpan balik *real-time* di `/cart` dan `/checkout`.
3. **Diferensiasi Exception & Anti-Zombie Pruning**:
   - `claimVoucher` membedakan pesan `400 Bad Request` antara voucher yang sudah dipakai (`isUsed: true`) vs voucher yang sudah tersimpan (`isUsed: false`), dan client dilarang menelan error `400`.
   - Client memangkas `localStorage['larisin_claimed_vouchers']` secara reaktif berdasarkan `GET /api/v1/vouchers/my?includeUsed=true` dan menghapus ID voucher seketika saat checkout berhasil.

Potongan transaksi atomik anti-double-spending di `ParentOrderService.createParentOrder`:

```ts
const updatedVoucher = await tx.userVoucher.updateMany({
  where: { id: userVoucherToMark, isUsed: false },
  data: { isUsed: true },
});
if (updatedVoucher.count === 0) {
  throw new BadRequestException('Voucher sudah digunakan pada transaksi lain');
}
```

> [!WARNING] Implementation Note
> Dua item *security hardening* dari rancangan RFC 2026 **belum selesai diimplementasikan di kode berjalan** dan masuk backlog prioritas:
> 1. **`OptionalJwtAuthGuard` Untrusted `userId` Fallback**: Di `VoucherController.getMyVouchers` dan `claimVoucher`, jika JWT tidak valid/kosong, controller masih menerima `queryUserId`, `bodyUserId`, atau header `x-user-id` mentah yang dapat dipalsukan (IDOR/impersonasi klaim voucher). Endpoint `/vouchers/:id/claim` wajib ditingkatkan ke `JwtAuthGuard` murni dan fallback untrusted harus dihapus.
> 2. **Row-Level Lock (`SELECT ... FOR UPDATE`) pada `claimVoucher`**: `ParentOrderService.claimVoucher` saat ini menjalankan `tx.voucher.findUnique` + `tx.userVoucher.count` di dalam `$transaction` default (*Read Committed*) **tanpa** `SELECT ... FOR UPDATE` maupun serializable lock. Di bawah lonjakan bot konkuren tinggi, dua transaksi simultan masih berpotensi melewati batas `voucher.quota` (dan blok `catch` di `claimVoucher` masih memiliki fallback `inMemoryVouchers`). Selain itu, `POST /api/v1/vouchers/validate` belum memakai DTO `class-validator`.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Integrasi B2C Promo & Voucher UX: [60-frontend-integration/b2c-promo-and-voucher-ux.md](../60-frontend-integration/b2c-promo-and-voucher-ux.md)
- Alur Voucher & Keamanan Promo: [20-business-flows/vouchers-and-promo-security.md](../20-business-flows/vouchers-and-promo-security.md)
- Kontrol Keamanan & Backlog: [40-security/security-controls.md](../40-security/security-controls.md)
- API Vouchers & Promos: [30-api-reference/vouchers-and-promos.md](../30-api-reference/vouchers-and-promos.md)
