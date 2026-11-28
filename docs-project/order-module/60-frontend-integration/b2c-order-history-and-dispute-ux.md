---
title: Integrasi Frontend B2C — Riwayat Pesanan, Zero-Polling Sync & Komplain Retur
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/order.dto.ts
  - src/modules/order/dto/dispute.dto.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# Integrasi Frontend B2C — Riwayat Pesanan, Zero-Polling Sync & Komplain Retur

Panduan ini mendokumentasikan arsitektur antarmuka halaman **Pesanan Saya** (`/account/orders`) pada Storefront B2C, mencakup *Hybrid Infinite Scroll*, *4-Tier Zero-Polling Sync*, penggabungan status visual B2C, modal pembatalan *Zero-Friction*, corong defleksi bantuan dua tingkat (*Two-Tier Help Deflection*), serta unggah bukti foto dan video 3-fase ke `DisputeMediaController`.

---

## 1. Hybrid Infinite Scroll & URL Query Synchronization

Endpoint utama daftar pesanan pembeli adalah `GET /api/v1/orders/parent/user/:userId` yang menerima `UserOrdersQueryDto` (`page`, `limit` default `10` maks `50`, `status`, `search`, `startDate`, `endDate`, `sortBy`, `sortOrder`) serta `GET /api/v1/orders/user/summary` untuk badge navigasi.

### 1.1 Pola TanStack Query v5 (`useInfiniteQuery`) + Map Deduplication

Gunakan `limit=10`, elemen sentinel dengan `IntersectionObserver({ rootMargin: '250px' })`, dan deduplikasi berbasis `Map` agar tidak muncul kartu duplikat apabila status pesanan berpindah saat pengguna sedang scroll:

```tsx
// apps/storefront/src/app/account/orders/page.tsx
import { useEffect, useMemo, useRef } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';

const {
  data,
  fetchNextPage,
  hasNextPage,
  isFetchingNextPage,
  isLoading,
} = useInfiniteQuery({
  queryKey: ['b2c-orders', userId, activeTab, debouncedSearch, sortBy, sortOrder, dateRange],
  initialPageParam: 1,
  staleTime: 15_000, // Tier 2: short stale 15 detik
  refetchOnWindowFocus: true,
  refetchInterval: false, // Zero background polling
  queryFn: ({ pageParam }) =>
    orderService.getUserParentOrders(userId, {
      page: pageParam,
      limit: 10,
      status: activeTab !== 'ALL' ? activeTab : undefined,
      search: debouncedSearch || undefined,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      sortBy,
      sortOrder,
    }),
  getNextPageParam: (lastPage) =>
    lastPage.meta?.hasNext ? Number(lastPage.meta.page) + 1 : undefined,
});

// Deduplikasi berdasarkan ParentOrder.id agar aman terhadap pergeseran halaman saat mutasi
const uniqueOrders = useMemo(() => {
  const map = new Map<string, ParentOrderResponse>();
  for (const page of data?.pages ?? []) {
    for (const order of page.data ?? []) {
      map.set(order.id, order);
    }
  }
  return Array.from(map.values());
}, [data]);

// IntersectionObserver Sentinel (prefetch 250px sebelum dasar daftar)
const sentinelRef = useRef<HTMLDivElement | null>(null);
useEffect(() => {
  const el = sentinelRef.current;
  if (!el) return;

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
        fetchNextPage();
      }
    },
    { rootMargin: '250px' },
  );

  observer.observe(el);
  return () => observer.disconnect();
}, [hasNextPage, isFetchingNextPage, fetchNextPage]);
```

### 1.2 Deep Search & URL Query Sync

- **Debounced Search (350 ms)**: Parameter `search` di backend (`ParentOrderService.getUserOrders`) secara otomatis mencari lintas `ParentOrder.id`, `SubOrder.id`, `trackingNumber`, `courierName`, dan `SubOrderItem.productName`.
- **Shallow URL Sync**: Sinkronkan state filter ke query string browser (`?tab=SHIPPED&q=laptop&sort=createdAt:desc&period=30d`) sehingga navigasi *Back* atau bookmark tetap mempertahankan filter aktif.
- **Live Badge Counter**: Gunakan `meta.statusCounts` dari respons `getUserOrders` (serta `activeCount` dari `GET /api/v1/orders/user/summary`) untuk menampilkan angka di setiap tab status tanpa slice in-memory.

---

## 2. Arsitektur 4-Tier Zero-Polling Sync

Tombol manual **"Refresh"** pada header desktop `/account/orders` **dihapus sepenuhnya** dan `refetchInterval` wajib disetel `false`. Sebagai gantinya, gunakan 4 lapisan sinkronisasi reaktif berikut:

| Tier | Mekanisme | Implementasi Teknis |
|---|---|---|
| **Tier 1** | **Optimistic UI (0 ms)** | Saat klik *"Konfirmasi Terima"* (`POST /api/v1/orders/suborder/:id/complete`), patch cache `['b2c-orders']` dan `['reviews', 'eligibility', userId]` seketika. Karena backend memakai `await emitAsync('suborder.completed')`, data `ReviewEligibility` sudah siap saat HTTP `200 OK` tiba. |
| **Tier 2** | **Smart Focus & Visibility** | Setel `staleTime: 15_000`, `refetchOnWindowFocus: true`, serta listener `document.addEventListener('visibilitychange', ...)` agar status pembayaran otomatis segar ketika pengguna kembali dari aplikasi mobile banking / Midtrans. |
| **Tier 3** | **Cross-Tab BroadcastChannel** | Gunakan `new BroadcastChannel('larisin-order-review-sync')` untuk menyiarkan pesan `{ type: 'ORDER_COMPLETED' | 'REVIEW_SUBMITTED', subOrderId }` ke tab lain milik pengguna tanpa membebani server. |
| **Tier 4** | **WebSocket Event Push** | Sambungkan Socket.IO ke namespace default (`PaymentGateway`) dan dengarkan event `payment_status` serta `order_updated` yang dikirim ke room `user:${userId}` (tipe: `PAYMENT`, `PAYMENT_SUCCESS`, `SHIPPING`, `COMPLETION`, `CANCELLATION`), lalu panggil `queryClient.invalidateQueries({ queryKey: ['b2c-orders'] })`. |

```ts
// Contoh integrasi Tier 3 (BroadcastChannel) & Tier 4 (Socket.IO)
useEffect(() => {
  const channel = new BroadcastChannel('larisin-order-review-sync');
  channel.onmessage = (event) => {
    if (['ORDER_COMPLETED', 'REVIEW_SUBMITTED', 'ORDER_CANCELLED'].includes(event.data?.type)) {
      queryClient.invalidateQueries({ queryKey: ['b2c-orders'] });
      queryClient.invalidateQueries({ queryKey: ['reviews', 'eligibility', userId] });
    }
  };

  const handleSocketUpdate = () => {
    queryClient.invalidateQueries({ queryKey: ['b2c-orders'] });
    queryClient.invalidateQueries({ queryKey: ['user-order-summary'] });
  };

  socket.on('payment_status', handleSocketUpdate);
  socket.on('order_updated', handleSocketUpdate);

  return () => {
    channel.close();
    socket.off('payment_status', handleSocketUpdate);
    socket.off('order_updated', handleSocketUpdate);
  };
}, [queryClient, socket, userId]);
```

---

## 3. Pemetaan Status Visual B2C (Presentation Merge)

Backend menyimpan 13 nilai `SubOrderStatus` secara granular (termasuk memisahkan `PROCESSING` dan `PACKED` untuk SLA gudang B2B). Di tampilan **pembeli B2C**, `PROCESSING` dan `PACKED` **digabung secara visual** menjadi satu label ramah konsumen:

| Nilai `SubOrderStatus` (API) | Label Tampilan B2C | Catatan Aksi UI B2C |
|---|---|---|
| `PENDING` | Menunggu Pembayaran | Tombol *Bayar Sekarang* (Snap) + *Batalkan Pesanan* (instan). |
| `PAID` | Pembayaran Dikonfirmasi | Tombol *Batalkan Pesanan* (instan + refund penuh). |
| `PROCESSING` | **Sedang Diproses Penjual** | Tombol *Batalkan Pesanan* (instan + refund penuh). |
| `PACKED` | **Sedang Diproses Penjual** | Tombol *Ajukan Pembatalan* (non-instan; mengisi `cancelRequestedAt`, menunggu SLA 24 jam penjual). |
| `SHIPPED` | Dalam Pengiriman | **Dilarang tampilkan tombol batal**; tampilkan *Lacak Resi* + *Konfirmasi Terima*. |
| `DELIVERED` | Pesanan Tiba di Tujuan | Tampilkan *Konfirmasi Selesai* + *Bantuan Pesanan* (komplain/retur aktif). |
| `COMPLETED` | Selesai | Primary *Beli Lagi*, *Beri Ulasan*, dan *Bantuan Pesanan* (opsi retur aktif jika `isDisputable === true`, yakni `<= 7 hari`). |
| `RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION` | Dalam Proses Komplain / Retur | Tampilkan drawer detail sengketa; jika `dispute.status === 'SELLER_APPROVED'`, tampilkan form *Input Resi Retur* (`POST /api/v1/orders/suborder/:id/dispute/ship-return`). |
| `CANCELLED` / `RETURNED` | Dibatalkan / Dikembalikan | Tampilkan tombol *Rincian Pengembalian Dana* (`MidtransRefundDrawer`) memakai `subOrder.refundInfo`. |

---

## 4. Zero-Friction Cancel Modal & Rincian Pengembalian Dana

Endpoint pembatalan pembeli adalah `POST /api/v1/orders/suborder/:subOrderId/cancel` dengan body opsional `CancelSubOrderDto`:

```json
{
  "reasonCode": "CHANGE_ADDRESS",
  "reason": "Ingin ubah alamat pengiriman",
  "note": "Salah pilih alamat kantor"
}
```

Aturan UI/UX wajib pada modal pembatalan:

1. **Non-Forced Input**: Semua field (`reasonCode`, `reason`, `note`) 100% opsional. Tombol **"Ya, Batalkan Pesanan"** harus selalu *enabled*. Sediakan *Quick-Tap Suggestion Chips* agar pembeli mobile tidak perlu mengetik.
2. **Pemisahan Copywriting Berdasarkan Status**:
   - `PENDING`: Informasikan dana yang ditarik `Rp 0` dan voucher akan dipulihkan bila seluruh sub-order dalam `ParentOrder` batal.
   - `PAID` / `PROCESSING`: Tampilkan jaminan pengembalian dana penuh sebesar `subOrder.buyerPaidAmount` (hasil perhitungan `Subtotal + Ongkir - Diskon Proporsional`).
   - `PACKED`: Tampilkan banner informasi bahwa permintaan pembatalan akan dikirim ke penjual (SLA 24 jam). Jika `subOrder.cancellationInfo?.isCancelPendingSellerApproval === true`, tampilkan badge **"Menunggu Persetujuan Pembatalan Toko"** dan nonaktifkan tombol batal ganda.
   - `SHIPPED`: Sembunyikan tombol batal sepenuhnya (backend juga memblokir dengan `400 Bad Request`).

> [!WARNING] Implementation Note
> Di sisi backend (`ParentOrderService.cancelSubOrder`), status `PACKED` **tidak** mengubah enum `SubOrderStatus` (tidak ada enum `CANCEL_REQUESTED`), melainkan mengisi timestamp `SubOrder.cancelRequestedAt` dan mengembalikan flag `cancelRequested: true` serta `cancellationInfo.isCancelPendingSellerApproval: true`. Pastikan frontend membaca flag tersebut, bukan mencari string status `CANCEL_REQUESTED`.

---

## 5. Two-Tier Help Deflection & Pengajuan Sengketa

Untuk menurunkan retur impulsif tanpa membatasi hak garansi 7 hari, gunakan label netral **"Bantuan Pesanan"** (hindari teks agresif *"Ajukan Komplain"*) yang membuka modal dua tingkat:

1. **Tier 1 (Rekomendasi — Tanya Toko Penjual)**: Membuka ruang chat transaksi dengan toko (`chatService.createOrGetRoom`) untuk bantuan pemakaian atau kendala ringan.
2. **Tier 2 (Klaim Garansi & Pengembalian Produk)**: Aktif hanya jika `subOrder.isDisputable === true` (`DELIVERED` atau `COMPLETED <= 7 hari`). Mengarah ke form pengajuan `POST /api/v1/orders/suborder/:subOrderId/dispute` (alias `.../return`):

```json
{
  "solutionType": "RETURN_AND_REFUND",
  "reasonCode": "DAMAGED",
  "reasonDescription": "Layar retak saat paket dibuka, terlampir video unboxing utuh.",
  "buyerNote": "Mohon pengembalian dana penuh.",
  "requestedRefundAmount": 7711481,
  "evidenceImageUrls": [
    "https://cdn.larisin.id/orders/disputes/so_123/photos/img1.webp"
  ],
  "evidenceVideoUrl": "https://cdn.larisin.id/orders/disputes/so_123/videos/unboxing.mp4"
}
```

---

## 6. Unggah Bukti Foto (10 MB) & Video Unboxing 3-Fase (50 MB)

Pengunggahan media dipisahkan (*decoupled*) dari payload JSON sengketa melalui `DisputeMediaController` (`/api/v1/orders/suborder/:subOrderId/dispute/media/*`). Seluruh route dilindungi `JwtAuthGuard`.

### 6.1 Upload Foto Bukti (Maks 10 MB, Auto-WebP)

Kirim `multipart/form-data` ke `POST /api/v1/orders/suborder/:subOrderId/dispute/media/photo` (tipe diizinkan: `image/jpeg`, `image/png`, `image/webp`; rekomendasikan maks 5 foto di UI). Ekstrak `res.data.data.url` (atau `res.data.url` bergantung interceptor unwrapper) untuk dimasukkan ke array `evidenceImageUrls`.

### 6.2 Upload Video Unboxing 3-Fase (Maks 50 MB, Chunk 5 MB)

```ts
// Helper 3-phase multipart video upload ke DisputeMediaController
const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB sesuai pembagian part backend

export async function uploadDisputeVideo(
  subOrderId: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<string> {
  if (file.size > 50 * 1024 * 1024) {
    throw new Error('Ukuran video unboxing maksimal 50 MB');
  }

  const basePath = `/api/v1/orders/suborder/${subOrderId}/dispute/media/video`;

  // Fase 1: Inisiasi upload
  const initRes = await apiClient.post(`${basePath}/initiate`, {
    fileName: file.name,
    mimeType: file.type || 'video/mp4',
    fileSize: file.size,
  });
  const { uploadId, filePath, totalParts } = initRes.data.data;

  const uploadedParts: Array<{ partNumber: number; etag: string }> = [];

  try {
    // Fase 2: Unggah pecahan 5 MB secara berurutan
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      const start = (partNumber - 1) * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);

      const formData = new FormData();
      formData.append('uploadId', uploadId);
      formData.append('filePath', filePath);
      formData.append('partNumber', String(partNumber));
      formData.append('file', chunk, `${file.name}.part${partNumber}`);

      const partRes = await apiClient.post(`${basePath}/part`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      const etag = partRes.data?.data?.etag || partRes.data?.etag;
      uploadedParts.push({ partNumber, etag });
      onProgress?.(Math.round((partNumber / totalParts) * 90));
    }

    // Fase 3: Gabungkan seluruh chunk di MinIO
    const completeRes = await apiClient.post(`${basePath}/complete`, {
      uploadId,
      filePath,
      originalName: file.name,
      size: file.size,
      mimeType: file.type || 'video/mp4',
      parts: uploadedParts,
    });

    onProgress?.(100);
    return completeRes.data.data.url;
  } catch (err) {
    // Bersihkan part yatim di MinIO bila gagal/dibatalkan pengguna
    await apiClient.post(`${basePath}/abort`, { uploadId, filePath }).catch(() => {});
    throw err;
  }
}
```

> [!WARNING] Implementation Note
> Endpoint `video/initiate`, `video/complete`, dan `video/abort` di `DisputeMediaController` belum memakai class-validator DTO (masih inline TypeScript type dengan validasi `if` manual). Selain itu, `DisputeMediaController.validateAccess` memeriksa `isSeller = subOrder.shopId === user?.shopId`, sehingga apabila penjual/staf B2B mengunggah bukti sanggahan sementara JWT tidak menyertakan `user.shopId` datar, akses bisa ditolak `403` (pembeli `isBuyer` dan admin `isAdmin` bekerja normal).

---

## 7. Referensi Terkait

- [API Orders, Checkout & Buyer](../30-api-reference/orders-checkout-and-buyer.md)
- [API Dispute Media](../30-api-reference/dispute-media.md)
- [Alur Pembatalan & Closed-Loop Refund](../20-business-flows/cancellation-and-closed-loop-refund.md)
- [Alur Sengketa, Retur & Bukti Media](../20-business-flows/disputes-returns-and-evidence-media.md)
- [ADR-0002: Granular PACKED Status & B2C Presentation Merge](../90-decisions/ADR-0002-granular-packed-status-and-b2c-presentation-merge.md)
- [ADR-0005: Zero-Polling Reactive Sync & Infinite Scroll](../90-decisions/ADR-0005-zero-polling-reactive-sync-and-infinite-scroll.md)
