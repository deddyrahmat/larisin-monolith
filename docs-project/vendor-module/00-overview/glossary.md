---
title: Glosarium Istilah Domain Vendor & Fintech
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/vendor/schema.prisma
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/core/audit/shop-audit.publisher.ts
---

# Glosarium Istilah Domain Vendor & Fintech

Kamus ini menjelaskan 25 istilah inti yang digunakan di seluruh dokumentasi dan codebase **Vendor Module** agar developer junior, frontend, QA, finance ops, dan product manager memiliki pemahaman yang seragam (*ubiquitous language*).

---

## 1. Istilah Toko, Onboarding & Verifikasi KYC

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **`ShopStatus`** | Status operasional toko: `ACTIVE_BASIC` (baru daftar/belum terverifikasi penuh), `ACTIVE_VERIFIED` (KYC lulus), `SUSPENDED` (dibekukan admin), dan `INACTIVE` (nonaktif). *Catatan kode aktual*: menurunkan status ke `ACTIVE_BASIC`/`SUSPENDED` via `approveShop()` atau `verifyShop(REJECT)` tidak otomatis menurunkan `SellerWallet.tier` kembali ke `BASIC`. | `src/prisma/vendor/schema.prisma` |
| **`VerificationStatus`** | Status alur KYC toko: `UNVERIFIED` → `PENDING_REVIEW` → `VERIFIED` atau `REJECTED` (dapat diajukan ulang via `POST /vendors/me/verification`). | `src/prisma/vendor/schema.prisma` |
| **`VendorOnboardingPolicy`** | State machine terpusat yang memetakan kombinasi `ShopStatus` + `VerificationStatus` menjadi `{ state, nextAction, sellerCenterEligible }` untuk `GET /api/v1/vendors/me/onboarding`. | `src/modules/vendor/domain/vendor-onboarding.policy.ts` |
| **`VendorRoleReconciler`** | Layanan *self-healing* yang otomatis memeriksa dan memperbaiki ketidaksinkronan peran `Vendor Owner` di `UserModule` apabila toko sudah ada di DB Vendor tetapi role tenant sempat gagal tersinkronisasi. | `src/modules/vendor/service/vendor-role.reconciler.ts` |
| **`ShopOwnershipGuard`** | Guard NestJS yang memastikan pemanggil endpoint `:shopId` bukan Platform Admin/Staff (*Strict Portal Segregation*) dan merupakan pemilik langsung (`shop.userId === user.sub`) atau staf dengan `tenant_permissions[shopId]`. | `src/modules/vendor/guards/shop-ownership.guard.ts` |
| **`Idempotency-Key`** | Header UUID opsional pada `POST /api/v1/vendors/register` (disimpan 24 jam di Redis `idem:vendor-register:{ownerId}:{key}`) untuk mencegah pembuatan toko ganda akibat klik ganda atau retry jaringan. | `src/modules/vendor/service/vendor.service.ts` |
| **Active Orders Stock Lock** | Mekanisme proteksi pada `POST /api/v1/vendor/products/:productId/stock`: saat penjual mengubah stok ke `0`, `ProductStockService` memancarkan `stock.check-active-orders` (`emitAsync`) ke `OrderEventHandler`. *Catatan kode aktual*: query `order-event.handler.ts:74` **hanya memeriksa status `['PENDING', 'PROCESSING']`** (tidak mencakup `PAID` atau `PACKED`), dan `order-event.handler.ts:79-82` menangkap DB error lalu mengembalikan `false` (**fail-open** → lolos `201`), meniadakan fallback `catch { return true }` di `ProductStockService`. Terdapat pula duplikasi kontrak sinkron `ORDER_CONTRACT.checkActiveOrders` (0 callers). | `src/modules/vendor/service/product-stock.service.ts` & `src/modules/order/service/order-event.handler.ts` |

---

## 2. Istilah Dompet, Ledger, Escrow & Penarikan Dana

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **`WalletTier` (`BASIC` vs `VERIFIED`)** | Tingkatan dompet penjual. `BASIC` dirancang berbatas penarikan maksimal **Rp 5.000.000/bulan** (`monthlyWithdrawalLimit`); `VERIFIED` tidak memiliki batas bulanan (`null`). *Catatan kode aktual*: upgrade `BASIC` → `VERIFIED` bersifat satu arah (race condition `APPROVE`/`REJECT` KYC dapat meninggalkan toko `REJECTED`/`ACTIVE_BASIC` dengan dompet `VERIFIED`), `WithdrawalService` hanya memeriksa `wallet.tier`, dan `monthlyWithdrawnAmount` belum di-increment. | `src/prisma/vendor/schema.prisma` |
| **Double-Entry Ledger** | Prinsip akuntansi di mana setiap perubahan angka saldo pada `seller_wallets` WAJIB menghasilkan 1 baris catatan mutasi immutable (`CREDIT` / `DEBIT`) di tabel `wallet_transactions` dalam transaksi DB yang sama. | `src/modules/vendor/service/wallet.service.ts` |
| **Pessimistic Row Lock (`FOR UPDATE`)** | Penguncian baris PostgreSQL (`SELECT ... FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE`) di dalam Prisma `$transaction` untuk mencegah *race condition* penarikan dana ganda secara paralel. | `src/modules/vendor/service/wallet.service.ts` |
| **Escrow Settlement** | Dana pembayaran pembeli ditahan oleh platform selama status `PAID` → `DELIVERED` (`order.paid` hanya dicatat di log). Dana baru masuk ke `seller_wallets` saat event `suborder.completed` diterima secara idempoten. | `src/modules/vendor/service/vendor-event.handler.ts` |
| **Platform Voucher Subsidy** | Diskon voucher milik platform yang 100% ditanggung oleh Larisin — **tidak pernah** memotong *Net Payout* penjual (`Subtotal + ShippingCost - AdminFee`). | `src/modules/vendor/service/vendor-event.handler.ts` |
| **Mandatory Buffer Balance** | Saldo mengendap wajib sebesar **Rp 600.000** yang tidak boleh ditarik sebagai jaminan komplain/penyesuaian ongkir (`balance >= amount + 600.000`). | `src/modules/vendor/service/withdrawal.service.ts` |
| **`frozenBalance`** | Bagian saldo dompet yang sedang dibekukan sementara karena ada tiket penarikan dana berstatus `PENDING_REVIEW` atau `PROCESSING`. Dikembalikan 100% ke `balance` jika batal/ditolak/gagal. | `src/prisma/vendor/schema.prisma` |
| **Daily Anti-Smurfing Threshold** | Batas kumulatif penarikan harian **Rp 10.000.000/hari**. Total ≤ Rp 10 juta masuk jalur *Express* (`PROCESSING` → langsung `payout.initiate`); > Rp 10 juta masuk jalur *Regular* (`PENDING_REVIEW`, butuh persetujuan Admin Finance). | `src/modules/vendor/service/withdrawal.service.ts` |
| **Midtrans IRIS Disbursement** | Layanan transfer antar-bank otomatis yang dijalankan oleh `PaymentModule` setelah menerima event `payout.initiate`. Biaya transfer default **Rp 5.000** (`MIDTRANS_IRIS_DISBURSEMENT_FEE`) ditanggung penjual; kegagalan mengembalikan 100% `grossAmount`. | `src/modules/vendor/service/withdrawal.service.ts` |
| **48-Hour Bank Cooling-Off** | Masa tunggu keamanan 48 jam (`status: ACTIVE`, `activeAt = verifiedAt + 48h`) di environment `production` setelah rekening bank baru diverifikasi OTP sebelum rekening tersebut berstatus `READY` untuk penarikan dana. | `src/modules/vendor/service/bank-account.service.ts` |
| **`BankAccountChangeLog`** | Tabel audit immutable yang merekam seluruh perubahan rekening bank (`ADDED`, `OTP_SENT`, `OTP_VERIFIED`, `OTP_FAILED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`, `UNBLOCKED_BY_ADMIN`). | `src/prisma/vendor/schema.prisma` |

---

## 3. Istilah Staf Toko, RBAC & Audit Aktivitas

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **`ShopMember` & Double-Job** | Entitas keanggotaan staf toko dengan kunci unik gabungan `@@unique([shopId, userId])`. Satu pengguna dapat bekerja di lebih dari satu toko secara legal dengan isolasi izin per `shopId` (`tenant_permissions[shopId]`). | `src/prisma/vendor/schema.prisma` |
| **5 Preset Vendor Roles** | Lima peran sistem bawaan toko: `Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, dan `Keuangan Toko`. | `src/modules/vendor/domain/vendor-preset-roles.ts` |
| **Custom Tenant Role Governance** | Aturan pembuatan peran khusus per toko (default global `PlatformSettings`: **10 peran/toko**, dapat di-override per toko lewat `Shop.maxCustomRolesQuota`, tersimpan di `UserModule` via `USER_CONTRACT`): isolasi namespace per `shopId`, larangan menamai ulang 8 *Reserved System Roles*, dan pembatasan pada whitelist 17 izin. | `src/modules/vendor/service/vendor-staff.service.ts` |
| **System-Guarded Permissions** | Dua izin super-sensitif toko (`wallet:bank:manage` dan `staff:manage`) serta seluruh izin Global Admin yang **dilarang keras** dimasukkan ke custom role agar hanya dimiliki `Vendor Owner`. | `src/modules/vendor/service/vendor-staff.service.ts` |
| **Dual-Path Staff Invitation** | Alur undangan staf dengan token SHA-256: jika email belum terdaftar (`userExists: false`), staf mendaftar + auto-login `b2b-portal` via `POST .../activate`; jika sudah punya akun (`userExists: true`), staf login lalu menyetujui via `POST .../accept`. | `src/modules/vendor/service/vendor-staff.service.ts` |
| **`ShopAuditPublisher` & `ShopActivityLog`** | Publisher event asinkron `vendor.activity.logged` yang menyimpan log aktivitas toko (produk, promo, order, staf, toko, keuangan) beserta snapshot aktor dan diff `{ before, after }` ke PostgreSQL dengan retensi 180 hari. | `src/core/audit/shop-audit.publisher.ts` |
| **Chunked Rolling Purge** | Mekanisme pembersihan audit log harian (`VendorMaintenanceScheduler`, 02:30, Redis lock 1.800s) yang menghapus data lebih tua dari 180 hari per 2.000 baris dengan jeda 100ms agar tidak mengunci tabel PostgreSQL. | `src/modules/vendor/service/vendor-maintenance.scheduler.ts` |
