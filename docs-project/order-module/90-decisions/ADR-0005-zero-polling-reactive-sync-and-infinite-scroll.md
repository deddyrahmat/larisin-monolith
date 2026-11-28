---
title: "ADR-0005: Eliminasi Background Polling, Sinkronisasi Reaktif 4-Tier & B2C Hybrid Infinite Scroll"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# ADR-0005: Eliminasi Background Polling, Sinkronisasi Reaktif 4-Tier & B2C Hybrid Infinite Scroll

## Context and Problem Statement

Terdapat dua hambatan skalabilitas dan UX pada halaman daftar pesanan B2C (`/account/orders`) maupun portal B2B:

1. **Beban Polling Latar Belakang**: Mengaktifkan `refetchInterval` (misalnya setiap 15–30 detik) pada ribuan tab browser terbuka menyebabkan lonjakan request HTTP konstan ke server monolith dan memboroskan kuota koneksi pool PostgreSQL (`DB_POOL_MAX_ORDER=3`), padahal transisi status pesanan e-commerce secara alami berlangsung dalam hitungan jam hingga hari.
2. **Payload Bloat & Frame Drop pada Riwayat Pesanan B2C**: Sebelumnya endpoint `GET /api/v1/orders/parent/user/:userId` memuat seluruh riwayat transaksi pembeli sekaligus tanpa paginasi, tanpa deep search, tanpa sorting, dan hanya menampilkan tombol manual **"Refresh"** yang terasa rapuh bagi pengguna desktop.

---

## Decision Drivers

- **Efisiensi Resource Monolith & DB Pool**: Menjaga `DB_POOL_MAX_ORDER=3` tetap lega di bawah ribuan pengguna konkuren tanpa banjir query idle.
- **Responsivitas UX (0 ms Perceived Latency)**: Aksi lokal pengguna (*Konfirmasi Terima*, *Beri Ulasan*, *Batalkan*) harus segera tampak di UI tanpa menunggu reload penuh.
- **Keterbaruan Status Pembayaran Real-Time**: Saat webhook Midtrans menandai pesanan `PAID` atau penjual menginput resi `SHIPPED`, layar pembeli harus terbarui otomatis tanpa klik tombol Refresh manual.
- **Performa Scroll Mobile (60 FPS)**: Menghindari rendering ratusan kartu pesanan sekaligus pada DOM mobile.

---

## Considered Options

- **Opsi 1**: Menggunakan `refetchInterval: 15000` (polling setiap 15 detik) + paginasi angka tradisional (`Page 1, 2, 3`) pada B2C.
- **Opsi 2**: Menggunakan Server-Sent Events (SSE) khusus untuk setiap halaman pesanan + memuat semua pesanan tanpa paginasi.
- **Opsi 3**: Menonaktifkan background polling secara menyeluruh (`refetchInterval: false`), menggantikannya dengan **Arsitektur Sinkronisasi Reaktif 4-Tier** (Optimistic UI, `staleTime: 15s` + focus/visibility, `BroadcastChannel`, dan WebSocket `PaymentGateway`), dipadukan dengan **Hybrid Infinite Scroll (`limit=10`)** untuk B2C dan server-side `<DataTable>` untuk B2B.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena memangkas trafik idle ke hampir nol sekaligus menghadirkan pembaruan status seketika bagi pengguna.

Rincian implementasi yang berlaku:

1. **Zero Background Polling (`refetchInterval: false`)**: Diterapkan di seluruh portal B2C, `remote-vendor`, dan `remote-admin`. Tombol manual Refresh di header desktop `/account/orders` dihapus.
2. **Sinkronisasi Reaktif 4-Tier (B2C)**:
   - **Tier 1 (Optimistic UI 0 ms)**: Patch langsung cache TanStack Query (`['b2c-orders']` dan `['reviews', 'eligibility', userId]`), didukung *synchronous event barrier* `await eventEmitter.emitAsync('suborder.completed')` di `ParentOrderService.markSubOrderAsCompleted`.
   - **Tier 2 (`staleTime: 15s` + Focus/Visibility Refetch)**: Revalidasi otomatis saat pengguna berpindah kembali dari tab aplikasi bank/e-wallet.
   - **Tier 3 (`BroadcastChannel('larisin-order-review-sync')`)**: Sinkronisasi lintas-tab browser tanpa trafik jaringan tambahan.
   - **Tier 4 (WebSocket Event Push)**: `PaymentGateway` memancarkan `payment_status` dan `order_updated` ke room `user:${userId}` saat `payment.success`, `payment.status_updated`, `suborder.shipped`, `suborder.completed`, atau `suborder.cancelled` terjadi.
3. **B2C Hybrid Infinite Scroll**: `UserOrdersQueryDto` menetapkan default `limit=10` (maks `50`), digabungkan dengan `useInfiniteQuery`, `IntersectionObserver({ rootMargin: '250px' })`, `Map` deduplication, dan sinkronisasi query parameter URL.

### Positive Consequences

- Trafik idle polling hilang total sehingga connection pool PostgreSQL (`DB_POOL_MAX_ORDER=3`) aman dari kelelahan koneksi (*pool exhaustion*).
- Latensi muat awal halaman `/account/orders` turun drastis karena hanya menarik 10 `ParentOrder` per batch beserta batch enrichment toko/produk anti-N+1.
- Perubahan status pembayaran Midtrans, pengiriman resi, dan kelayakan ulasan tampil seketika tanpa pengguna menekan `F5`.

### Negative Consequences

- Pemeliharaan 4 lapis sinkronisasi (terutama `queryKey` invalidation dan deduplikasi `Map` pada infinite scroll) memerlukan disiplin lebih tinggi dibanding polling sederhana.
- Apabila koneksi WebSocket terputus di jaringan seluler tidak stabil, pengguna bergantung pada Tier 2 (focus/visibility refetch) untuk pembaruan pasif.
- **Revisit Trigger**: Jika Larisin menambahkan pemantauan kurir *live-location* (kurir instan berbasis GPS), gunakan kanal WebSocket khusus untuk pesanan instan tersebut tanpa mengembalikan polling global.

---

## Pros and Cons of the Options

### Opsi 1: Interval Polling 15 Detik + Paginasi Angka B2C

- **Good**, karena implementasi frontend sangat sederhana.
- **Bad**, karena memboroskan CPU, bandwidth, dan koneksi DB pool, serta terasa lambat hingga 15 detik saat pembayaran baru lunas.

### Opsi 2: SSE Khusus Order Tanpa Paginasi

- **Good**, karena mendukung push satu arah dari server.
- **Bad**, karena menduplikasi infrastruktur real-time (Socket.IO sudah tersedia di `PaymentGateway`) dan memuat seluruh pesanan tanpa paginasi tetap memicu *payload bloat*.

### Opsi 3: 4-Tier Reactive Sync + B2C Hybrid Infinite Scroll (Terpilih)

- **Good**, karena memanfaatkan infrastruktur Socket.IO eksisting, menghemat resource database secara dramatis, dan menghadirkan UX mobile-first 60 FPS.
- **Bad**, karena membutuhkan konsistensi kontrak `queryKey` antara mutasi, `BroadcastChannel`, dan listener Socket.IO.
