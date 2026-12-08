---
title: "ADR-0004: Force-Login Cart, Wajib clearCart() saat Logout & Zero-Pollution Master Seeding"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/settings.service.ts
  - scripts/seed/seed-order.ts
---

# ADR-0004: Force-Login Cart, Wajib `clearCart()` saat Logout & Zero-Pollution Master Seeding

## Context and Problem Statement

Dua sumber kontaminasi data (*data pollution* dan *privacy leak*) kerap terjadi dalam pengembangan dan operasional e-commerce:

1. **Kebocoran Keranjang di Perangkat Bersama (*Shared-Device Privacy Leak*)**: Mendukung *Guest Cart* lokal dan melakukan *merge* otomatis saat login menyebabkan isi keranjang pengguna sebelumnya (yang lupa menghapus sesi lokal) tercampur atau terekspos ke akun pengguna berikutnya pada perangkat/browser yang sama.
2. **Polusi Data Transaksi Palsu pada Database Seeding**: Seeding pesanan fiktif (`ParentOrder`/`SubOrder` dummy tanpa transaksi Midtrans riil) mengotori angka GMV, merusak pengujian rekonsiliasi Midtrans Sandbox, menciptakan `SubOrder` yatim tanpa catatan `Payment` / `SellerWalletLedger`, serta menyebabkan inkonsistensi QA.

---

## Decision Drivers

- **Privasi Pengguna (UU PDP & Shared Device Safety)**: Data keranjang akun A tidak boleh pernah terbaca oleh akun B di perangkat yang sama.
- **Kesederhanaan Sinkronisasi State**: Menghilangkan kerumitan konflik *merge* guest cart vs server cart.
- **Integritas Pengujian End-to-End (E2E) & Rekonsiliasi Midtrans**: Setiap transaksi di `parent_orders` / `sub_orders` harus lahir dari alur checkout riil yang tersinkron dengan `PaymentModule` dan `VendorModule`.

---

## Considered Options

- **Opsi 1**: Mengizinkan *Guest Cart* di `localStorage` dengan auto-merge saat login + seeding ratusan dummy `ParentOrder` untuk tampilan demo dashboard.
- **Opsi 2**: Menyimpan *Guest Cart* anonim di backend via cookie session ID sementara + seeding transaksi fiktif lengkap lintas 3 database (`order`, `payment`, `vendor`).
- **Opsi 3**: Menerapkan **Force-Login Cart** (seluruh endpoint `/api/v1/cart/*` wajib `JwtAuthGuard`, tanpa guest cart, wajib `clearCart()` di semua 3 exit point logout, dan DB override saat login) dipadukan dengan **Zero-Pollution Seeding** (hanya menyemai data master `PlatformSettings` dan 4 voucher resmi, membiarkan tabel transaksional kosong bersih).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menuntaskan risiko privasi perangkat bersama dan menjaga kebersihan rekonsiliasi finansial dengan kompleksitas terendah.

Rincian implementasi yang berlaku:

1. **Force-Login Cart**:
   - Seluruh endpoint `CartController` dilindungi `JwtAuthGuard`.
   - Frontend menolak aksi **"+ Keranjang"** dari pengunjung anonim dan mengarahkannya ke `/login?redirect=...`.
   - Saat login berhasil, `fetchCart()` menimpa `localStorage['gadgeton-cart']` secara mutlak dari PostgreSQL (`larisin_orders`).
   - Saat logout (di `Navbar.tsx`, `MobileMenu.tsx`, dan `account/layout.tsx`), handler wajib memanggil `authService.logout()`, `clearAuth()`, dan `useCartStore.getState().clearCart()` (sementara keranjang di database tetap aman untuk sesi login berikutnya).
2. **Zero-Pollution Seeding (`scripts/seed/seed-order.ts`)**:
   - Hanya men-seed singleton `PlatformSettings` (`id: 'global'`, `commissionRate: 2.0%`, `minWithdrawal: 100000`, `maxStaffPerShop: 15`, `maxCustomRolesPerShop: 5`, `staffInviteExpiryHours: 48`, `shopAuditRetentionDays: 180`) serta 7 voucher resmi (`GADGETON50K`, `PROMO100K`, `HEMAT20K`, `SUPERDEAL2026`, `FLASH15PCT`, `AUDIO20PCT`, dan kode rahasia `VIPEXTRA50K`) — menggantikan kode lama `ONGKIRFREE` — yang diklaim ke 2 demo buyer (`usr_buyer_001`, `usr_buyer_002`).
   - Tabel `parent_orders`, `sub_orders`, `sub_order_items`, `sub_order_disputes`, dan `Order` legacy dibiarkan 100% kosong agar seluruh data transaksi berasal dari checkout autentik.

> [!WARNING] Implementation Note
> Perhatikan perbedaan angka default kuota tata kelola vendor antara schema/service (`SettingsService`: `20 / 10 / 72 / 180`) dengan hasil seeding `scripts/seed/seed-order.ts` (`15 / 5 / 48 / 180`). Nilai aktual saat runtime di lingkungan yang telah di-seed mengikuti hasil `seed-order.ts` (`15 / 5 / 48 / 180`) sampai diubah oleh admin melalui `PUT /api/v1/admin/settings`.

### Positive Consequences

- Zero risiko kebocoran privasi keranjang antar-akun pada perangkat bersama.
- Tidak ada logika konflik merge keranjang yang rawan bug *double quantity*.
- Pengujian QA dan Midtrans Sandbox dimulai dari angka GMV dan saldo dompet Rp 0 yang deterministik, sehingga setiap anomali finansial segera terdeteksi.

### Negative Consequences

- Pengunjung anonim tidak dapat menumpuk barang di keranjang sebelum login (sedikit friksi awal, namun selaras dengan standar aplikasi belanja mobile Indonesia).
- Developer yang ingin menguji tampilan daftar pesanan penuh atau grafik penjualan harus menjalankan minimal 1 siklus checkout atau skrip uji tersendiri.
- **Revisit Trigger**: Jika tim produk/growth menuntut eksperimen A/B *Guest Cart* untuk meningkatkan konversi *top-of-funnel* dari iklan media sosial, bangun entitas `GuestCartSession` dengan token cookie `HttpOnly` ber-TTL 7 hari di ADR terpisah (jangan pernah menggunakan `localStorage` tanpa isolasi sesi).

---

## Pros and Cons of the Options

### Opsi 1: Guest Cart `localStorage` + Dummy Order Seeding

- **Good**, karena guest bisa klik tambah keranjang langsung dan demo dashboard langsung terlihat penuh.
- **Bad**, karena menimbulkan celah kebocoran privasi perangkat bersama dan mengacaukan rekonsiliasi saldo dompet & Midtrans.

### Opsi 2: Backend Anonymous Cart + Cross-DB Synthetic Seeding

- **Good**, karena keranjang guest lebih aman dibanding `localStorage` murni.
- **Bad**, karena membutuhkan mekanisme cleanup sampah sesi anonim, logika merge kompleks, dan pemeliharaan skrip seed sinkron lintas 3 database yang rapuh.

### Opsi 3: Force-Login Cart + Zero-Pollution Seeding (Terpilih)

- **Good**, karena sangat aman secara privasi, bersih secara arsitektur, dan menghasilkan lingkungan pengujian finansial yang 100% otentik.
- **Bad**, karena mengharuskan autentikasi sebelum penambahan item keranjang pertama.
