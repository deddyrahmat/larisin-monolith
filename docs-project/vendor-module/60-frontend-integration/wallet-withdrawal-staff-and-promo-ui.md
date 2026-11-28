---
title: Integrasi Frontend B2B — Wallet, Penarikan Dana, Staf, Audit Log & Promosi
module: vendor-module
doc_type: how-to
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/wallet.controller.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/dto/wallet.dto.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/dto/withdrawal.dto.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/dto/vendor-staff.dto.ts
---

# Integrasi Frontend B2B — Wallet, Penarikan Dana, Staf, Audit Log & Promosi

Panduan ini mendokumentasikan kontrak UI/UX operasional pada **`remote-vendor`** untuk seluruh modul harian penjual: **Dompet & Mutasi Saldo**, **Penarikan Dana (Step-Up OTP)**, **Rekening Bank (48h Cooling-Off)**, **Manajemen Staf & Peran Kustom**, **Log Aktivitas & Export XLSX/CSV**, serta **Promosi Toko 3-Tab**.

---

## 1. Standar Bersama `<DataTable>` & Format Waktu

Seluruh halaman operasional wajib mengikuti konvensi seragam berikut:

1. **Unified `<DataTable<T>>`**: Dilarang menggunakan raw `<Table>` Ant Design dengan paginasi *client-side* terhadap potongan 20 baris. Setiap tabel wajib mengirim `page`, `limit`, `search` (debounce `300ms` + reset `page = 1`), filter domain, serta `sortBy`/`sortOrder` ke server.
2. **Zero Background Polling**: Gunakan `refetchInterval: false` pada TanStack Query dan sediakan tombol *Segarkan* manual + invalidasi pasca-mutasi.
3. **100% SVG Vector Icons (`@ant-design/icons`) & Kontras WCAG AA**: Dilarang memakai emoji informal pada tombol/header/modal operasional. Gunakan ikon vektor Ant Design (`<SafetyCertificateOutlined />`, `<ShoppingCartOutlined />`, `<ShopOutlined />`, `<CheckCircleFilled />`) dengan warna teks primer `#0F172A` dan sekunder `#475569`.
4. **Standar Format Timestamp (ISO-8601 UTC → WIB/WITA/WIT dengan Detik)**: Backend selalu mengirim timestamp ISO-8601 UTC. Tampilkan waktu dengan presisi hingga **detik** untuk audit keuangan dan log aktivitas:

```ts
export type IndonesiaTimeZone = 'Asia/Jakarta' | 'Asia/Makassar' | 'Asia/Jayapura';

const TZ_LABEL: Record<IndonesiaTimeZone, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
};

export function formatVendorTimestamp(
  isoDate: string | Date | null | undefined,
  timeZone: IndonesiaTimeZone = 'Asia/Jakarta',
): string {
  if (!isoDate) return '-';
  const formatted = new Intl.DateTimeFormat('id-ID', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(isoDate));
  return `${formatted} ${TZ_LABEL[timeZone]}`;
}
```

---

## 2. Dompet Toko & Riwayat Mutasi (`WalletPage.tsx`)

### 2.1 Ringkasan Saldo (`GET /api/v1/wallets/:shopId/summary`)

Endpoint mengembalikan objek saldo siap tampil (izin `wallet:read`, tenant-specific):

```json
{
  "balance": 3250000,
  "frozenBalance": 500000,
  "bufferBalance": 600000,
  "withdrawableBalance": 2650000,
  "totalEarnings": 12400000,
  "totalWithdrawn": 8650000,
  "tier": "BASIC",
  "monthlyWithdrawalLimit": 5000000,
  "monthlyWithdrawnAmount": 1500000
}
```

> [!WARNING] Implementation Note
> Formula `withdrawableBalance` pada `WalletService.getWalletSummary()` adalah `Math.max(0, balance - 600000)` (sudah memperhitungkan saldo buffer wajib Rp 600.000, sementara dana yang sedang ditarik sudah terlebih dahulu dipotong dari `balance` ke `frozenBalance`). Berbeda dengan `VendorContractImpl` internal lintas modul yang menghitung `Math.max(0, balance - frozenBalance)` tanpa pengurangan Rp 600.000. UI Dompet Toko **wajib** selalu menggunakan endpoint `GET /api/v1/wallets/:shopId/summary`.

### 2.2 Tabel Mutasi Server-Side (`GET /api/v1/wallets/:shopId/transactions`)

| Query Param | Tipe / Nilai Valid (`VendorWalletTransactionQueryDto`) | Keterangan |
|---|---|---|
| `page` / `limit` | Integer (`limit` default `20`, maks `100`) | Paginasi server-side; response membawa `meta: { total, page, limit, totalPages }` |
| `search` | String | Pencarian *case-insensitive* pada `id`, `description`, dan `referenceId` |
| `type` | `ALL` \| `CREDIT` \| `DEBIT` | Enum Prisma `TransactionType` adalah `CREDIT` dan `DEBIT` (`HOLD`/`RELEASE` ada di konstanta DTO tetapi diabaikan jika tidak ada di enum Prisma) |
| `startDate` / `endDate` | ISO date string | Backend otomatis mengatur `endDate` ke `23:59:59.999` |
| `sortBy` / `sortOrder` | `createdAt` \| `amount` \| `transactionType` & `asc` \| `desc` | Default `createdAt desc` |

**Tautan Sub-Order Interaktif**: Pada baris mutasi `transactionType === 'CREDIT'` yang memiliki `referenceId` (bukan prefix `payout-failed-`), render badge tombol klik untuk navigasi langsung ke `/orders/${tx.referenceId}` agar rekonsiliasi omzet transparan.

---

## 3. Penarikan Dana Step-Up OTP (`WithdrawalPage.tsx`)

### 3.1 Transparansi Aturan 4 Lapis & Biaya IRIS di Formulir

Sebelum tombol *"Kirim Kode OTP & Tarik Dana"* aktif, UI wajib menampilkan ringkasan kalkulasi secara *real-time* agar tidak ada kejutan bagi merchant:

1. **Buffer Balance Wajib (`Rp 600.000`)**: Tampilkan saldo pengaman yang tidak dapat ditarik beserta angka `withdrawableBalance`.
2. **Minimal Penarikan (`Rp 100.000`)**: Validasi klien `amount >= 100000 && amount <= withdrawableBalance`.
3. **Batas Tier BASIC (`Rp 5.000.000/bulan`)**: Jika `tier === 'BASIC'`, tampilkan progress bar sisa kuota bulanan (`monthlyWithdrawalLimit - monthlyWithdrawnAmount`) dan CTA *"Verifikasi KYC untuk Limit Tak Terbatas"*.
4. **Indikator Jalur Ekspres vs Reguler (`Rp 10.000.000/hari`)**:
   - Jika akumulasi penarikan hari ini + nominal baru `<= Rp 10.000.000`, tampilkan badge hijau **"Jalur Ekspres (Otomatis Diproses)"** (`status = PROCESSING`).
   - Jika akumulasi `> Rp 10.000.000`, tampilkan badge biru **"Jalur Reguler (Review Finance SLA 1×24 Jam)"** (`status = PENDING_REVIEW`).
5. **Transparansi Biaya Transfer Midtrans IRIS (`Rp 5.000`)**: Tampilkan rincian potongan ditanggung vendor:
   - Nominal Diajukan (*Gross*): `Rp X`
   - Biaya Transfer IRIS: `- Rp 5.000`
   - **Estimasi Diterima di Rekening (*Net*)**: `Rp (X - 5.000)`
   - Catatan jaminan: *"Jika transfer gagal, 100% nominal gross dikembalikan otomatis ke Saldo Toko."*

### 3.2 Alur 2 Tahap Step-Up OTP Penarikan

```ts
// Tahap 1: Minta OTP 6 digit ke email pemilik toko (izin: wallet:withdrawal:request)
await b2bApi.post('/api/v1/wallets/withdrawals/otp/send', { shopId });

// Tahap 2: Submit pengajuan penarikan dengan otpCode 6 digit & rekening berstatus READY
const res = await b2bApi.post('/api/v1/wallets/withdrawals', {
  shopId,
  amount: Number(amount),
  shopBankAccountId: selectedBankId,
  otpCode, // wajib tepat 6 digit
});
```

> [!WARNING] Implementation Note
> `WithdrawalService.sendWithdrawalOtp()` mewajibkan `shopDetail.userId === requestingUserId` (hanya **Pemilik Toko** yang dapat meminta OTP penarikan, walau peran `Keuangan Toko` memiliki izin `wallet:withdrawal:request`). Selain itu, `GET /api/v1/wallets/withdrawals/:withdrawalId` dan `PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel` di `WithdrawalController` saat ini hanya memakai `JwtAuthGuard` tanpa `@RequirePermissions` (namun `cancelWithdrawal` tetap memverifikasi `shop.userId === userId`).

### 3.3 Riwayat Penarikan Server-Side (`GET /api/v1/wallets/withdrawals/shop/:shopId`)

Mendukung `VendorWithdrawalQueryDto`: `page`, `limit` (maks `100`), `search` (`id`, `bankAccountNumber`, `bankAccountName`, `referenceNumber`, `adminNotes`), `status` (`ALL`, `PENDING_REVIEW`, `PROCESSING`, `SUCCESS`, `REJECTED`, `CANCELLED`), `startDate`, `endDate`, `sortBy` (`createdAt`, `amount`, `status`), dan `sortOrder` (`asc` | `desc`).

---

## 4. Rekening Bank & Hitung Mundur 48 Jam Cooling-Off (`BankAccountsPage.tsx`)

Endpoint di bawah `/api/v1/vendors/:shopId/bank-accounts` mensyaratkan izin `wallet:read` (baca) dan `wallet:bank:manage` (eksklusif `Vendor Owner` untuk mutasi).

1. **Maksimal 3 Rekening Aktif**: Nonaktifkan tombol *"+ Tambah Rekening"* jika jumlah rekening non-`INACTIVE`/non-`BLOCKED` sudah `>= 3`.
2. **Masking Nomor Rekening**: `GET /api/v1/vendors/:shopId/bank-accounts` otomatis menyamarkan nomor rekening menjadi format `***XXXX` (4 digit terakhir).
3. **Verifikasi OTP (`POST .../:id/verify-otp`)**: Setelah `POST .../bank-accounts` sukses (status `PENDING_VERIFICATION`), buka modal 6-digit OTP untuk verifikasi via `OtpService` (`purpose: WITHDRAWAL`).
4. **Hitung Mundur 48 Jam (`activeAt`)**:
   - Di lingkungan `NODE_ENV=production`, setelah OTP valid, status menjadi **`ACTIVE`** dengan `activeAt = verifiedAt + 48 jam`.
   - Tampilkan *countdown timer* berbasis `activeAt` dan nonaktifkan tombol *"Jadikan Utama"* serta seleksi penarikan dana hingga status berubah menjadi **`READY`**.
   - Catatan: `GET /api/v1/vendors/:shopId/bank-accounts` menjalankan *lazy promotion* (`promoteActiveToReady()`) otomatis begitu `now >= activeAt`.

```ts
export function formatCoolingOffRemaining(activeAt?: string | null): string | null {
  if (!activeAt) return null;
  const diffMs = new Date(activeAt).getTime() - Date.now();
  if (diffMs <= 0) return null;
  const hours = Math.floor(diffMs / 3_600_000);
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000);
  return `Masa pengamanan aktif: siap digunakan dalam ${hours} jam ${minutes} menit`;
}
```

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp` di `BankAccountController` saat ini masih berupa **stub** yang hanya mengembalikan `{ message, data: { canResendAt } }` tanpa memanggil `OtpService.sendOtp()` untuk mengirim email OTP baru. Jangan mengandalkan tombol *Kirim Ulang OTP* tersebut sebagai mekanisme pengiriman email sampai *security backlog* diselesaikan.

---

## 5. Manajemen Staf, Peran Kustom & Log Aktivitas (`VendorStaffPage.tsx`)

### 5.1 Tab Pegawai Aktif, Undangan & Peran Kustom

- **Daftar Pegawai (`GET /api/v1/vendors/:shopId/staff`)**: Izin `staff:manage`. Mengembalikan `{ items, total, page, limit, totalPages }`.
  - *Implementation Note*: `StaffQueryDto` mendeklarasikan parameter `search`, namun `VendorStaffService.getStaffMembers()` saat ini baru menerapkan filter `status` (belum memfilter `search` di server karena nama/email di-enrich dari `USER_CONTRACT`). Jika diperlukan pencarian cepat pada halaman aktif, kombinasikan filter `status` server-side dengan indikator bahwa pencarian bersifat lokal pada halaman hasil atau tunggu implementasi filter email/nama lintas modul.
- **Undangan Dual-Path**:
  - `POST /api/v1/vendors/:shopId/staff/invitations` mengembalikan `invitation.inviteUrl` (`${B2B_FRONTEND_URL}/accept-invite?token=<rawToken>`) dan mengirim email via event `user.staff_invited`. Tampilkan modal *"Salin Tautan Undangan"* untuk cadangan pengiriman via WhatsApp.
  - Pada halaman `/accept-invite?token=...`, panggil `GET /api/v1/vendors/staff/invitations/verify?token=...`. Jika `userExists === false`, tampilkan form buat password (`POST /api/v1/vendors/staff/invitations/activate` yang langsung menulis cookie `lrs_b2b_*`); jika `userExists === true`, arahkan login lalu panggil `POST /api/v1/vendors/staff/invitations/accept`.
- **Peran Kustom (`GET/POST/PATCH/DELETE /api/v1/vendors/:shopId/roles`)**: Tampilkan checklist hanya dari **17 izin whitelist vendor** (izin `wallet:bank:manage` dan `staff:manage` adalah *System-Guarded* dan tidak boleh muncul pada formulir pembuatan peran kustom).

### 5.2 Tab Log Aktivitas & Unduh Laporan XLSX/CSV

- **Query (`GET /api/v1/vendors/:shopId/activity-logs`)**: Izin `shop:read`. Mendukung `page`, `limit` (maks `100`), `category` (`PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `SHOP`, `FINANCE`), `actorUserId`, `startDate`, `endDate`, dan `search`. Jika `startDate` & `endDate` kosong, backend otomatis membatasi ke **30 hari terakhir** agar terhindar dari *full-table scan*.
- **Export Biner (`GET /api/v1/vendors/:shopId/activity-logs/export`)**: Izin `report:read`. Endpoint ini mengembalikan `StreamableFile` (bukan amplop JSON, batas maksimal 5.000 baris) dengan `Content-Disposition: attachment`. Khusus endpoint backend monolith ini (bukan URL MinIO), gunakan `responseType: 'blob'`:

```ts
export async function downloadShopActivityLogs(
  shopId: string,
  params: {
    format: 'xlsx' | 'csv';
    category?: string;
    startDate?: string;
    endDate?: string;
    actorUserId?: string;
  },
) {
  const res = await b2bApi.get(`/api/v1/vendors/${shopId}/activity-logs/export`, {
    params,
    responseType: 'blob',
  });

  const blobUrl = URL.createObjectURL(res.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = `AuditLog_${shopId}_${new Date().toISOString().slice(0, 10)}.${params.format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(blobUrl);
}
```

---

## 6. Promosi Toko 3-Tab (`VendorPromotionsPage.tsx`)

Sesuai batas domain (*Separation of Concerns*), halaman Promosi Toko di `remote-vendor` menggabungkan 3 tab yang backend-nya dikelola oleh `ProductCatalogModule` dan `OrderModule` (bukan `VendorModule`), dengan izin operasional `promotion:manage`:

| Tab | Sumber Modul Backend | Endpoint & Parameter Utama | Aturan UI `<DataTable>` |
|---|---|---|---|
| **1. Diskon Produk Toko (`discounts`)** | `ProductCatalogModule` | Endpoint katalog produk toko (`sort`: `discount_asc` / `discount_desc`, `price_asc` / `price_desc`, `stock_asc` / `stock_desc`, `name_asc` / `name_desc`) | Mendukung sort dua arah (*asc/desc*), bukan hardcoded `discount_desc`; mutasi diskon tetap mencatat audit log toko (`PROMOTION`) |
| **2. Voucher Subsidi Platform (`vouchers`)** | `OrderModule` (`VoucherController`) | `GET /api/v1/vouchers?page=&limit=&search=&type=&status=&sortBy=&sortOrder=` | State paginasi/filter independen (`ALL`, `PERCENTAGE`, `FIXED_AMOUNT`), debounce search `300ms`, `sorter: true` pada potongan, min. belanja, kuota, dan masa berlaku; tampilkan catatan **"100% Subsidi Platform (Tidak Memotong Pendapatan Toko)"** |
| **3. Banner & Kampanye Marketplace (`banners`)** | `ProductCatalogModule` (`BannerController`) | `GET /api/v1/banners?page=&limit=&search=&status=&sortBy=&sortOrder=` | `<DataTable>` interaktif (bukan teks statis): thumbnail banner `SafeShopImage`, judul kampanye, target tautan, urutan tampil, periode tayang, dan filter `ALL` / `ACTIVE` / `SCHEDULED` |

---

## 7. Referensi Terkait

- [API Wallet & Ledger](../30-api-reference/wallet-and-ledger.md)
- [API Withdrawals & Admin](../30-api-reference/withdrawals-and-admin.md)
- [API Bank Accounts & Admin](../30-api-reference/bank-accounts-and-admin.md)
- [API Staff, Roles & Audit](../30-api-reference/staff-roles-and-audit.md)
- [Histori Perbaikan Filter Wallet & Promo Vendor](../99-history/2026-vendor-wallet-and-promo-filters-fix.md)
