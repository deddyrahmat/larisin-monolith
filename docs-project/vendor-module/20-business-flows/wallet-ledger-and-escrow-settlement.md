---
title: Alur Buku Besar Dompet Penjual & Penyelesaian Escrow (Wallet Ledger & Escrow Settlement)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/controller/wallet.controller.ts
  - src/modules/vendor/service/vendor-event.handler.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/modules/order/service/parent-order.service.ts
  - src/prisma/vendor/schema.prisma
---

# Alur Buku Besar Dompet Penjual & Penyelesaian Escrow (Wallet Ledger & Escrow Settlement)

Dokumen ini menjelaskan mekanisme akuntansi dompet penjual (`SellerWallet`), pencatatan buku besar *double-entry* tak terubah (*immutable ledger* `WalletTransaction`), penguncian baris pesimistis (*pessimistic row lock*) untuk mencegah *double-credit* atau *double-spend*, alur pelepasan dana escrow dari `OrderModule` (`order.paid` → `suborder.completed`), rumus *Net Payout* dan *5-Step Financial Reconciliation Waterfall*, serta aturan saldo pengaman wajib Rp 600.000.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin keakuratan akuntansi tingkat fintech tanpa galat pembulatan *floating-point* (memakai tipe `Decimal(15, 2)` di PostgreSQL dan `decimal.js` di aplikasi), memastikan dana pembeli tertahan aman di escrow selama barang dalam pengiriman, dan hanya mengkredit dompet penjual tepat satu kali (*exactly-once*) saat pesanan berstatus `COMPLETED`.
- **Aktor Terlibat**:
  - **Pembeli / Sistem `OrderModule`**: Memicu event `order.paid` saat pembayaran berhasil, dan memicu `suborder.completed` saat pembeli mengonfirmasi barang diterima (atau selesai otomatis).
  - **Vendor Owner / Keuangan Toko (`wallet:read`)**: Melihat ringkasan saldo (`GET /api/v1/wallets/:shopId/summary`), detail dompet (`GET /api/v1/wallets/:shopId`), dan riwayat mutasi (`GET /api/v1/wallets/:shopId/transactions`).
  - **Platform Admin**: Membaca data dompet untuk audit/rekonsiliasi.
  - **Sistem (`VendorEventHandler`, `WalletService`, `VendorContractImpl`)**: Menjalankan pengkreditan/pendebitan atomik dan melayani pembacaan lintas modul.
- **Prakondisi**:
  - Setiap `Shop` memiliki tepat satu `SellerWallet` (`shopId` `@unique`) yang dibuat otomatis saat registrasi toko.
  - Endpoint `WalletController` dilindungi `JwtAuthGuard` + `PermissionsGuard` dengan `@RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Ord as ParentOrderService (OrderModule)
    participant Evt as EventEmitter2
    participant EvH as VendorEventHandler
    participant WSvc as WalletService
    participant DB as PostgreSQL (Vendor DB)

    Note over Ord,DB: Fase 1 — Pembayaran Berhasil (Dana Masuk Escrow Platform)
    Ord->>Evt: emit("order.paid", { orderId: subOrder.id, amount, shopId })
    Evt-->>EvH: handleOrderPaid(payload)
    EvH->>EvH: Log "[WalletCredit] Menunggu pesanan selesai (COMPLETED)"
    Note right of EvH: Saldo penjual TIDAK dikredit pada fase ini

    Note over Ord,DB: Fase 2 — Pesanan Selesai (Escrow Settlement ke Dompet Penjual)
    Ord->>Ord: netAmount = subtotal + shippingCost - adminFeeAmount
    Ord->>Evt: emitAsync("suborder.completed", { subOrderId, shopId, netAmount, ... })
    Evt-->>EvH: handleSubOrderCompleted(payload)
    EvH->>DB: sellerWallet.findUnique({ where: { shopId } })
    EvH->>WSvc: addFunds(shopId, netAmount, "Pendapatan dari pesanan selesai #...", subOrderId)
    WSvc->>DB: BEGIN $transaction
    WSvc->>DB: SELECT * FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE
    WSvc->>DB: walletTransaction.findUnique({ where: { referenceId: subOrderId } })
    alt referenceId sudah tercatat (Event Duplikat)
        WSvc-->>EvH: Kembalikan wallet saat ini (Idempoten, saldo tidak ditambah ulang)
    else Belum tercatat
        WSvc->>DB: UPDATE seller_wallets SET balance += netAmount, totalEarnings += netAmount
        WSvc->>DB: INSERT wallet_transactions (CREDIT, amount=netAmount, referenceId=subOrderId)
        WSvc->>DB: COMMIT $transaction
        WSvc-->>EvH: Updated SellerWallet
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Presisi Desimal & Buku Besar Tak Terubah (Immutable Ledger)

- Seluruh kolom moneter di tabel `seller_wallets` (`balance`, `frozenBalance`, `totalEarnings`, `totalWithdrawn`, `monthlyWithdrawalLimit`, `monthlyWithdrawnAmount`) dan `wallet_transactions` (`amount`) menggunakan tipe SQL **`DECIMAL(15, 2)`**.
- Di sisi TypeScript (`WalletService`), seluruh aritmetika dilakukan memakai pustaka `decimal.js` (`new Decimal(amount.toString())`) sehingga aman dari anomali IEEE-754 (seperti `0.1 + 0.2 !== 0.3`).
- `WalletTransaction` hanya mendukung operasi `INSERT` (`TransactionType.CREDIT` atau `TransactionType.DEBIT`) tanpa endpoint `UPDATE` maupun `DELETE`. Setiap koreksi atau pengembalian dana (*refund* gagal transfer) selalu dicatat sebagai entri baru yang berlawanan.

### 3.2 Siklus Hidup Escrow & Rumus Net Payout

1. **Saat Pembeli Membayar (`order.paid`)**:
   - `ParentOrderService` memancarkan event `order.paid` untuk tiap `SubOrder`.
   - `VendorEventHandler.handleOrderPaid()` **hanya mencatat log operasional** dan secara sengaja tidak mengkredit `SellerWallet`. Dana tetap tertahan pada rekening escrow platform sampai pesanan selesai.
2. **Saat Pesanan Selesai (`suborder.completed`)**:
   - `ParentOrderService.markSubOrderAsCompleted()` menghitung `netAmount` secara presisi:
     - `Net Payout = Subtotal Produk + Biaya Pengiriman (ShippingCost) - Biaya Admin Platform (AdminFeeAmount)`
   - **Subsidi Voucher 100% Ditanggung Platform**: Diskon voucher platform **tidak** dikurangkan dari `netAmount`. Penjual menerima nilai penuh barang + ongkir dikurangi biaya admin platform.
   - `VendorEventHandler.handleSubOrderCompleted()` memanggil `walletService.addFunds(shopId, netAmount, description, subOrderId)`.

### 3.3 5-Step Financial Reconciliation Waterfall

Untuk memudahkan tim finance dan junior developer memahami aliran rupiah dari kantong pembeli hingga mendarat di rekening bank penjual, berikut ilustrasi *5-Step Financial Reconciliation Waterfall* untuk contoh transaksi senilai Rp 1.000.000 dengan ongkir Rp 20.000, voucher platform Rp 50.000, dan biaya admin 5% (Rp 50.000):

| Langkah | Tahap Keuangan | Formula / Sumber | Contoh Nilai | Dampak di `SellerWallet` |
|---|---|---|---|---|
| **1** | Pembayaran Bruto Pembeli (*Gross Buyer Payment*) | `Subtotal + Ongkir - Voucher Platform` | Rp 970.000 | Belum ada (`order.paid` log-only) |
| **2** | Subsidi Voucher Platform (*100% Platform-Funded*) | Ditanggung penuh oleh platform | + Rp 50.000 | Total nilai transaksi bruto = Rp 1.020.000 |
| **3** | Potongan Biaya Admin Platform (*Platform Admin Fee*) | `Subtotal × adminFeePercent` (mis. 5%) | - Rp 50.000 | Pendapatan platform |
| **4** | Penyelesaian Escrow (*Escrow Settlement / Net Payout*) | `Subtotal + Ongkir - AdminFee` (`suborder.completed`) | **+ Rp 970.000** | `balance += 970.000`, `totalEarnings += 970.000`, `WalletTransaction(CREDIT)` |
| **5** | Buffer Saldo Wajib & Biaya Transfer IRIS | Buffer Rp 600.000 tertahan; biaya IRIS Rp 5.000 ditanggung penjual | Maks tarik: Rp 370.000 → Net diterima bank: Rp 365.000 | `balance` tersisa >= Rp 600.000; `totalWithdrawn += 370.000` |

### 3.4 Saldo Pengaman Wajib (Mandatory Buffer Balance Rp 600.000)

- Pada `WalletService.getWalletSummary(shopId)`, sistem menetapkan konstanta bisnis `bufferBalance = 600000` (Rp 600.000) sebagai deposito pengaman operasional toko (untuk jaminan sengketa/retur/denda).
- Rumus saldo siap tarik pada ringkasan dompet:
  - `withdrawableBalance = Math.max(0, balance - 600000)`
- Nilai `balance` pada `SellerWallet` **sudah mencerminkan saldo bebas**, karena ketika penarikan dana diajukan, `WithdrawalService` langsung memindahkan nominal dari `balance` (decrement) ke `frozenBalance` (increment).

### 3.5 Endpoint Pembacaan Dompet & Riwayat Mutasi (`WalletController`)

Semua rute di `WalletController` menyediakan alias pola `:shopId` dan `shop/:shopId`:

- `GET /api/v1/wallets/:shopId` (atau `/wallets/shop/:shopId`): Mengembalikan objek `SellerWallet` beserta 10 transaksi terakhir. Memeriksa kepemilikan toko tambahan bagi non-admin (`userShop.id !== shopId` → `403 FORBIDDEN`).
- `GET /api/v1/wallets/:shopId/summary` (atau `/wallets/shop/:shopId/summary`): Mengembalikan `{ balance, frozenBalance, bufferBalance, withdrawableBalance, totalEarnings, totalWithdrawn, tier, monthlyWithdrawalLimit, monthlyWithdrawnAmount }`.
- `GET /api/v1/wallets/:shopId/transactions` (atau `/wallets/shop/:shopId/transactions`): Mendukung filter `type` (`CREDIT` | `DEBIT` | `ALL`), `search` (pada `id`, `description`, `referenceId`), rentang tanggal `startDate`–`endDate` (normalisasi `endDate` ke `23:59:59.999`), pengurutan dinamis `sortBy` (`createdAt`, `amount`, `transactionType`), serta pagination (`page`, `limit` 1–100).

> [!WARNING] Implementation Note
> Terdapat perbedaan formula `withdrawableBalance` antara API dompet penjual dan kontrak internal lintas modul pada kode berjalan saat ini:
> - **`WalletService.getWalletSummary()`** (`src/modules/vendor/service/wallet.service.ts` baris 299–300): menghitung `Math.max(0, balance - 600000)`. Formula ini benar terhadap aturan buffer Rp 600.000 dan konsisten dengan `WithdrawalService`.
> - **`VendorContractImpl.getShopById()` & `getShopsDetailsBatch()`** (`src/modules/vendor/contract/vendor-contract.impl.ts` baris 24–27 dan 54–57): menghitung `Math.max(0, Number(shop.wallet.balance) - Number(shop.wallet.frozenBalance))`. Formula ini **tidak memotong mandatory buffer Rp 600.000** dan berpotensi **mengurangkan `frozenBalance` dua kali** (karena `balance` sudah dikurangi ketika dana dipindahkan ke `frozenBalance`). Modul lain yang membutuhkan angka saldo siap tarik akurat untuk UI penjual wajib merujuk pada `WalletService.getWalletSummary()` atau menyamakan rumus di `VendorContractImpl`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Event `suborder.completed` terkirim dua kali (retry/duplikat) | Cek `walletTransaction.findUnique({ where: { referenceId } })` di dalam lock `FOR UPDATE` | Tidak relevan (event handler) | Idempoten; saldo tidak ditambah ganda |
| `amount <= 0` atau pecahan desimal dikirim ke `addFunds` / `deductFunds` | Divalidasi oleh `toIdrInt(amount, 'EXACT')` sebelum transaksi | `400 BAD_REQUEST` | Tidak ada perubahan saldo |
| Dompet belum terdaftar untuk `shopId` | `getWallet` / `addFunds` melempar exception (di event handler dicatat `logger.warn`) | `404 WALLET_NOT_FOUND` | Tidak ada perubahan state |
| Saldo kurang saat `deductFunds` (`balance < amount`) | Validasi di dalam `$transaction` setelah `FOR UPDATE` | `400 BAD_REQUEST` ("Saldo tidak mencukupi") | Transaksi di-rollback atomik |
| Non-admin mencoba membaca `GET /wallets/:shopId` milik toko lain | Ditolak `PermissionsGuard` (tenant-specific) dan cek `userShop.id !== shopId` | `403 INSUFFICIENT_PERMISSION` / `403 FORBIDDEN` | Tidak ada kebocoran data |
| Error DB saat `handleSubOrderCompleted` memanggil `addFunds` | Error ditangkap `try/catch` dan dicatat `logger.error` | Tidak melempar ke pemanggil event | Transaksi DB rollback; memerlukan rekonsiliasi manual jika tidak ada retry |

---

## 5. Concurrency & Race Conditions

- **Pessimistic Row Locking (`SELECT ... FOR UPDATE`)**:
  - Baik `WalletService.addFunds()` maupun `WalletService.deductFunds()` mengeksekusi query raw PostgreSQL:
    `SELECT * FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE`
    tepat di awal `prisma.$transaction()`.
  - Jika dua event `suborder.completed` tiba pada milidetik yang sama, atau sebuah `suborder.completed` berjalan serentak dengan pengajuan penarikan saldo (`WithdrawalService`), PostgreSQL mengantrekan transaksi kedua hingga transaksi pertama selesai `COMMIT`/`ROLLBACK`.
  - Setelah kunci baris dilepas, transaksi kedua membaca saldo terbaru yang sudah ter-commit sehingga *lost update* dan *negative balance* mustahil terjadi.
- **Lapisan Ganda Idempotensi**: Selain pengecekan `findUnique({ where: { referenceId } })` di dalam transaksi terkunci, kolom `WalletTransaction.referenceId` memiliki constraint database `@unique` sebagai jaring pengaman keras terhadap duplikasi kredit.

---

## 6. Observability, Audit & Domain Events

- **Domain Events Dikonsumsi (`VendorEventHandler`)**:
  - `order.paid` (`{ async: true }`): Mencetak log `[WalletCredit] Menerima event order.paid: shopId=...`.
  - `suborder.completed` (`{ async: true }`): Mencetak log `[SubOrderCompleted] BERHASIL: Dana sebesar ... ditambahkan ke dompet shopId=...` atau `[SubOrderCompleted] GAGAL kredit wallet...`.
- **Audit Trail Keuangan**:
  - Seluruh pergerakan kredit dan debit terekam permanen di tabel `wallet_transactions` dengan `referenceId` yang terhubung ke `subOrderId` atau `withdrawalId`.
- **Sinyal Monitoring**:
  - Pasang alert prioritas tinggi untuk log `[SubOrderCompleted] GAGAL kredit wallet` dan `[SubOrderCompleted] Dompet tidak ditemukan`, karena keduanya menandakan dana escrow selesai yang belum masuk ke buku besar penjual.

---

## 7. Referensi Silang

- Alur penarikan saldo dari `SellerWallet` ke rekening bank: [Alur Penarikan Dana & Midtrans IRIS](./withdrawals-and-iris-payout.md)
- Alur pengelolaan rekening bank tujuan penarikan: [Alur Rekening Bank & Masa Pengamanan 48 Jam](./bank-accounts-and-cooling-off.md)
- Model Data `SellerWallet` & `WalletTransaction`: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- Referensi API Dompet Penjual: [Referensi API Modul Vendor](../30-api-reference/README.md)
