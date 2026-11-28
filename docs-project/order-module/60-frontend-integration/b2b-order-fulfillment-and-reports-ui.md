---
title: Integrasi Frontend B2B — Pemenuhan Pesanan Vendor, Mediasi Admin & Laporan Keuangan
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/controller/admin.report.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/order/dto/dispute.dto.ts
---

# Integrasi Frontend B2B — Pemenuhan Pesanan Vendor, Mediasi Admin & Laporan Keuangan

Panduan ini menjadi acuan integrasi bagi aplikasi microfrontend B2B **`remote-vendor`** (Portal Penjual) dan **`remote-admin`** (Portal Admin & Keuangan) terhadap endpoint pemenuhan pesanan, mediasi sengketa, dasbor finansial, laporan audit 3-tab, serta ekspor biner XLSX/CSV.

---

## 1. Portal Vendor (`remote-vendor`): Pesanan Masuk & Live Badge

### 1.1 `<DataTable>` Server-Side Pagination, Deep Search & Sorting

Halaman `OrdersPage.tsx` di `remote-vendor` wajib terhubung secara server-controlled ke `GET /api/v1/shops/:shopId/orders` (`ShopOrdersQueryDto`):

- **Parameter query yang didukung**: `page`, `limit` (maks `100`), `status` (comma-separated, mis. `PAID,PROCESSING,PACKED`), `search`, `startDate`, `endDate`, `sortBy` (`id | createdAt | totalAmount | status`), `sortOrder` (`asc | desc`).
- **Cakupan Deep Search Backend**: `SubOrder.id`, `parentOrderId`, `trackingNumber`, `parentOrder.customerName`, `parentOrder.customerEmail`, dan `SubOrderItem.productName`.
- **Live Red Badge `needsAction`**: Panggil `GET /api/v1/shops/:shopId/orders/summary` (tanpa auto-polling; revalidasi via `queryClient.invalidateQueries` setelah setiap mutasi status).

```tsx
// apps/remote-vendor/src/pages/orders/OrdersPage.tsx
const { data: summary } = useQuery({
  queryKey: ['vendor-orders-summary', shopId],
  queryFn: () => vendorOrderService.getOrderSummary(shopId),
  refetchInterval: false, // Zero background polling
});

const tabItems = [
  { key: 'ALL', label: `Semua (${totalAll})` },
  { key: 'PENDING', label: `Menunggu Bayar (${summary?.byStatus?.PENDING ?? 0})` },
  {
    key: 'PAID',
    label: (
      <span>
        Perlu Diproses{' '}
        {(summary?.needsAction ?? 0) > 0 && (
          <Badge count={summary?.needsAction} style={{ backgroundColor: '#ff4d4f' }} />
        )}
      </span>
    ),
  },
  { key: 'SHIPPED', label: `Dikirim (${summary?.byStatus?.SHIPPED ?? 0})` },
  {
    key: 'COMPLETED',
    label: `Selesai (${(summary?.byStatus?.DELIVERED ?? 0) + (summary?.byStatus?.COMPLETED ?? 0)})`,
  },
  { key: 'CANCELLED', label: `Dibatalkan (${summary?.byStatus?.CANCELLED ?? 0})` },
];
```

### 1.2 Aksi Pemenuhan Granular (`PROCESSING` → `PACKED` → `SHIPPED`)

Endpoint pembaruan status pesanan vendor adalah `PUT /api/v1/orders/suborder/:id/status` (membutuhkan permission `order:process` untuk `PROCESSING`/`PACKED`, dan `order:ship` untuk `SHIPPED`):

| Transisi UI | Payload Request | Permission Wajib | Validasi Backend |
|---|---|---|---|
| **Terima & Proses Pesanan** | `{ "status": "PROCESSING" }` | `order:process` | Mengubah status dari `PAID` ke `PROCESSING`. |
| **Tandai Telah Dikemas** | `{ "status": "PACKED" }` | `order:process` | Tersimpan asli sebagai `PACKED` di PostgreSQL (menjadi batas *cancel request* 24 jam). |
| **Input Resi & Kirim** | `{ "status": "SHIPPED", "trackingNumber": "JP99281726" }` | `order:ship` | `trackingNumber` wajib diisi; memancarkan event `suborder.shipped` ke notifikasi & WebSocket pembeli. |
| **Batalkan Pesanan (Penjual)** | `POST /api/v1/orders/suborder/:id/vendor-cancel` `{ "reason": "Stok rusak" }` | `order:cancel` | Hanya untuk status sebelum `SHIPPED`; memicu *Closed-Loop Refund* jika sudah lunas. |

Vendor **dilarang** menampilkan opsi untuk memindahkan pesanan ke `DELIVERED` atau `COMPLETED` — backend akan menolak dengan `400 Bad Request`.

### 1.3 Respons Komplain Retur oleh Penjual

Jika `subOrder.dispute?.status === 'PENDING_SELLER_REVIEW'`, tampilkan panel respons SLA 3×24 jam yang memanggil `POST /api/v1/orders/suborder/:id/dispute/respond` (`RespondSubOrderDisputeDto`):

- `action: 'ACCEPT_REFUND'` (atau `'ACCEPT'`): Setujui pengembalian dana langsung → status `RETURNED` + refund otomatis.
- `action: 'ACCEPT_RETURN_GOODS'`: Minta pembeli kirim balik barang dulu → status `RETURN_APPROVED` (`SELLER_APPROVED`).
- `action: 'REJECT'`: Tolak disertai `rejectReason` & `counterProofUrls` → eskalasi otomatis ke `DISPUTE_IN_MEDIATION`.
- Setelah pembeli mengirim resi balik (`BUYER_SHIPPED_BACK`), tampilkan tombol **"Konfirmasi Barang Retur Diterima"** → `POST /api/v1/orders/suborder/:id/dispute/confirm-receipt`.

> [!WARNING] Implementation Note
> Endpoint `PUT /api/v1/orders/suborder/:id/status` dan `POST /api/v1/orders/suborder/:id/vendor-cancel` belum menggunakan class-validator DTO (masih `@Body('status')` / `@Body('reason')`). Selain itu, `respondSubOrderDispute` dan `confirmSubOrderReturnReceived` di `ParentOrderService` mengecek `subOrder.shopId === user?.shopId`, berbeda dengan `updateSubOrderStatus` yang mengecek `tenant_permissions[shopId]` + `USER_CONTRACT`. Jika akun staf multi-toko tidak memiliki `user.shopId` datar di payload JWT, endpoint dispute vendor dapat mengembalikan `403 Forbidden` sampai patch RBAC dispute diselesaikan.

---

## 2. Vendor Dashboard & Revenue-Masking Awareness

Endpoint `GET /api/v1/shops/:shopId/dashboard/stats` hanya mewajibkan permission `order:read` agar staf operasional (misalnya *Staff Packing* atau *Admin Gudang*) tetap dapat membuka halaman dasbor untuk melihat jumlah pesanan masuk.

Namun, `VendorDashboardController.getVendorDashboardStats` melakukan **server-side revenue masking** apabila aktor **bukan owner** dan tidak memiliki `report:read` pada `actor.tenantPermissions[shopId]`:

```json
{
  "todayRevenue": 0,
  "todayGrossRevenue": 0,
  "totalRevenue": 0,
  "grossRevenue": 0,
  "totalAdminFee": 0,
  "escrowRevenue": 0
}
```

**Kontrak UI `remote-vendor`**:

1. Periksa kemampuan staf menggunakan helper RBAC frontend (`hasShopPermission(shopId, 'report:read')`).
2. Jika `false`, **sembunyikan kartu nominal omzet/saldo** atau tampilkan placeholder terkunci (*"Akses Laporan Keuangan Diperlukan"*), serta **jangan** memanggil endpoint `sales-chart` maupun `reports/top-products` (karena keduanya memblokir dengan `403 Forbidden` untuk staf tanpa `report:read`).
3. Pada rincian pesanan (`SubOrderResponseDto`), pisahkan secara visual **"Rincian Pembayaran Pembeli"** (`buyerPaidAmount`, `discountAmount`, `voucherCode`) dari **"Estimasi Saldo Masuk Toko"** (`netPayoutAmount = subtotal + shippingCost - adminFeeAmount`) dan sertakan tooltip bahwa `platformSubsidy` ditanggung 100% oleh platform.

---

## 3. Portal Admin (`remote-admin`): Pesanan, Mediasi Sengketa & Audit 3-Tab

### 3.1 Daftar Pesanan Admin & KPI Real-Time

Halaman `OrdersPage.tsx` di `remote-admin` menggunakan `GET /api/v1/admin/orders` (`AdminOrdersQueryDto`, permission `order:manage_all`):

- Kirim parameter `page`, `limit`, `status`, `search`, `startDate`, `endDate`, `sortBy`, `sortOrder`.
- **Wajib** membaca kartu KPI (*Total Pesanan*, *Lunas*, *Diproses*, *Selesai*, *Batal*, *Total GMV*) dari `response.meta.statusCounts` dan `response.meta.totalGmv` — **dilarang** menghitung `.filter()` atau `.reduce()` pada array halaman aktif.

### 3.2 Mediasi / Arbitrase Sengketa Admin

Pada sub-order berstatus `DISPUTE_IN_MEDIATION`, panel mediasi admin menyajikan bukti foto/video pembeli (`evidenceImageUrls`, `evidenceVideoUrl`) berdampingan dengan bukti sanggahan penjual (`sellerCounterProofUrls`, `sellerRejectReason`), lalu mengirim keputusan final ke `POST /api/v1/admin/orders/suborder/:id/dispute/mediate`:

```json
{
  "winner": "BUYER",
  "notes": "Video unboxing memperlihatkan segel utuh dan produk pecah saat dibuka. Dana dikembalikan 100% ke pembeli."
}
```

- `winner: "BUYER"` → `SubOrder` menjadi `RETURNED`, `Dispute` menjadi `RESOLVED_REFUNDED`, memicu event `suborder.cancelled_refund_required`.
- `winner: "SELLER"` → `Dispute` menjadi `RESOLVED_REJECTED`, memanggil `markSubOrderAsCompleted` sehingga dana escrow cair ke dompet penjual.

### 3.3 Laporan Keuangan 3-Tab & Paritas 5-Step Waterfall

Halaman `/reports` di `remote-admin` (permission `report:read_all`, fallback `wallet:read_all` / `report:read`) memiliki 3 tab yang **1-to-1 konsisten** dengan Audit Keuangan Vendor:

| Tab | Endpoint GET | Endpoint Export POST | Fungsi Utama |
|---|---|---|---|
| **Tab 1: Rekapitulasi Per Vendor** | `/api/v1/admin/reports/vendors-summary` | `/api/v1/admin/reports/vendors-summary/export` | Agregasi per `shopId` dari `sub_orders` + saldo dompet riil via `VENDOR_CONTRACT`. Klik toko men-drill-down ke Tab 2 & 3. |
| **Tab 2: Buku Besar (Ledger)** | `/api/v1/admin/reports/ledger` | `/api/v1/admin/reports/ledger/export` | Jurnal transaksi kronologis per `SubOrder` + `dailySales` chart + expandable item commission. |
| **Tab 3: Produk Terlaris** | `/api/v1/admin/reports/top-products` | `/api/v1/admin/reports/top-products/export` | Leaderboard produk dengan `rank`, omset bruto, estimasi komisi, net revenue, dan `%` kontribusi. |

Tampilkan **Platform GMV Reconciliation Header** di atas **Banner 5-Step Waterfall** agar auditor tidak bingung membedakan angka Dashboard dengan Langkah 1 Waterfall:

```text
Total GMV Sah Platform (identik Dashboard) = CompletedGross + EscrowGross

5-Step Financial Waterfall (Khusus Pesanan COMPLETED yang Sudah Cair):
  1. Omset Kotor Selesai (completedGross)
  2. (-) Komisi Platform (totalAdminFee)
  3. (=) Total Penghasilan Bersih Cair (totalEarnings / completedNetPayout)
  4. (-) Penarikan Dana Bank (totalWithdrawn + frozenBalance)
  5. (=) Saldo Aktif Dompet Vendor (walletBalance)
```

---

## 4. Pola Bulk Export XLSX / CSV (`StreamableFile`)

Seluruh endpoint `POST .../export` mengembalikan biner `StreamableFile` langsung (melewati `ResponseInterceptor` JSON envelope) dengan format sel angka IDR murni (`numFmt: '"Rp"#,##0'`) agar dapat dihitung dengan rumus `=SUM()` di Excel.

Aturan UX wajib pada hook `useBackendExport`:

1. **Modal Konfirmasi Adaptif**:
   - Jika `selectedIds.length > 0 && selectedIds.length <= 50`: Unduh langsung tanpa modal penghalang.
   - Jika `selectedIds.length > 50` **atau** mengunduh seluruh hasil filter (`selectedIds` kosong): Tampilkan `ExportConfirmationModal` dengan copywriting ramah UMKM (*"Sistem kami menyiapkan file laporan Anda secara langsung..."*, tanpa jargon teknis seperti *worker thread* atau *backend aggregation*).
2. **Permintaan Axios/Fetch Biner**: Selalu setel `responseType: 'blob'` dan ekstrak nama file dari header `Content-Disposition`.

```ts
// packages/shared-hooks/useBackendExport.ts
export async function downloadReportBlob(
  endpoint: string,
  dto: ExportReportRequestDto,
  fallbackFilename: string,
): Promise<void> {
  const response = await b2bApi.post(endpoint, dto, {
    responseType: 'blob',
  });

  const contentDisposition = response.headers['content-disposition'] as string | undefined;
  const match = contentDisposition?.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;

  const blobUrl = URL.createObjectURL(response.data);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(blobUrl);
}
```

---

## 5. Referensi Terkait

- [API Vendor Orders & Dashboard](../30-api-reference/vendor-orders-and-dashboard.md)
- [API Admin Orders, Reports & Settings](../30-api-reference/admin-orders-reports-and-settings.md)
- [Alur Financial Reporting & Waterfall](../20-business-flows/financial-reporting-and-waterfall.md)
- [Katalog Permission Order Module](../40-security/permission-catalog.md)
- [History: Perbaikan Flow Order PACKED](../99-history/2026-fix-flow-proses-order-packed.md)
- [History: Perbaikan Filter Order & Vouchers](../99-history/2026-fix-filter-order-and-vouchers.md)
