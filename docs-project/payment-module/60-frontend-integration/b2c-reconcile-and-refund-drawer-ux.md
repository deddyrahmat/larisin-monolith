---
title: Integrasi Frontend B2C — Reconcile Modal, Refund Drawer & Human-Centric Copywriting
module: payment-module
doc_type: how-to
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/contract/payment.contract.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/notification/service/notification.listener.ts
---

# Integrasi Frontend B2C — Reconcile Modal, Refund Drawer & Human-Centric Copywriting

Panduan ini menetapkan standar pengalaman pengguna (*UX*) dan integrasi API sisi pembeli (**B2C Storefront**) untuk dua komponen transparansi finansial utama di halaman `/account/orders` dan `/checkout/waiting`: **`MidtransReconcileModal`** (cek status pembayaran aktif) serta **`MidtransRefundDrawer`** (rincian pengembalian dana).

---

## 1. Standar Human-Centric Copywriting (Anti-Jargon Teknis)

Pembeli ritel mengalami kecemasan tinggi ketika uang sudah terpotong di rekening tetapi status pesanan masih menunggu, atau ketika pesanan dibatalkan. Seluruh teks antarmuka B2C **WAJIB** menggunakan bahasa Indonesia yang hangat, menenangkan, dan 100% bebas istilah teknis internal/developer.

| Istilah Dilarang di UI Pembeli | Alasan Pelarangan | Padanan Bahasa Manusiawi yang Disetujui |
|---|---|---|
| "Midtrans", "Gateway", "Snap", "Core API" | Nama vendor infrastruktur tidak relevan dan membingungkan pembeli awam | "pihak bank atau aplikasi pembayaran Anda" |
| "penerbit e-wallet", "acquiring bank", "issuer" | Jargon perbankan/fintech internal | "aplikasi pembayaran Anda" / "bank penerbit kartu" |
| "diverifikasi sistem", "webhook belum masuk", "reconcile" | Mengesankan sistem rapuh atau bermasalah secara teknis | "memastikan status transfer Anda ke pihak bank" |
| "settlement", "capture", "FDS challenge" | Kode status mesin yang menakutkan pembeli | "Pembayaran sudah kami terima" / "Sedang dalam pengecekan keamanan bank" |
| "Idempotency / Ledger / Reversal" | Istilah backend internal | "Pengembalian dana otomatis tanpa potongan biaya" |

---

## 2. Komponen `MidtransReconcileModal` (Active Payment Reconciliation)

Ketika pembeli sudah menyelesaikan transfer di M-Banking atau aplikasi E-Wallet namun status pesanan di `/checkout/waiting` atau `/account/orders` masih `PENDING`, pembeli menekan tombol **"Cek Status Pembayaran"**.

### 2.1 Kontrak Endpoint (`GET /api/v1/payments/:orderId/status`)

- **Auth**: `JwtAuthGuard` (Cookie `lrs_b2c_at` atau `Authorization: Bearer`). Backend memvalidasi kepemilikan `payment.userId === request.user.id` (kecuali admin dengan izin `payment:read`).
- **Perilaku Backend (`PaymentService.getPaymentStatus`)**:
  1. Jika status di PostgreSQL sudah `PAID` atau `REFUNDED`, backend langsung mengembalikan data dari database tanpa menghubungi Midtrans.
  2. Jika masih `UNPAID` / `PENDING` / `FAILED` / `EXPIRED`, backend melakukan *live inquiry* ke Midtrans (`GET /v2/:orderId/status`) secara gratis (Rp 0).
  3. Apabila Midtrans mengonfirmasi `settlement` atau `capture` (dengan `fraud_status` bukan `challenge`/`deny`) dan `gross_amount` cocok secara presisi `Decimal` (`< Rp 0,01`), backend memutakhirkan status menjadi `PAID`, menyimpan `PaymentLog`, serta memancarkan `payment.success` ke `OrderModule` dan `PaymentGateway`.

> [!WARNING] Implementation Note
> Apabila pembeli menekan **"Cek Status Pembayaran"** sebelum memilih kanal pembayaran apa pun di modal Snap, Midtrans API dapat mengembalikan error HTTP `404` (*Transaction doesn't exist*). Pada kode aktual `MidtransService.getTransactionStatus`, error dari pustaka `midtrans-client` belum dibungkus menjadi `AppException` terstruktur sehingga diteruskan sebagai error generik (`500`) oleh `GlobalExceptionFilter`. Oleh karena itu, `MidtransReconcileModal` **WAJIB** menangkap status non-2xx dan menampilkan pesan ramah (misalnya: *"Pembayaran Anda belum tercatat di pihak bank. Jika belum menyelesaikan transfer, silakan lanjutkan pembayaran."*) — jangan pernah menampilkan pesan mentah `ApiResponse` Midtrans ke layar pembeli.

### 2.2 Copywriting Resmi `MidtransReconcileModal`

- **Judul Modal**: `Memeriksa Status Pembayaran Anda`
- **Teks Loading**: `Mohon tunggu sebentar, kami sedang memastikan status transfer Anda ke pihak bank agar pesanan bisa langsung disiapkan penjual tanpa perlu kirim bukti transfer.`
- **Teks Saat Terkonfirmasi `PAID`**: `Pembayaran berhasil ditemukan! Pesanan Anda langsung diteruskan ke penjual untuk segera disiapkan.`
- **Teks Saat Masih `PENDING`**: `Transfer Anda belum terkonfirmasi oleh pihak bank. Jika baru saja mentransfer, tunggu 1–2 menit lalu coba periksa kembali.`

```tsx
// apps/storefront/src/components/orders/MidtransReconcileModal.tsx (Ringkasan Integrasi)
'use client';

import { useState } from 'react';

interface PaymentStatusResult {
  orderId: string;
  status: 'UNPAID' | 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';
  paidAt: string | null;
}

export function useActiveReconcile(apiBaseUrl: string) {
  const [state, setState] = useState<'idle' | 'loading' | 'paid' | 'pending' | 'error'>('idle');

  const checkStatus = async (orderId: string): Promise<PaymentStatusResult | null> => {
    setState('loading');
    try {
      const res = await fetch(`${apiBaseUrl}/api/v1/payments/${encodeURIComponent(orderId)}/status`, {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Client-App': 'b2c-storefront' },
      });

      if (!res.ok) {
        setState('error');
        return null;
      }

      const envelope = await res.json();
      const payment: PaymentStatusResult = envelope.data;
      setState(payment.status === 'PAID' ? 'paid' : 'pending');
      return payment;
    } catch {
      setState('error');
      return null;
    }
  };

  return { state, checkStatus };
}
```

---

## 3. Komponen `MidtransRefundDrawer` (Transparansi Pengembalian Dana)

Pembeli dapat membuka `MidtransRefundDrawer` dari kartu pesanan yang dibatalkan atau mengalami pengembalian dana di `/account/orders`. Data drawer dikirim secara terintegrasi dari `OrderModule` yang memanggil kontrak batch `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds(orderIds)` (tanpa *N+1 query*).

### 3.1 Kontrak Data `OrderPaymentRefundSummary`

Struktur objek berikut diverifikasi langsung dari `src/modules/payment/contract/payment.contract.ts` dan `PaymentAdminService.getPaymentsRefundSummaryByOrderIds`:

```ts
export interface OrderPaymentRefundSummary {
  orderId: string;
  paymentMethod: string;
  bankCode?: string | null;
  destinationLabel: string; // Contoh: "Saldo GoPay", "Saldo Akun Larisin (Asal: BCA)"
  estimatedSla: string;     // Contoh: "Beberapa menit (maksimal 24 jam)"
  paidAt?: string | null;   // ISO 8601 UTC
  paymentStatus: string;    // UNPAID | PENDING | PAID | FAILED | EXPIRED | REFUNDED
  refund?: {
    id: string;
    amount: number;
    status: 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED';
    transactionId?: string | null; // Nomor referensi pengembalian (copyable)
    reason?: string | null;
    processedAt?: string | null;   // ISO 8601 UTC
  } | null;
}
```

### 3.2 Pemetaan Tujuan Dana & Estimasi SLA (`resolveRefundDestinationMeta`)

Nilai `destinationLabel` dan `estimatedSla` pada payload berasal langsung dari fungsi deterministik `resolveRefundDestinationMeta(paymentMethod, bankCode)` di `src/modules/payment/utils/midtrans-metadata.util.ts`:

| Pola `paymentMethod` / `bankCode` | `destinationLabel` dari Backend | `estimatedSla` dari Backend |
|---|---|---|
| Mengandung `gopay` | `Saldo GoPay` | `Beberapa menit (maksimal 24 jam)` |
| Mengandung `qris` | `Saldo E-Wallet / QRIS Asal` | `Beberapa menit (maksimal 24 jam)` |
| Mengandung `shopee` | `Saldo ShopeePay` | `Beberapa menit (maksimal 24 jam)` |
| Mengandung `card` atau `credit` | `Limit Kartu Kredit / Debit Online` | `7–14 hari kerja (sesuai bank penerbit kartu)` |
| Mengandung `va`, `bank`, `echannel`, atau ada `bankCode` | `Saldo Akun Larisin (Asal: ${BANK})` | `Seketika (Rp 0 biaya, bisa ditarik ke rekening bank)` |
| Lainnya (fallback) | `Metode Pembayaran Awal` | `Instan s.d. 1x24 jam kerja` |

> [!WARNING] Implementation Note
> Tim frontend dan operasional wajib mengetahui tiga keterbatasan aktual di backend terkait alur refund ini:
>
> 1. **Belum Ada Tabel & UI Buyer Refund Wallet**: Meskipun `resolveRefundDestinationMeta` menampilkan label `Saldo Akun Larisin (Asal: BCA)` untuk pembayaran Virtual Account, **belum ada tabel `BuyerWallet` atau antarmuka penarikan saldo pembeli** pada skema Prisma mana pun di `larisin-monolith` (saat ini hanya tersedia `SellerWallet` untuk toko di `larisin_vendors`). Pengembalian dana VA saat ini baru tercatat pada tabel `Refund` (`status: 'PROCESSED'`) dan `PaymentLog` sehingga pencairan tunai ke rekening pembeli memerlukan tindak lanjut manual tim Finance/CS.
> 2. **Fallback Senyap Saat Midtrans Direct Refund Gagal**: Jika pemanggilan langsung `POST /v2/:transactionId/refund` untuk GoPay/QRIS/ShopeePay/Kartu Kredit melempar error, `PaymentRefundService.executeClosedLoopRefund` tetap menandai `Refund.status = 'PROCESSED'` di database dan hanya mencatat `directRefundSucceeded: false` di dalam `PaymentLog.rawData`. Pastikan tim CS memiliki akses memeriksa `PaymentLog` jika pembeli melapor dana belum masuk melewati SLA.
> 3. **Payload Event `payment.refund_processed` Belum Memuat `userId` & `customerEmail`**: `PaymentRefundService` memancarkan `payment.refund_processed` tanpa field `userId` dan `customerEmail`, padahal `NotificationListener.handlePaymentRefundProcessed` membutuhkan keduanya untuk mengirim email/notifikasi in-app. Akibatnya, pemberitahuan email refund otomatis dapat terlewati sehingga transparansi langsung di `MidtransRefundDrawer` menjadi krusial.

### 3.3 Anatomi UI `MidtransRefundDrawer`

Susun isi drawer dengan lima blok berurutan berikut agar konsisten dengan standar transparansi 2026:

1. **Header Menenangkan**:
   - Judul: `Rincian Pengembalian Dana`
   - Subjudul: `Uang Anda kembali 100% utuh & aman`
2. **Kartu Highlight Nominal & Badge Status**:
   - Jika `refund.status === 'PROCESSED'`: Badge `✓ Dana Sudah Dikembalikan` dengan teks: *"Dana sejumlah **Rp X** telah dikembalikan penuh tanpa potongan biaya ke **[destinationLabel]**. Silakan periksa saldo atau mutasi akun Anda."*
   - Jika `refund.status === 'PENDING'`: Badge `⏳ Sedang Diproses` dengan teks: *"Pengembalian dana sejumlah **Rp X** sedang diproses secara otomatis ke **[destinationLabel]** tanpa potongan biaya."*
3. **Rincian Perhitungan Dana (100% Sinkron Database)**:
   - Harga Produk: `subtotal`
   - Ongkos Kirim: `+ shippingCost` *(Dikembalikan utuh karena pesanan belum dikirim)*
   - Diskon Voucher Promo: `- discountAmount` *(Kupon promo dipulihkan sesuai ketentuan)*
   - Biaya Potongan Admin: `Rp 0 (Bebas Biaya)`
   - **Total Uang Dikembalikan**: `subtotal + shippingCost - discountAmount` (harus konsisten dengan `refund.amount`)
4. **Bukti Transaksi Resmi (Copyable & Format WIB)**:
   - **No. Pesanan**: `summary.orderId` + tombol salin (*Copy to Clipboard*).
   - **No. Referensi Pengembalian**: `summary.refund.transactionId` + tombol salin.
   - **Waktu Pembayaran & Waktu Pemrosesan**: Dikonversi dari ISO 8601 UTC ke **WIB (`Asia/Jakarta`)** hingga ketepatan menit/detik.
5. **Tahapan Pengembalian (3 Langkah Bebas Jargon) & Tabel Perkiraan Waktu**:
   - Langkah 1: *Pesanan Resmi Dibatalkan* — Pesanan dibatalkan dan pengembalian uang langsung diproses secara otomatis.
   - Langkah 2: *Pengembalian Uang Diproses* — Larisin meneruskan pengembalian uang ke pihak bank atau aplikasi pembayaran yang Anda gunakan.
   - Langkah 3: *Uang Masuk ke Akun Anda* — Selesai! Uang sudah kembali dan siap Anda gunakan.

### 3.4 Helper Format Waktu WIB & Perhitungan Breakdown (Siap Pakai)

```ts
// apps/storefront/src/utils/refundFormatters.ts
export function formatTimestampWib(isoUtc?: string | null): string {
  if (!isoUtc) return '-';
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '-';

  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);

  return `${formatted} WIB`;
}

export function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export interface RefundBreakdownInput {
  subtotal: number;
  shippingCost: number;
  discountAmount: number;
  refundAmount?: number | null;
}

export function computeRefundBreakdown(input: RefundBreakdownInput) {
  const computedNet = Math.max(0, input.subtotal + input.shippingCost - input.discountAmount);
  return {
    subtotal: input.subtotal,
    shippingCost: input.shippingCost,
    discountAmount: input.discountAmount,
    adminFee: 0,
    totalRefunded: input.refundAmount ?? computedNet,
  };
}
```

---

## 4. Referensi Terkait

- Panduan B2C Midtrans Snap & WebSocket: [b2c-midtrans-snap-and-websocket-ux.md](./b2c-midtrans-snap-and-websocket-ux.md)
- Panduan Admin Payments & Refunds Drawer: [admin-payments-and-refunds-drawers-ui.md](./admin-payments-and-refunds-drawers-ui.md)
- Keputusan Arsitektur Closed-Loop Refund & 2-Phase Lock: [ADR-0004](../90-decisions/ADR-0004-closed-loop-refund-and-two-phase-locking.md)
