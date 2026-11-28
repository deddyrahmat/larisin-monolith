---
title: API Reference — Dompet Penjual & Buku Besar (Wallet & Ledger)
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Fintech Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/wallet.controller.ts
  - src/modules/vendor/dto/wallet.dto.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/prisma/vendor/schema.prisma
---

# API Reference: Dompet Penjual & Buku Besar (Wallet & Ledger)

Dokumen ini mencakup **3 handler (6 pola URL termasuk alias `/shop/`)** pada `WalletController` (`/api/v1/wallets`) yang menyediakan akses baca terhadap saldo dompet penjual (`SellerWallet`), perhitungan saldo siap tarik (*withdrawable balance*) setelah dikurangi deposito pengaman operasional (`Rp 600.000`), serta riwayat mutasi *double-entry ledger* (`WalletTransaction`).

Mutasi saldo kredit (`addFunds`) dan debit (`deductFunds`) tidak diekspos sebagai endpoint publik REST — keduanya dipicu secara internal melalui event `suborder.completed` dan alur penarikan dana (`WithdrawalService`) dengan transaksi ACID + `SELECT ... FOR UPDATE` pessimistic row lock.

---

## Ringkasan 3 Endpoint (+ 3 Alias)

| # | Method | Path Kanonik (`/api/v1/...`) | Alias Backward-Compatible | Guards & Permission | Rate Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/wallets/:shopId` | `GET /wallets/shop/:shopId` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |
| 2 | `GET` | `/wallets/:shopId/summary` | `GET /wallets/shop/:shopId/summary` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |
| 3 | `GET` | `/wallets/:shopId/transactions` | `GET /wallets/shop/:shopId/transactions` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |

---

## Konstanta Finansial Dompet Penjual

| Aturan | Nilai di Kode | Keterangan |
| :--- | :--- | :--- |
| **Mandatory Buffer Balance** | `Rp 600.000` | Saldo pengaman operasional toko yang wajib tersisa di `balance` dan tidak dapat ditarik. |
| **Rumus `withdrawableBalance`** | `Math.max(0, balance - 600000)` | Dihitung pada `WalletService.getWalletSummary()` (berbeda dengan `VendorContractImpl`, lihat Implementation Note di [internal-contract-and-events.md](./internal-contract-and-events.md)). |
| **Limit Bulanan Tier `BASIC`** | `Rp 5.000.000` | Disetel otomatis saat registrasi toko. |
| **Limit Bulanan Tier `VERIFIED`** | `null` (Tak terbatas) | Diperbarui otomatis saat toko diverifikasi/disetujui menjadi `ACTIVE_VERIFIED`. |

---

## 1. Detail Dompet & 10 Transaksi Terakhir (`GET /api/v1/wallets/:shopId`)

Mengembalikan record penuh `SellerWallet` beserta 10 entri `transactions` terbaru (`createdAt DESC`).

- **Alias**: `GET /api/v1/wallets/shop/:shopId`
- **Permission**: `wallet:read` (`isTenantSpecific: true`)
- **Pengecekan Tambahan di Controller**: Apabila pemanggil bukan Admin (`global_permissions` tidak mengandung `vendor:approve` dan `role` bukan `SUPER_ADMIN`/`ADMIN`/`Super Admin`), controller memeriksa kepemilikan `userShop.id === shopId` dan melempar `403 FORBIDDEN` jika berbeda.

### Contoh Request (cURL)

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/cm3abc1230001" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Respons Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "wal_01",
    "shopId": "cm3abc1230001",
    "tier": "VERIFIED",
    "balance": "2450000",
    "frozenBalance": "500000",
    "totalEarnings": "8500000",
    "totalWithdrawn": "5550000",
    "monthlyWithdrawalLimit": null,
    "monthlyWithdrawnAmount": "1200000",
    "currentMonthYear": "2026-11",
    "createdAt": "2026-11-01T02:00:00.000Z",
    "updatedAt": "2026-11-24T08:00:00.000Z",
    "transactions": [
      {
        "id": "tx_099",
        "walletId": "wal_01",
        "transactionType": "CREDIT",
        "amount": "350000",
        "description": "Pendapatan dari pesanan selesai #sub_ord_881",
        "referenceId": "sub_ord_881",
        "createdAt": "2026-11-24T07:45:00.000Z"
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:50:00.000Z",
    "path": "/api/v1/wallets/cm3abc1230001",
    "requestId": "req-wal-01",
    "durationMs": 8
  }
}
```

> [!NOTE] Tipe Serialisasi Decimal Prisma
> Pada `GET /wallets/:shopId` dan `GET /wallets/:shopId/transactions`, kolom `Decimal(15, 2)` dikembalikan langsung dari Prisma sehingga terserialisasi sebagai **string** pada JSON (contoh `"2450000"`). Sebaliknya, pada `GET /wallets/:shopId/summary`, seluruh angka dikonversi menggunakan `.toNumber()` menjadi tipe **number** JSON.

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `wallet:read` pada tenant `shopId` (atau pemanggil adalah Admin/Staf Platform yang terkena Strict Portal Segregation pada `isTenantSpecific: true`). |
| `403` | `FORBIDDEN` | Pemilik/staf toko lain mencoba mengakses dompet `shopId` yang bukan miliknya. |
| `404` | `WALLET_NOT_FOUND` | Dompet untuk `shopId` tidak ditemukan. |

---

## 2. Ringkasan Saldo & Batas Tarik (`GET /api/v1/wallets/:shopId/summary`)

Mengembalikan ringkasan finansial numerik siap tampil di kartu saldo Seller Center, termasuk `bufferBalance: 600000`, `withdrawableBalance`, tier dompet, dan batas penarikan bulanan.

- **Alias**: `GET /api/v1/wallets/shop/:shopId/summary`
- **Permission**: `wallet:read` (`isTenantSpecific: true`)

### Contoh Request (cURL)

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/cm3abc1230001/summary" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Respons Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "balance": 2450000,
    "frozenBalance": 500000,
    "bufferBalance": 600000,
    "withdrawableBalance": 1850000,
    "totalEarnings": 8500000,
    "totalWithdrawn": 5550000,
    "tier": "BASIC",
    "monthlyWithdrawalLimit": 5000000,
    "monthlyWithdrawnAmount": 1200000
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:51:00.000Z",
    "path": "/api/v1/wallets/cm3abc1230001/summary",
    "requestId": "req-wal-02",
    "durationMs": 5
  }
}
```

### Penjelasan Field Ringkasan

| Field | Tipe | Deskripsi |
| :--- | :--- | :--- |
| `balance` | `number` | Saldo aktif toko saat ini (dana yang sudah cair dari escrow). |
| `frozenBalance` | `number` | Dana yang sedang dibekukan karena ada pengajuan withdrawal `PENDING_REVIEW` / `PROCESSING`. |
| `bufferBalance` | `number` | Konstanta `600000` (Rp 600.000 deposito wajib pengaman operasional). |
| `withdrawableBalance` | `number` | `Math.max(0, balance - 600000)`. Nominal maksimal yang bisa ditarik saat ini. |
| `totalEarnings` | `number` | Akumulasi seluruh kredit masuk sepanjang waktu. |
| `totalWithdrawn` | `number` | Akumulasi seluruh penarikan yang berstatus `SUCCESS`. |
| `tier` | `'BASIC' \| 'VERIFIED'` | Tier dompet mengikuti status verifikasi KYC toko. |
| `monthlyWithdrawalLimit` | `number \| null` | `5000000` untuk `BASIC`, `null` (unlimited) untuk `VERIFIED`. |
| `monthlyWithdrawnAmount` | `number` | Jumlah yang telah ditarik pada bulan berjalan. |

---

## 3. Riwayat Mutasi Transaksi (`GET /api/v1/wallets/:shopId/transactions`)

Mengembalikan riwayat *ledger* `WalletTransaction` terpaginasi dengan dukungan filter jenis transaksi, rentang tanggal, pencarian, dan sorting dinamis.

- **Alias**: `GET /api/v1/wallets/shop/:shopId/transactions`
- **Permission**: `wallet:read` (`isTenantSpecific: true`)

### Query Parameters (`VendorWalletTransactionQueryDto`)

| Parameter | Tipe | Default | Aturan Validasi & Perilaku |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Integer `>= 1`. |
| `limit` | `number` | `20` | Integer `1..100`. |
| `search` | `string` | — | Pencarian case-insensitive pada `id`, `description`, `referenceId`. |
| `type` | `string` | — | `ALL`, `CREDIT`, atau `DEBIT`. (Nilai `HOLD`/`RELEASE` ada di konstanta DTO namun tidak ada pada enum Prisma `TransactionType`, sehingga jika dikirim akan diabaikan dan mengembalikan semua jenis.) |
| `startDate` | `string` | — | ISO date string (`@IsDateString()`), filter `createdAt >= startDate`. |
| `endDate` | `string` | — | ISO date string (`@IsDateString()`), otomatis diatur hingga `23:59:59.999`. |
| `sortBy` | `string` | `createdAt` | Whitelist: `createdAt`, `amount`, `transactionType` (nilai lain fallback ke `createdAt`). |
| `sortOrder` | `string` | `desc` | `asc`, `desc`, `ASC`, atau `DESC`. |

### Contoh Request (cURL)

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/cm3abc1230001/transactions?page=1&limit=20&type=CREDIT&startDate=2026-11-01&endDate=2026-11-24&sortBy=createdAt&sortOrder=desc" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Respons Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "tx_099",
      "walletId": "wal_01",
      "transactionType": "CREDIT",
      "amount": "350000",
      "description": "Pendapatan dari pesanan selesai #sub_ord_881",
      "referenceId": "sub_ord_881",
      "createdAt": "2026-11-24T07:45:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-24T08:52:00.000Z",
    "path": "/api/v1/wallets/cm3abc1230001/transactions?page=1&limit=20&type=CREDIT&startDate=2026-11-01&endDate=2026-11-24&sortBy=createdAt&sortOrder=desc",
    "requestId": "req-wal-03",
    "durationMs": 10
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | Format `startDate`/`endDate` bukan ISO date string, atau `limit > 100`. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `wallet:read` pada tenant `shopId`. |
| `404` | `WALLET_NOT_FOUND` | Dompet untuk `shopId` tidak ditemukan. |

> [!WARNING] Implementation Note
> Komentar JSDoc pada `WalletController` menyebut `(seller or admin)` dan metode `getWallet` memiliki pengecekan `isAdmin`. Namun secara aktual di runtime, ketiga endpoint menggunakan `@RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })`. Karena `PermissionsGuard` menerapkan **Strict Portal Segregation** (baris 73: menolak semua `isPlatformAdminOrStaff` pada endpoint `isTenantSpecific: true`), akun Admin Platform akan ditolak dengan `403 INSUFFICIENT_PERMISSION` saat mengakses `/api/v1/wallets/*`.
