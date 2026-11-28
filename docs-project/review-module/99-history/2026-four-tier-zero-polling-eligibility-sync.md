---
title: "Record Histori: Arsitektur 4-Tier Zero-Polling Sync & Penghapusan Tombol Refresh Manual"
module: review-module
doc_type: history
status: resolved
owner: "@team-review"
incident_date: 2026-10-24
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.service.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/payment/controller/payment.gateway.ts
supersedes:
  - docs/order-module/B2C_ORDER_HISTORY_INFINITE_SCROLL_2026.md
  - docs/review-module/02-business-flows.md
---

# Record Histori: Arsitektur 4-Tier Zero-Polling Sync & Penghapusan Tombol Refresh Manual

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Implementasi**: `2026-10-24`
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Sebelum pembaruan 24 Oktober 2026, pembeli yang baru saja menekan **"Konfirmasi Terima Barang"** di `/account/orders` atau baru selesai mengirim/mengedit ulasan sering tidak langsung melihat perubahan tombol CTA (`Beri Ulasan` → `Sudah Diulas` + `Ubah`). Sebagai kompensasi sementara, antarmuka desktop sempat memasang tombol manual **"Refresh"** serta mengandalkan `staleTime` panjang (2 menit) dan/atau *full-page reload*. Pembaruan ini menghapus tombol Refresh manual secara permanen dan menggantinya dengan mesin sinkronisasi **4-Tier Zero-Polling Reactive Sync** yang ditopang oleh *Synchronous Event Barrier* di backend.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

1. **Race Condition Event Asinkron di Backend**: Sebelumnya `ParentOrderService` memancarkan `suborder.completed` secara *fire-and-forget* (`emit()`). Saat frontend langsung memanggil `GET /api/v1/reviews/eligibility` beberapa milidetik setelah HTTP `200 OK`, `ReviewListener` belum selesai mengeksekusi `upsert` ke PostgreSQL sehingga tombol **"Beri Ulasan"** tidak muncul sampai user menekan `F5` atau tombol Refresh manual.
2. **Data Seeding / Historis Tanpa Baris Eligibility**: `SubOrder` yang selesai sebelum listener aktif atau berasal dari skrip *seeding* tidak memiliki baris di `review_eligibilities`.
3. **Cache Stale & Isolasi Antar-Tab di Frontend**: `staleTime: 2 menit` tanpa *optimistic cache patching* (`setQueryData`) membuat state UI tertinggal pasca-mutasi lokal maupun ketika user kembali dari tab pembayaran bank atau membuka `/account/orders` di dua tab browser bersamaan.
4. **Anti-Pattern Tombol Refresh Manual**: Kehadiran tombol manual "Refresh" di header desktop menambah friksi UX dan bertentangan dengan standar marketplace modern 2026 (Shopee & Tokopedia).

---

## 3. Solusi yang Diterapkan

### 3.1 Lapisan Backend (Monolith)

1. **Synchronous Event Barrier (`emitAsync`)**: `ParentOrderService.markSubOrderAsCompleted` (`src/modules/order/service/parent-order.service.ts`) diubah menggunakan `await this.eventEmitter.emitAsync('suborder.completed', payload)` (lengkap dengan snapshot `productImageUrl`). `ReviewListener` melakukan `prisma.reviewEligibility.upsert` secara idempoten sebelum respons HTTP `200 OK` dikirim ke klien.
2. **Self-Healing Eligibility via `ORDER_CONTRACT`**: `ReviewService.getReviewEligibilities()` dan `ReviewService.createReview()` menginjeksi `ORDER_CONTRACT` (`getCompletedSubOrderItemsForUser` & `verifyCompletedSubOrderItem`) untuk memulihkan hak ulasan secara otoritatif bagi setiap `SubOrder COMPLETED` (< 30 hari).

### 3.2 Lapisan Frontend Storefront (`b2c-workspace/apps/storefront`)

Tombol manual **"Refresh"** dihapus sepenuhnya dari `/account/orders/page.tsx` dan digantikan 4 lapisan sinkronisasi tanpa *interval polling*:

| Tier | Mekanisme | Dampak Teknis |
| --- | --- | --- |
| **Tier 1** | **Optimistic Cache Patching (`0ms`)** | Mutasi Terima Barang, `WriteReviewModal.onSuccess`, dan `EditReviewModal.onSuccess` langsung mem-patch `['b2c-orders']` dan `['reviews', 'eligibility', userId]` via `queryClient.setQueryData`. |
| **Tier 2** | **Smart Window Focus & Visibility** | Memperpendek `staleTime` menjadi `15s` + `refetchOnWindowFocus: true` + event `visibilitychange` untuk revalidasi latar belakang saat kembali ke tab. |
| **Tier 3** | **Cross-Tab `BroadcastChannel`** | `BroadcastChannel('larisin-order-review-sync')` menyinkronkan perubahan status pesanan/ulasan lintas tab browser secara instan tanpa polling periodik. |
| **Tier 4** | **WebSocket Event Push (`O(1)`)** | `PaymentGateway` (Socket.IO) mendorong event `payment_status` dan `order_updated` ke room `user:${userId}` untuk memicu revalidasi cache otomatis. |

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Panduan Integrasi Frontend B2C: [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md)
- Alur Bisnis Eligibility: [Eligibility & Self-Healing](../20-business-flows/eligibility-and-self-healing.md)
- Keputusan Arsitektur: [ADR-0001: Verified Purchase Eligibility & Self-Healing](../90-decisions/ADR-0001-verified-purchase-eligibility-and-self-healing.md)
