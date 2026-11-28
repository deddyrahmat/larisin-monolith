---
title: "ADR-0001: Verified Purchase Eligibility & Authoritative Self-Healing"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/prisma/review/schema.prisma
---

# ADR-0001: Verified Purchase Eligibility & Authoritative Self-Healing

## Context and Problem Statement

Sistem ulasan e-commerce sangat rentan terhadap serangan ulasan palsu (*fake review* / *review bombing*) apabila endpoint pembuatan ulasan mengizinkan pengguna sembarang mengirimkan `productId` tanpa pembuktian transaksi selesai. Pada fase awal pengembangan Larisin, terdapat celah kritis di mana `createReview` sempat mengizinkan pembuatan record `ReviewEligibility` otomatis dari input klien (`subOrderId` + `productId`) tanpa memverifikasi ke database Order. Di sisi lain, ketergantungan mutlak pada event asinkron `suborder.completed` tanpa mekanisme pemulihan berisiko membuat pembeli sah kehilangan tombol "Beri Ulasan" apabila terjadi data hasil *seeding*, keterlambatan listener, atau kegagalan sementara saat event dipancarkan.

Bagaimana `review-module` menjamin prinsip **Zero-Trust Verified Purchase** (100% ulasan berasal dari transaksi `SubOrder COMPLETED` milik pembeli bersangkutan) sekaligus menjaga keandalan *eligibility* agar bebas *race condition* dan tahan terhadap event yang terlewat?

---

## Decision Drivers

- **Keamanan Zero-Trust**: Tidak ada pengguna yang boleh membuat ulasan untuk produk yang belum dibeli dan diselesaikan (`SubOrder.status = COMPLETED`).
- **Otonomi Database Modul**: `review-module` memiliki database PostgreSQL tersendiri (`larisin_reviews`) dan tidak boleh melakukan *cross-schema SQL join* langsung ke `larisin_orders`.
- **Zero-Race-Condition UX**: Begitu pembeli menekan "Konfirmasi Terima Barang", tombol "Beri Ulasan" harus segera tersedia tanpa delay atau refresh manual.
- **Ketahanan Terhadap Data Seeding & Missed Events**: Transaksi `COMPLETED` dalam 30 hari terakhir yang belum memiliki baris `ReviewEligibility` tetap harus dapat dipulihkan secara sah.

---

## Considered Options

- **Opsi 1**: Query sinkron ke `OrderModule` pada setiap pembacaan & pembuatan ulasan tanpa tabel `ReviewEligibility`.
- **Opsi 2**: Tabel otonom `ReviewEligibility` yang diisi murni secara asinkron (*fire-and-forget*) melalui event `suborder.completed`.
- **Opsi 3 (Terpilih)**: Tabel otonom `ReviewEligibility` yang diisi melalui **Synchronous Event Barrier** (`await eventEmitter.emitAsync('suborder.completed')`) dengan *idempotent upsert*, diperkuat oleh **Authoritative Self-Healing** melalui `ORDER_CONTRACT` (`IOrderContract`).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menggabungkan isolasi database `review-module`, konsistensi langsung pasca-penyelesaian pesanan, dan pemulihan Zero-Trust tanpa mengorbankan integritas verifikasi pembelian.

Implementasi aktual:

1. **Synchronous Event Barrier**: `ParentOrderService.markSubOrderAsCompleted` memanggil `await this.eventEmitter.emitAsync('suborder.completed', payload)`. `ReviewListener.handleSubOrderCompleted` menjalankan `prisma.reviewEligibility.upsert` dengan constraint unik `@@unique([userId, subOrderId, productId])` dan masa berlaku 30 hari (`expiresAt`).
2. **Read-Time Self-Healing**: `ReviewService.getReviewEligibilities` memanggil `syncCompletedOrderEligibilities()` yang meminta daftar item `SubOrder COMPLETED` (< 30 hari, maks 50 sub-order) milik user melalui `ORDER_CONTRACT.getCompletedSubOrderItemsForUser(userId, subOrderId)` lalu melakukan `upsert` hanya untuk item yang belum ada.
3. **Write-Time Authoritative Verification**: Jika `POST /api/v1/reviews` dipanggil dengan `subOrderId` + `productId` dan record belum ditemukan di `review_eligibilities`, `ReviewService.createReview` memverifikasi langsung ke `ORDER_CONTRACT.verifyCompletedSubOrderItem(userId, subOrderId, productId)`. Hanya jika `OrderModule` mengonfirmasi kepemilikan user dan status `COMPLETED`, baris `ReviewEligibility` di-upsert; jika tidak, backend menolak dengan `403 Forbidden`.

### Positive Consequences

- **100% Verified Purchase**: Celah pembuatan ulasan palsu dari input klien tertutup sepenuhnya karena otoritas kebenaran transaksi tetap dipegang oleh `OrderModule` melalui `IOrderContract`.
- **Idempoten & Bebas Duplikasi**: Constraint unik `[userId, subOrderId, productId]` dan 1-to-1 `Review.eligibilityId @unique` menjamin satu produk per sub-order hanya bisa diulas tepat satu kali.
- **0ms Race Condition saat Terima Barang**: Karena `emitAsync` menunggu `ReviewListener` selesai sebelum HTTP `200 OK` kembali ke Storefront, revalidasi eligibility langsung menemukan data terbaru.
- **Tahan Data Seeding & Recovery**: Data pesanan selesai dari skrip seed atau insiden listener sebelumnya otomatis pulih saat user membuka `/account/orders`.

### Negative Consequences

- **Coupling Ringan ke `OrderModule`**: `ReviewModule` mengimpor `OrderModule` untuk menginjeksi `ORDER_CONTRACT` (bersifat `@Optional()`), sehingga ada ketergantungan lintas-modul di dalam Monolith. Mitigasi: ketergantungan dibatasi melalui interface kontrak (`IOrderContract`) tanpa menyentuh tabel Prisma Order secara langsung.
- **Tambahan Query saat `GET /eligibility`**: Setiap pemanggilan `GET /api/v1/reviews/eligibility` mengeksekusi `getCompletedSubOrderItemsForUser` (dibatasi `take: 50` dalam 30 hari terakhir). Mitigasi: query terindeks pada `userId` dan `status`, serta dilindungi `try/catch` agar kegagalan kontrak Order tidak memblokir pembacaan eligibility yang sudah ada.
- **Revisit Trigger**: Jika volume pesanan selesai per pengguna atau trafik `GET /eligibility` melebihi kapasitas query lintas-DB (misal > 1.000 RPS), pindahkan *self-healing* ke background reconciliation job atau beri TTL Redis singkat per `userId`.

> [!WARNING] Implementation Note
> Pada `ReviewService.createReview()` baris 232–237, jalur *write-time self-healing* menghitung `expiresAt = Math.max(Date.now() + 24 jam, verified.completedAt + 30 hari)`. Artinya apabila `subOrder` berstatus `COMPLETED` sudah melewati 30 hari tetapi belum pernah memiliki baris `ReviewEligibility`, panggilan langsung ke `POST /api/v1/reviews` masih memberi jendela grace 24 jam. Di sisi lain, jalur *read-time* (`syncCompletedOrderEligibilities`) secara ketat mengabaikan item yang sudah lewat 30 hari. Konsistensi batas 30 hari pada jalur write-time ini patut diselaraskan pada iterasi hardening berikutnya.

---

## Pros and Cons of the Options

### Opsi 1: Query Sinkron ke `OrderModule` Tanpa Tabel `ReviewEligibility`

- **Good**, karena tidak ada duplikasi metadata (`productName`, `productImageUrl`) dan selalu konsisten dengan status Order.
- **Bad**, karena menyulitkan pelacakan status ulasan (`PENDING`, `REVIEWED`, `EXPIRED`), menyulitkan pengiriman pengingat D+3/D+14/D+25 (`remindersSent`), dan menciptakan beban query tinggi ke DB Order setiap kali cron berjalan.

### Opsi 2: Tabel `ReviewEligibility` Murni Asinkron (*Fire-and-Forget*)

- **Good**, karena `ReviewModule` 100% terlepas dari `OrderModule` saat runtime.
- **Bad**, karena rentan *race condition* ketika frontend langsung memanggil `GET /eligibility` setelah "Terima Barang", serta tidak mampu memulihkan transaksi hasil *seeding* atau event yang hilang saat proses crash.

### Opsi 3: `ReviewEligibility` + `emitAsync` Barrier + `ORDER_CONTRACT` Self-Healing

- **Good**, karena memberikan keseimbangan optimal antara isolasi penyimpanan, nol *race condition*, pemulihan otomatis, dan jaminan Zero-Trust *Verified Purchase*.
- **Bad**, karena membutuhkan injeksi kontrak `ORDER_CONTRACT` dan sedikit tambahan latensi sinkron saat penyelesaian pesanan (umumnya < 15ms di dalam proses Monolith yang sama).
