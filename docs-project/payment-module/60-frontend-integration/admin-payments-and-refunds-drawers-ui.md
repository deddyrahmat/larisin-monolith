---
title: Integrasi Frontend B2B Admin — Tabel Pembayaran, ReconcileDrawer & RefundDrawer
module: payment-module
doc_type: how-to
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/dto/admin-payment-query.dto.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/core/guards/permissions.guard.ts
---

# Integrasi Frontend B2B Admin — Tabel Pembayaran, ReconcileDrawer & RefundDrawer

Panduan ini mendokumentasikan kontrak API dan standar antarmuka operasional **Admin Finance** pada aplikasi microfrontend `remote-admin` untuk dua halaman utama: **`/payments`** (daftar transaksi & rekonsiliasi) dan **`/payments/refunds`** (riwayat & eksekusi pengembalian dana).

---

## 1. Peta Endpoint Admin & Prasyarat RBAC

Seluruh endpoint di bawah dilindungi oleh `JwtAuthGuard` + `PermissionsGuard` pada `AdminPaymentController` (`@Controller('admin/payments')`), dan wajib dipanggil menggunakan sesi portal B2B (`X-Client-App: b2b-portal` + cookie `lrs_b2b_at` atau `__Host-lrs_b2b_at` di produksi).

| Method & Endpoint | Permission Wajib | Tujuan di `remote-admin` |
|---|---|---|
| `GET /api/v1/admin/payments` | `payment:read` | Memuat `<DataTable>` transaksi + KPI `summary` |
| `GET /api/v1/admin/payments/:orderId/inquire` | `payment:read` | *Live gateway probe* Midtrans (Rp 0) di `ReconcileDrawer` |
| `POST /api/v1/admin/payments/:orderId/reconcile` | `payment:refund` | Sinkronisasi status `PAID` dengan catatan audit wajib |
| `GET /api/v1/admin/payments/refunds` | `payment:read` | Memuat `<DataTable>` riwayat refund + KPI `summary` |
| `POST /api/v1/admin/payments/refunds` | `payment:refund` | Eksekusi *Closed-Loop Refund* dari `RefundDrawer` |

> [!WARNING] Implementation Note
> Perhatikan dua catatan RBAC aktual di backend saat membangun *permission gating* tombol UI di `remote-admin`:
>
> 1. Endpoint `POST /api/v1/admin/payments/:orderId/reconcile` saat ini mensyaratkan `@RequirePermissions({ action: 'payment:refund' })` (bukan permission terpisah seperti `order:mark_paid` atau `payment:reconcile`). Sembunyikan atau nonaktifkan tombol eksekusi rekonsiliasi jika admin tidak memiliki `payment:refund` (atau bukan `Super Admin`).
> 2. Pengecekan helper `payment:manage` pada `PaymentController.canReadAllPayments` tidak ada dalam daftar *seed* `seed-user.ts`, sehingga di lingkungan standar hanya `Super Admin` dan role yang diberi `payment:read` / `payment:refund` yang memperoleh akses penuh.

---

## 2. `<DataTable>` Server-Side Pagination, Search, Sort & KPI Cards

### 2.1 Halaman `/payments` (`GET /api/v1/admin/payments`)

Query parameter yang didukung oleh `AdminPaymentQueryDto`:

| Parameter | Tipe & Batas | Default | Catatan Perilaku Backend |
|---|---|---|---|
| `page` | Integer ≥ 1 | `1` | Halaman aktif (berbasis 1) |
| `limit` | Integer 1..100 | `20` | Jumlah baris per halaman |
| `search` | String (maks 100 karakter) | — | Pencarian *case-insensitive* pada `orderId`, `transactionId`, `vaNumber`, dan `userId`. Gunakan *debounce* 300 ms di UI. |
| `status` | `ALL` \| `UNPAID` \| `PENDING` \| `PAID` \| `FAILED` \| `EXPIRED` \| `REFUNDED` | `ALL` | Filter tepat ke enum `PaymentStatus` |
| `paymentMethod` | String (`ALL` atau kode metode) | `ALL` | Pencocokan persis ke `Payment.paymentMethod` |
| `startDate` / `endDate` | ISO Date string (`YYYY-MM-DD`) | — | Filter rentang `createdAt` (`endDate` otomatis disetel hingga `23:59:59.999`) |
| `sortBy` | `createdAt` \| `updatedAt` \| `paidAt` \| `amount` \| `status` \| `paymentMethod` | `createdAt` | Divalidasi ketat via `@IsIn(ADMIN_PAYMENT_SORT_FIELDS)` |
| `sortOrder` | `asc` \| `desc` | `desc` | Arah pengurutan |

**Struktur Respons (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cm2xpay000001",
      "orderId": "cm2xordparent001",
      "userId": "usr_buyer_001",
      "amount": 350000,
      "paymentMethod": "bca_va",
      "status": "PENDING",
      "transactionId": "mid-tx-998877",
      "vaNumber": "700120001234567",
      "bankCode": "bca",
      "expiresAt": "2026-11-25T07:45:00.000Z",
      "paidAt": null,
      "createdAt": "2026-11-24T07:45:00.000Z",
      "logs": []
    }
  ],
  "summary": {
    "totalGmv": 125450000,
    "paidCount": 310,
    "pendingCount": 14,
    "failedCount": 8,
    "expiredCount": 21,
    "refundedCount": 5,
    "totalCount": 358
  },
  "error": null,
  "meta": {
    "total": 14,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "hasNext": false,
    "hasPrev": false,
    "timestamp": "2026-11-24T08:00:00.000Z",
    "path": "/api/v1/admin/payments?status=PENDING",
    "requestId": "req-admin-01",
    "durationMs": 19
  }
}
```

### 2.2 Halaman `/payments/refunds` (`GET /api/v1/admin/payments/refunds`)

Query parameter yang didukung oleh `AdminRefundQueryDto`:

- `page` (default `1`), `limit` (1..100, default `20`).
- `search` (maks 100 karakter): mencari di `id`, `paymentId`, `reason`, dan `transactionId`.
- `status`: `ALL` | `PENDING` | `APPROVED` | `PROCESSED` | `REJECTED` | `FAILED`.
- `startDate`, `endDate`: rentang `createdAt`.
- `sortBy`: `createdAt` | `updatedAt` | `amount` | `status` (default `createdAt`), `sortOrder`: `asc` | `desc` (default `desc`).
- Top-level `summary`: `{ totalRefundAmount, processedCount, pendingCount, approvedCount, rejectedCount, failedCount, totalCount }`.

> [!WARNING] Implementation Note
> Dua perilaku aktual backend yang wajib diperhatikan tim frontend `remote-admin`:
>
> 1. **KPI `summary` Bersifat Global (*Unfiltered*)**: Pada `PaymentAdminService.getAllPaymentsForAdmin` dan `getAllRefundsForAdmin`, query agregasi untuk `summary` **tidak menerapkan klausa `where`** dari filter `search`, `status`, `paymentMethod`, maupun `startDate`/`endDate`. Tampilkan label yang jelas pada kartu KPI (misalnya *"Total GMV Seluruh Waktu"* / *"Total Refund Platform"*) agar admin tidak salah mengira angka KPI mengikuti filter tanggal aktif.
> 2. **Tidak Ada `@IsIn(...)` pada Field `status`**: Baik `AdminPaymentQueryDto.status` maupun `AdminRefundQueryDto.status` hanya memakai `@IsString()`. Jika nilai status di luar enum Prisma terkirim (misalnya dari query URL manual), Prisma akan melempar runtime error (`500`). Frontend wajib memvalidasi nilai `status` terhadap konstanta `ADMIN_PAYMENT_STATUSES` / `ADMIN_REFUND_STATUSES` sebelum memanggil API.

---

## 3. Panel `ReconcileDrawer` (Lebar 640 px — Side-by-Side Verification)

Untuk transaksi berstatus `PENDING`, `EXPIRED`, atau `FAILED` yang diklaim pembeli sudah ditransfer, admin membuka **Right-Side Sliding Drawer selebar `640px`** (*dilarang menggunakan pop-up modal sempit*).

### 3.1 Alur Interaksi `ReconcileDrawer`

```mermaid
flowchart TD
    Open["Admin klik Periksa Gateway"] --> Inquire["GET /api/v1/admin/payments/:orderId/inquire"]
    Inquire --> Render["Tampilkan Komparasi Side-by-Side (DB Lokal vs Midtrans Live)"]
    Render --> CheckCan{"matchStatus.canReconcile === true?"}
    CheckCan -- "Tidak (fraudChallenge=true)" --> LockFds["Kunci Tombol + Alert: Tinjau FDS Challenge di Midtrans Dashboard"]
    CheckCan -- "Tidak (amountMatch=false / Belum Settlement)" --> LockWait["Kunci Tombol + Alert: Nominal Tidak Cocok / Dana Belum Masuk"]
    CheckCan -- "Ya (SETTLE_AS_PAID)" --> Form["Admin isi notes >= 5 karakter & centang verifikasi"]
    Form --> Submit["POST /api/v1/admin/payments/:orderId/reconcile"]
    Submit --> Refresh["Invalidate query admin-payments & tutup Drawer"]
```

### 3.2 Struktur Respons `GET /api/v1/admin/payments/:orderId/inquire`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "internalPayment": {
      "id": "cm2xpay000001",
      "orderId": "cm2xordparent001",
      "amount": 350000,
      "status": "PENDING",
      "paymentMethod": "bca_va",
      "vaNumber": "700120001234567",
      "logs": []
    },
    "gatewayStatus": {
      "transaction_status": "settlement",
      "fraud_status": "accept",
      "gross_amount": "350000.00",
      "payment_type": "bank_transfer",
      "settlement_time": "2026-11-24 14:46:12"
    },
    "matchStatus": {
      "amountMatch": true,
      "isSettlement": true,
      "fraudChallenge": false,
      "canReconcile": true,
      "recommendedAction": "SETTLE_AS_PAID"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:05:00.000Z",
    "path": "/api/v1/admin/payments/cm2xordparent001/inquire",
    "requestId": "req-inq-01",
    "durationMs": 284
  }
}
```

### 3.3 Matriks Penguncian Tombol Berdasarkan `recommendedAction`

| `matchStatus.recommendedAction` | Status Tombol Sinkronisasi | Banner Peringatan Wajib di Drawer |
|---|:---:|---|
| `SETTLE_AS_PAID` | Aktif jika `notes.trim().length >= 5` dan checkbox tercentang | Banner hijau: *"Dana terkonfirmasi lunas di bank dengan nominal identik."* |
| `ALREADY_PAID` | **Disabled** | Banner biru: *"Transaksi ini sudah berstatus PAID di database."* |
| `REVIEW_FDS_CHALLENGE` | **Disabled** | Banner oranye/merah: *"Transaksi ditahan oleh Midtrans FDS (`fraud_status: challenge`). Setujui terlebih dahulu di Midtrans Dashboard sebelum rekonsiliasi."* |
| `WAIT_OR_INVESTIGATE` | **Disabled** | Banner merah/abu: *"Dana belum terkonfirmasi settlement atau nominal di bank tidak cocok dengan tagihan sistem."* |

Catatan: `ReconcilePaymentDto` memvalidasi `notes` minimal **5 karakter** (`@MinLength(5)`). Saat submit, backend kembali memverifikasi status Midtrans secara independen (*Zero-Trust Inquirer*), tidak pernah mempercayai hasil inquiry sebelumnya dari browser.

---

## 4. Panel `RefundDrawer` (Lebar 640 px — Closed-Loop & Confirmation Barrier)

`RefundDrawer` dibuka dari baris transaksi berstatus `PAID` (atau `REFUNDED` yang masih memiliki sisa kuota *partial refund*).

### 4.1 Guardrail UI Wajib di `RefundDrawer`

1. **Target Lock Banner (Zero Free-Form Bank Input)**:
   - Tampilkan banner terkunci yang menjelaskan tujuan pengembalian dana sesuai metode transaksi asal (misalnya `GoPay`, `QRIS`, `ShopeePay`, `Limit Kartu Kredit`, atau `Virtual Account`).
   - **DILARANG** menyediakan kolom input nomor rekening bank tujuan atau nama pemilik rekening agar admin tidak dapat mengalihkan dana refund ke rekening pribadi (*internal fraud prevention*).
2. **Kalkulator Batas Maksimum Refund**:
   - Hitung batas maksimum secara dinamis: `maxRefundable = Math.max(0, payment.amount - totalPreviouslyRefunded)` (mencakup refund berstatus `PENDING`, `APPROVED`, dan `PROCESSED`).
   - Validasi input angka: `1000 <= amount <= maxRefundable` (selaras dengan `@Min(1000)` pada `CreateAdminRefundDto` dan pengecekan `Decimal` di bawah PostgreSQL `FOR UPDATE` lock pada `PaymentRefundService`).
3. **Dropdown `reasonCategory` Terstandarisasi**:
   - `SELLER_OUT_OF_STOCK` — Stok Habis / Penjual Gagal Memenuhi Pesanan
   - `SELLER_REJECTED` — Pesanan Ditolak Penjual
   - `BUYER_CANCEL_PRE_FULFILLMENT` — Pembatalan Pembeli Sebelum Diproses
   - `DISPUTE_DEFECTIVE_ITEM` — Sengketa Barang Cacat / Salah Kirim
   - `OVERPAYMENT` — Kelebihan Pembayaran / Duplikasi Tagihan
4. **Input `reasonDetails` Wajib**: Minimal **5 karakter** (`@MinLength(5)`), sertakan nomor tiket CS bila relevan.
5. **Confirmation Barrier (`"KONFIRMASI REFUND"`)**:
   - Tombol submit wajib tetap `disabled` hingga admin mengetikkan frasa persis **`KONFIRMASI REFUND`** (pencocokan persis tanpa spasi berlebih).

### 4.2 Payload Request `POST /api/v1/admin/payments/refunds`

```json
{
  "paymentId": "cm2xpay000001",
  "amount": 150000,
  "reasonCategory": "DISPUTE_DEFECTIVE_ITEM",
  "reasonDetails": "Tiket CS #8821 - Komplain layar bergaris disetujui resolusi"
}
```

Backend akan menggabungkan alasan menjadi `"[DISPUTE_DEFECTIVE_ITEM] Tiket CS #8821 - Komplain layar bergaris disetujui resolusi"`, menjalankan reservasi 2-fase dengan row lock `FOR UPDATE`, mencoba *Midtrans Direct Refund* jika kanal mendukung (`credit_card`, `gopay`, `qris`, `shopeepay`), mencatat `PaymentLog` (`status: 'refund_processed_by_admin'`), dan mengembalikan record `Refund` yang telah difinalisasi.

> [!WARNING] Implementation Note
> Menerima response `201 Created` dengan `data.status: "PROCESSED"` dari `POST /api/v1/admin/payments/refunds` **tidak menjamin** Midtrans Direct Refund berhasil mengeksekusi pembalikan dana di gateway. Jika panggilan HTTP Midtrans gagal di Fase 2, backend tetap menandai refund sebagai `PROCESSED` tanpa retry cron (`0 @Cron`), sehingga tim Finance/Ops wajib memeriksa `PaymentLog.rawData.directRefundSucceeded` (lihat **Runbook C** di [Privasi Data & Runbook Operasional](../40-security/data-privacy-and-operations.md)). Selain itu, untuk refund Virtual Account / transfer bank, belum ada tabel *Buyer Refund Wallet* di Prisma — pencatatan masih sebatas record `Refund` berstatus `PROCESSED` dan penyelesaian manual oleh tim Finance.

---

## 5. Kebijakan Zero Background Polling & Ekspor CSV Aman

### 5.1 Zero Background Polling (`refetchInterval: false`)

Seluruh query TanStack Query di halaman `/payments` dan `/payments/refunds` **WAJIB** menonaktifkan polling otomatis agar tidak membebani pool database `larisin_payments` (`DB_POOL_MAX_PAYMENT=3`) maupun kuota API Midtrans:

```ts
// apps/remote-admin/src/pages/payments/hooks/useAdminPayments.ts
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

export function useAdminPaymentsQuery(params: Record<string, string | number | undefined>) {
  return useQuery({
    queryKey: ['admin-payments', params],
    queryFn: () => fetchAdminPayments(params),
    refetchInterval: false,          // WAJIB: Zero background polling
    refetchOnWindowFocus: false,     // Hindari burst query saat admin berpindah tab
    staleTime: 30_000,
  });
}

export function useAdminReconcileMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, notes }: { orderId: string; notes: string }) =>
      postReconcilePayment(orderId, notes),
    onSuccess: () => {
      // Segarkan tabel hanya secara on-demand pasca-mutasi
      queryClient.invalidateQueries({ queryKey: ['admin-payments'] });
    },
  });
}
```

### 5.2 Ekspor CSV dengan Sanitasi Formula Injection

Backend tidak menyediakan endpoint khusus ekspor CSV; ekspor dilakukan di sisi klien dari data tabel dengan perlindungan *CSV Formula Injection* (menetralkan awalan `=`, `+`, `-`, `@` agar tidak dieksekusi Excel):

```ts
// apps/remote-admin/src/utils/csvExport.ts
function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadCsvFile(
  filename: string,
  headers: string[],
  rows: Array<Array<unknown>>,
): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  // Sertakan UTF-8 BOM (\uFEFF) agar Excel Indonesia membaca karakter UTF-8 dengan benar
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
```

---

## 6. Referensi Terkait

- Riwayat Pembuatan Admin Payments & Refunds Drawers: [2026-admin-payments-and-refunds-drawers.md](../99-history/2026-admin-payments-and-refunds-drawers.md)
- Riwayat Audit & Hardening RBAC Payment: [2026-payment-rbac-audit-and-hardening.md](../99-history/2026-payment-rbac-audit-and-hardening.md)
- Keputusan Arsitektur Closed-Loop Refund & 2-Phase Lock: [ADR-0004](../90-decisions/ADR-0004-closed-loop-refund-and-two-phase-locking.md)
- Keputusan Arsitektur Facade + SRP Payment Services: [ADR-0002](../90-decisions/ADR-0002-facade-and-srp-payment-services.md)
