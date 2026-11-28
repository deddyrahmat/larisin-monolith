---
title: "ADR-0002: Double-Entry Immutable Wallet Ledger (Decimal 15,2), Pessimistic Row Locking & Preservasi Subsidi Voucher"
module: vendor-module
doc_type: adr
status: accepted
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/service/vendor-event.handler.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/prisma/vendor/schema.prisma
---

# ADR-0002: Double-Entry Immutable Wallet Ledger (`Decimal(15,2)`), Pessimistic Row Locking & Preservasi Subsidi Voucher

---

## Context and Problem Statement

Dompet Penjual (*Seller Wallet*) mengelola aliran dana nyata hasil penyelesaian pesanan (*escrow settlement* dari event `suborder.completed`) dan pemotongan saldo untuk penarikan dana (*withdrawal*). Pada sistem finansial e-commerce dengan transaksi serentak (*concurrent requests*), empat risiko fatal harus dicegah:

1. **Kesalahan Presisi Floating-Point**: Aritmetika `Number` IEEE-754 di JavaScript rentan galat pembulatan (mis. `0.1 + 0.2 = 0.30000000000000004`) yang menyebabkan selisih rekonsiliasi akuntansi.
2. **Race Condition & Double-Spending**: Dua request `addFunds` / `deductFunds` atau penarikan paralel yang membaca saldo lama secara bersamaan dapat menimpa saldo (*lost update*) atau menarik melebihi saldo yang tersedia.
3. **Kredit Ganda (Duplicate Settlement)**: Event `suborder.completed` yang terkirim ulang tidak boleh mengkredit saldo toko dua kali untuk pesanan yang sama.
4. **Sengketa Akuntansi Voucher Platform & Buffer Operasional**: Penjual membutuhkan kepastian bahwa promo voucher dari platform tidak memotong pendapatan toko, sementara platform membutuhkan saldo pengaman untuk menutup potensi retur/sengketa pasca-transaksi.

---

## Decision Drivers

- **Akurasi moneter 100% (*zero rounding drift*)** dari penyimpanan PostgreSQL hingga kalkulasi Node.js.
- **Auditabilitas mutasi penuh**: Setiap rupiah perubahan `balance` wajib memiliki baris buku besar permanen (*immutable ledger*).
- **Idempotensi & ACID kuat** terhadap *concurrent requests* dan *event replay*.
- **Perlindungan saldo operasional**: Menjaga saldo pengaman toko (`Rp 600.000`) dan menjaga 100% pendapatan produk penjual saat pembeli memakai voucher subsidi platform.

---

## Considered Options

- **Opsi 1**: *Update* langsung kolom `Float` di `SellerWallet` tanpa tabel buku besar dan tanpa row lock.
- **Opsi 2**: *Optimistic Concurrency Control* (kolom `version` + retry loop di aplikasi) pada `Decimal(15,2)`.
- **Opsi 3**: **Double-Entry Immutable Ledger (`WalletTransaction`)** berbasis `Decimal(15,2)` (`decimal.js` + PostgreSQL `NUMERIC(15,2)`), **Pessimistic Row Locking (`SELECT ... FOR UPDATE`)**, **`referenceId @unique` Idempotency Guard**, **Mandatory Buffer `Rp 600.000`**, dan **Preservasi 100% Voucher Subsidi Platform**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Double-Entry Immutable Ledger + Pessimistic Row Lock (`FOR UPDATE`) + `referenceId` Idempotency + Buffer Rp 600.000**.

### Detail Implementasi Berjalan

1. **Presisi Moneter `Decimal(15,2)`**:
   - Seluruh kolom uang pada `SellerWallet`, `WalletTransaction`, dan `Withdrawal` didefinisikan `@db.Decimal(15, 2)` di `src/prisma/vendor/schema.prisma`.
   - Seluruh kalkulasi domain pada `WalletService` dan `WithdrawalService` menggunakan pustaka `decimal.js` (bukan operator `+`/`-` pada JS `number`).
2. **Pessimistic Row Lock & Atomic ACID Transaction**:
   - Baik `WalletService.addFunds()` maupun `WalletService.deductFunds()` (serta `WithdrawalService.createWithdrawal()`) membungkus operasi dalam `this.prisma.$transaction(async (tx) => ...)` dan mengunci baris dompet dengan query `SELECT * FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE`.
   - Transaksi kedua untuk toko yang sama otomatis menunggu hingga transaksi pertama `COMMIT` atau `ROLLBACK`, menghilangkan risiko *lost update* dan *double-spending*.
3. **Immutable Double-Entry & `referenceId` Idempotency Guard**:
   - Kolom `WalletTransaction.referenceId` memiliki constraint `@unique`. Sebelum mengkredit/mendebit saldo, service memeriksa `tx.walletTransaction.findUnique({ where: { referenceId } })`; jika sudah ada, operasi langsung mengembalikan state dompet saat ini tanpa mutasi ulang.
   - `VendorEventHandler.handleSubOrderCompleted()` meneruskan `payload.subOrderId` sebagai `referenceId`, dan `handlePayoutFailed()` meneruskan `payout-failed-${withdrawal.id}` untuk pencatatan refund otomatis.
4. **Escrow Settlement, Buffer Rp 600.000 & Preservasi Voucher Platform**:
   - Event `order.paid` **tidak** langsung mengkredit dompet (dana ditahan dalam escrow sampai pembeli menyelesaikan pesanan dan memancarkan `suborder.completed`).
   - Nilai `netAmount` pada `suborder.completed` berasal dari harga produk setelah diskon toko dikurangi komisi platform, **tanpa** dipotong subsidi voucher platform (100% ditanggung platform).
   - `WalletService.getWalletSummary()` dan `WithdrawalService.createWithdrawal()` menerapkan saldo pengaman wajib **`Rp 600.000`** (`withdrawableBalance = Math.max(0, balance - 600000)`).

### Positive Consequences

- Nol kesalahan pembulatan pecahan rupiah pada seluruh pencatatan buku besar.
- Kebal terhadap *race condition* penarikan ganda maupun duplikasi event `suborder.completed`.
- Setiap selisih saldo dapat direkonsiliasi 1-banding-1 melalui jejak `WalletTransaction` (`CREDIT` / `DEBIT`).
- Kepercayaan merchant terjaga karena subsidi voucher platform tidak mengurangi hak penjualan toko.

### Negative Consequences

- *Pessimistic locking* (`FOR UPDATE`) dapat menimbulkan antrean singkat (*lock contention*) jika satu toko besar menerima puluhan event `suborder.completed` pada milidetik yang sama.
- Penggunaan raw SQL `$queryRaw` untuk `FOR UPDATE` membutuhkan perawatan ekstra jika nama tabel `@map("seller_wallets")` atau nama kolom berubah.

> [!WARNING] Implementation Note
> Terdapat perbedaan formula `withdrawableBalance` antara dua titik pembacaan di codebase saat ini:
> - `WalletService.getWalletSummary()` (`src/modules/vendor/service/wallet.service.ts` L300) menghitung `Math.max(0, balance - 600000)` (konsisten dengan validasi penarikan dana, karena dana yang sedang dibekukan sudah dipindahkan keluar dari `balance` ke `frozenBalance`).
> - `VendorContractImpl.getShopById()` & `getShopsDetailsBatch()` (`src/modules/vendor/contract/vendor-contract.impl.ts` L24–27 & L54–57) menghitung `Math.max(0, balance - frozenBalance)` tanpa mengurangi buffer `Rp 600.000`.
>
> Seluruh UI Dompet Penjual wajib membaca dari `GET /api/v1/wallets/:shopId/summary`, sedangkan penyelarasan formula pada `VendorContractImpl` dicatat sebagai *technical debt* modul.

---

## Pros and Cons of the Options

### Opsi 1: Update Kolom `Float` Tanpa Lock & Ledger

- **Pro**: Implementasi paling cepat dan query ringan.
- **Kontra**: Tidak layak produksi untuk sistem finansial; rentan galat pembulatan, *double-spending*, dan mustahil diaudit.

### Opsi 2: Optimistic Locking (`version` + Retry Loop)

- **Pro**: Tidak menahan *row lock* database selama transaksi berlangsung.
- **Kontra**: Memerlukan logika *retry* manual di setiap jalur kredit/debit dan tetap menghasilkan lonjakan error konflik saat terjadi lonjakan settlement paralel pada satu toko.

### Opsi 3: Double-Entry Immutable Ledger + Pessimistic Row Lock (`FOR UPDATE`) (Terpilih)

- **Pro**: Jaminan konsistensi ACID tertinggi yang paling lugas di PostgreSQL; selaras dengan standar buku besar fintech; mudah diverifikasi dengan `referenceId @unique`.
- **Kontra**: Menahan lock per-baris dompet selama durasi transaksi (dimitigasi dengan menjaga transaksi tetap ringkas dan tidak memanggil HTTP eksternal di dalam `$transaction`).
