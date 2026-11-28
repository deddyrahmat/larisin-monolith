---
title: "Record Histori: Perbaikan Rute Mati Admin Pembayaran & Implementasi 640px Verification Drawers"
module: payment-module
doc_type: history
status: resolved
owner: "@team-payment"
incident_date: 2026-10-12
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/dto/admin-payment-query.dto.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/payment.module.ts
supersedes:
  - docs/payment-module/fix-filter-payment.md
---

# Record Histori: Perbaikan Rute Mati Admin Pembayaran & Implementasi 640 px Verification Drawers

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Audit & Implementasi**: Oktober 2026
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Audit antara backend `larisin-monolith` dan microfrontend B2B `remote-admin` menemukan bahwa menu sidebar **Pembayaran** (`/payments` dan `/payments/refunds`) berujung pada rute mati (*dead navigation*) yang melempar admin kembali ke `/dashboard`, serta tidak adanya controller admin platform-wide di backend. Perbaikan ini menghadirkan `AdminPaymentController` beserta 5 endpoint finansial ber-RBAC dan antarmuka operasional `PaymentsPage`, `RefundsPage`, `ReconcileDrawer` (640 px), dan `RefundDrawer` (640 px).

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Tiga kesenjangan kritis teridentifikasi dalam audit (`docs/payment-module/fix-filter-payment.md`):

1. **Dead Navigation di `remote-admin`**: Item menu `/payments` dan `/payments/refunds` sudah tampil di sidebar admin, namun belum terdaftar di router aplikasi dan komponen halamannya (`PaymentsPage.tsx`, `RefundsPage.tsx`) belum tersedia sehingga pengguna dialihkan paksa ke `/dashboard`.
2. **Ketiadaan Endpoint Audit Platform-Wide di Backend**: Endpoint `GET /api/v1/payments` hanya mengembalikan transaksi milik `request.user.id` (pembeli), tanpa dukungan pencarian global (`orderId`, `transactionId`, `vaNumber`, `userId`), filter multi-kolom, rentang tanggal, sorting dinamis, maupun KPI ringkasan finansial (`totalGmv`, `totalRefundAmount`).
3. **Ketiadaan Guardrail Rekonsiliasi & Closed-Loop Refund**: Tim Finance tidak memiliki alat terverifikasi untuk mencocokkan status bank secara langsung (*live inquiry*) terhadap transaksi `PENDING` yang webhook-nya tertunda, maupun alur pengembalian dana terproteksi yang mencegah pengalihan rekening dan *over-refund*.

---

## 3. Solusi yang Diterapkan

### 3.1 Lapisan Backend (`larisin-monolith`)

1. **Controller Admin Terdedikasi (`AdminPaymentController`)**:
   - `GET /api/v1/admin/payments` (`payment:read`): Server-side pagination (`page`, `limit` 1..100), search lintas 4 kolom, filter `status`, `paymentMethod`, `startDate`/`endDate`, dynamic sorting (`ADMIN_PAYMENT_SORT_FIELDS`), log terbatas 5 terbaru per baris, dan top-level `summary` KPI.
   - `GET /api/v1/admin/payments/:orderId/inquire` (`payment:read`): *Live gateway probe* Midtrans `GET /v2/:orderId/status` (Rp 0) mengembalikan komparasi `internalPayment`, `gatewayStatus`, dan `matchStatus` (`amountMatch`, `isSettlement`, `fraudChallenge`, `canReconcile`, `recommendedAction`).
   - `POST /api/v1/admin/payments/:orderId/reconcile` (`payment:refund`): Verifikasi ulang *Zero-Trust* ke Midtrans sebelum memutakhirkan status `PAID`, menolak FDS `challenge` atau selisih nominal, mewajibkan `notes` minimal 5 karakter (`ReconcilePaymentDto`), menyimpan `PaymentLog` (`reconciled_by_admin`), dan memancarkan `payment.success`.
   - `GET /api/v1/admin/payments/refunds` (`payment:read`): Daftar riwayat refund terpaginasi + top-level `summary` (`totalRefundAmount`, hitungan per `RefundStatus`).
   - `POST /api/v1/admin/payments/refunds` (`payment:refund`): Menjalankan `PaymentRefundService.processRefundForAdmin` dengan validasi `CreateAdminRefundDto` (`amount >= 1000`, `reasonCategory`, `reasonDetails >= 5` karakter) dan penguncian 2-fase `FOR UPDATE`.
2. **Daftarkan ke `PaymentModule`**: `AdminPaymentController` didaftarkan pada array `controllers`, sementara logika pelaporan dan inquiry dipisahkan ke `PaymentAdminService`.

### 3.2 Lapisan Frontend (`remote-admin`)

1. **Rute & Halaman Aktif**: Mendaftarkan `/payments` (`PaymentsPage.tsx`) dan `/payments/refunds` (`RefundsPage.tsx`) menggunakan `<DataTable>` server-side, *debounced search* 300 ms, `refetchInterval: false` (*Zero Background Polling*), dan ekspor CSV.
2. **Sliding Drawer 640 px**:
   - **`ReconcileDrawer`**: Komparasi side-by-side DB vs Midtrans, checklist verifikasi, catatan audit wajib, serta penguncian tombol otomatis saat `canReconcile === false` (termasuk FDS `challenge`).
   - **`RefundDrawer`**: *Target Lock Banner* tanpa kolom input rekening bebas, kalkulator batas sisa refund otomatis, dropdown `reasonCategory`, dan *confirmation barrier* mengetik `"KONFIRMASI REFUND"`.

> [!WARNING] Implementation Note
> Beberapa item penyempurnaan dari implementasi aktual masih dicatat sebagai *technical debt* terbuka: (1) `summary` KPI pada kedua endpoint list admin bersifat global (*unfiltered*) alih-alih mengikuti filter aktif; (2) `AdminPaymentQueryDto.status` dan `AdminRefundQueryDto.status` belum memasang dekorator `@IsIn(...)`; dan (3) panjang minimum `ReconcilePaymentDto.notes` di kode berjalan adalah 5 karakter (bukan 10 karakter seperti draf awal).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Panduan UI Admin Payments & Drawers: [../60-frontend-integration/admin-payments-and-refunds-drawers-ui.md](../60-frontend-integration/admin-payments-and-refunds-drawers-ui.md)
- Referensi API Admin Payments & Refunds: [../30-api-reference/admin-payments-and-refunds.md](../30-api-reference/admin-payments-and-refunds.md)
- Alur Closed-Loop Refund & Cost Allocation: [../20-business-flows/closed-loop-refund-and-cost-allocation.md](../20-business-flows/closed-loop-refund-and-cost-allocation.md)
- Keputusan Arsitektur Closed-Loop Refund: [../90-decisions/ADR-0004-closed-loop-refund-and-two-phase-locking.md](../90-decisions/ADR-0004-closed-loop-refund-and-two-phase-locking.md)
