---
title: ERD & Kamus Data Relasional Vendor Module
module: vendor-module
doc_type: reference
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/vendor/schema.prisma
  - src/modules/vendor/repository/vendor-prisma.service.ts
  - src/core/database/database-pool.helper.ts
  - .env.example
---

# ERD & Kamus Data Relasional Vendor Module

Dokumen ini merupakan spesifikasi *code-verified* untuk seluruh **10 tabel relasional** dan **11 enum** pada database PostgreSQL khusus Vendor Module (`larisin_vendors`, environment variable `VENDOR_DATABASE_URL`, skema PostgreSQL `public`, output Prisma Client `@prisma/client-vendor`).

> **Catatan Tipe Data Prisma 7 → PostgreSQL**: Kolom `String` tanpa atribut dipetakan ke **`TEXT`**, `DateTime` dipetakan ke **`TIMESTAMP(3)`** (UTC), `Json` ke **`JSONB`**, dan seluruh kolom moneter pada `seller_wallets`, `wallet_transactions`, serta `withdrawals` secara eksplisit memakai **`DECIMAL(15, 0)`** (`@db.Decimal(15, 0)`, Zero-Decimal IDR) guna menjamin tidak ada pecahan sen.

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    shops ||--o{ shop_couriers : "1:N (Cascade)"
    shops ||--o| seller_wallets : "1:1 (Cascade)"
    shops ||--o{ withdrawals : "1:N (Cascade)"
    shops ||--o{ shop_bank_accounts : "1:N (Cascade)"
    shops ||--o{ bank_account_change_logs : "1:N (Cascade)"
    shops ||--o{ shop_members : "1:N (Cascade)"
    shops ||--o{ shop_staff_invitations : "1:N (Cascade)"
    shops ||--o{ shop_activity_logs : "1:N (Cascade)"

    seller_wallets ||--o{ wallet_transactions : "1:N (Cascade)"
    seller_wallets ||--o{ withdrawals : "1:N (Cascade)"

    shop_bank_accounts ||--o{ withdrawals : "1:N (Optional FK)"
    shop_bank_accounts ||--o{ bank_account_change_logs : "1:N (SetNull)"

    shops {
        TEXT id PK "cuid()"
        TEXT userId UK "ref ke DB larisin_users"
        TEXT name
        TEXT slug UK
        ShopStatus status "default: ACTIVE_BASIC"
        VerificationStatus verificationStatus "default: UNVERIFIED"
        TEXT documentKtpUrl "nullable (PII-Sensitif)"
        TEXT documentNpwpUrl "nullable (PII-Sensitif)"
        INT maxStaffQuota "nullable"
        INT maxCustomRolesQuota "nullable"
    }

    shop_couriers {
        TEXT id PK "cuid()"
        TEXT shopId FK "unique(shopId, courierName)"
        CourierName courierName
        BOOLEAN isActive "default: true"
    }

    seller_wallets {
        TEXT id PK "cuid()"
        TEXT shopId UK,FK
        WalletTier tier "BASIC | VERIFIED"
        DECIMAL balance "Decimal(15,0)"
        DECIMAL frozenBalance "Decimal(15,0)"
        DECIMAL totalEarnings "Decimal(15,0)"
        DECIMAL totalWithdrawn "Decimal(15,0)"
        DECIMAL monthlyWithdrawalLimit "nullable Decimal(15,0)"
        DECIMAL monthlyWithdrawnAmount "Decimal(15,0)"
        TEXT currentMonthYear "nullable YYYY-MM"
    }

    wallet_transactions {
        TEXT id PK "cuid()"
        TEXT walletId FK
        TransactionType transactionType "CREDIT | DEBIT"
        DECIMAL amount "Decimal(15,0)"
        TEXT description
        TEXT referenceId UK "nullable idempotency key"
        TIMESTAMP createdAt
    }

    withdrawals {
        TEXT id PK "cuid()"
        TEXT walletId FK
        TEXT shopId FK
        DECIMAL amount "Decimal(15,0)"
        WithdrawalStatus status "default: PENDING"
        TEXT shopBankAccountId FK "nullable"
        TEXT bankCode
        TEXT bankAccountNumber
        TEXT bankAccountName
        TEXT referenceNumber "nullable IRIS ref"
    }

    shop_bank_accounts {
        TEXT id PK "cuid()"
        TEXT shopId FK
        TEXT bankCode
        TEXT bankName
        TEXT bankAccountNumber "PII-Sensitif"
        TEXT bankAccountName "PII-Umum"
        BankAccountStatus status "default: PENDING_VERIFICATION"
        BOOLEAN isPrimary "default: false"
        BOOLEAN isBlocked "default: false"
        TIMESTAMP activeAt "nullable (48h cooling-off)"
    }

    bank_account_change_logs {
        TEXT id PK "cuid()"
        TEXT shopId FK
        TEXT bankAccountId FK "nullable"
        BankAccountAction action
        TEXT performedBy
        TEXT performedByRole
        JSONB metadata "nullable"
        TIMESTAMP createdAt
    }

    shop_members {
        TEXT id PK "cuid()"
        TEXT shopId FK "unique(shopId, userId)"
        TEXT userId "ref ke DB larisin_users"
        TEXT roleId "ref ke Role TENANT"
        TEXT roleNameSnapshot
        BOOLEAN isOwner "default: false"
        ShopMemberStatus status "default: ACTIVE"
    }

    shop_staff_invitations {
        TEXT id PK "cuid()"
        TEXT shopId FK
        TEXT email "PII-Umum"
        TEXT name "PII-Umum"
        TEXT roleId
        TEXT tokenHash UK "SHA-256"
        StaffInvitationStatus status "default: PENDING"
        TIMESTAMP expiresAt
    }

    shop_activity_logs {
        TEXT id PK "cuid()"
        TEXT shopId FK
        TEXT actorUserId
        TEXT actorNameSnapshot
        TEXT actorEmailSnapshot "PII-Umum"
        TEXT actorRoleSnapshot
        ActivityLogCategory category
        TEXT action
        JSONB changes "before/after diff"
        TIMESTAMP createdAt
    }
```

---

## 2. Daftar Lengkap 11 Prisma Enums

| Enum | Nilai Valid | Penggunaan |
|---|---|---|
| `ShopStatus` | `ACTIVE_BASIC`, `ACTIVE_VERIFIED`, `SUSPENDED`, `INACTIVE` | Status operasional utama `shops.status` |
| `VerificationStatus` | `UNVERIFIED`, `PENDING_REVIEW`, `VERIFIED`, `REJECTED` | Status verifikasi KYC `shops.verificationStatus` |
| `CourierName` | `JNE`, `J_T`, `SICEPAT`, `TIKI`, `POS`, `GRAB`, `GOJEK` | Pilihan 7 kurir pengiriman pada `shop_couriers` |
| `WalletTier` | `BASIC`, `VERIFIED` | Tingkat limit penarikan bulanan pada `seller_wallets` |
| `TransactionType` | `CREDIT`, `DEBIT` | Arah mutasi ledger pada `wallet_transactions` |
| `WithdrawalStatus` | `PENDING`, `PENDING_REVIEW`, `APPROVED`, `PROCESSING`, `SUCCESS`, `REJECTED`, `CANCELLED` | State machine tiket pencairan pada `withdrawals` |
| `BankAccountStatus` | `PENDING_VERIFICATION`, `ACTIVE`, `READY`, `INACTIVE`, `BLOCKED` | Siklus hidup keamanan `shop_bank_accounts` |
| `BankAccountAction` | `ADDED`, `OTP_SENT`, `OTP_VERIFIED`, `OTP_FAILED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`, `UNBLOCKED_BY_ADMIN` | Jenis aksi audit pada `bank_account_change_logs` |
| `ShopMemberStatus` | `ACTIVE`, `SUSPENDED`, `REVOKED` | Status keanggotaan staf pada `shop_members` |
| `StaffInvitationStatus` | `PENDING`, `ACCEPTED`, `EXPIRED`, `CANCELLED` | Status tiket undangan pada `shop_staff_invitations` |
| `ActivityLogCategory` | `PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `SHOP`, `FINANCE` | Kategori filter log pada `shop_activity_logs` |

---

## 3. Kamus Data Per Tabel (Dengan Klasifikasi PII UU PDP)

Klasifikasi mengacu pada **UU PDP (UU No. 27/2022)**: **PII-Sensitif** (dokumen identitas KTP/NPWP & nomor rekening), **PII-Umum** (nama/email/alamat/IP/UA), dan **Non-PII**.

### A. Tabel `shops` (Model `Shop`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id` | `String` (`TEXT`) | PK, `@default(cuid())` | Non-PII | ID toko (`shp_...` / CUID) |
| `userId` | `String` (`TEXT`) | `UNIQUE`, Indexed | Non-PII | ID pemilik utama di DB `larisin_users` (1 user maks 1 toko milik sendiri) |
| `name`, `slug` | `String` (`TEXT`) | `slug` `UNIQUE` | Non-PII | Nama toko & slug URL ramah SEO (diberi akhiran acak jika bentrok) |
| `description`, `category` | `String?` (`TEXT`) | `NULL` | Non-PII | Deskripsi toko & kategori (`ELECTRONICS`, `FASHION`, dll.) |
| `status`, `verificationStatus` | `ShopStatus`, `VerificationStatus` | `ACTIVE_BASIC`, `UNVERIFIED` | Non-PII | Status operasional & KYC (`register` langsung set `PENDING_REVIEW` bila KTP disertakan) |
| `documentKtpUrl`, `documentNpwpUrl` | `String?` (`TEXT`) | `NULL` | **PII-Sensitif** | URL tervalidasi dokumen KYC di File Gateway |
| `logoUrl`, `bannerUrl` | `String?` (`TEXT`) | `NULL` | Non-PII | URL media branding toko |
| `address`, `city`, `cityCode`, `shippingGatewayCityId`, `province`, `postalCode` | `String?` (`TEXT`) | `NULL` | PII-Umum | Alamat pengambilan paket (*pickup*) & mapping ongkir. Kolom `shippingGatewayCityId` dikonsumsi oleh `OrderModule` (`ShippingController` & `ParentOrderService`, fallback `'501'`) sebagai kota asal untuk mock `InternalShippingService` |
| `latitude`, `longitude` | `Float?` (`DOUBLE PRECISION`) | `NULL` | PII-Umum | Koordinat geolokasi toko untuk kurir instan |
| `bankCode`, `bankAccountNumber`, `bankAccountName` | `String?` (`TEXT`) | `NULL` | **PII-Sensitif** | **DEPRECATED**: Jangan dipakai untuk fitur baru; gunakan `shop_bank_accounts` |
| `rejectionReason`, `verifiedAt`, `verifiedBy` | `String?`, `DateTime?`, `String?` | `NULL` | Non-PII | Jejak keputusan verifikasi Admin |
| `maxStaffQuota`, `maxCustomRolesQuota` | `Int?` (`INTEGER`) | `NULL` | Non-PII | Override kuota per toko (`NULL` fallback ke `PlatformSettings`) |
| `createdAt`, `updatedAt` | `DateTime` (`TIMESTAMP(3)`) | `now()`, `@updatedAt` | Non-PII | Audit timestamp UTC |

### B. Tabel `shop_couriers` (Model `ShopCourier`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId` | `String` (`TEXT`) | PK, FK → `shops.id` (Cascade) | Non-PII | Relasi kurir milik toko |
| `courierName` | `CourierName` | `@@unique([shopId, courierName])` | Non-PII | Salah satu dari 7 kurir yang didukung |
| `isActive` | `Boolean` | `@default(true)` | Non-PII | Status aktif/nonaktif kurir pada toko tersebut |
| `createdAt`, `updatedAt` | `DateTime` | `now()`, `@updatedAt` | Non-PII | Audit timestamp |

### C. Tabel `seller_wallets` (Model `SellerWallet`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId` | `String` (`TEXT`) | PK, `shopId` `UNIQUE` FK → `shops.id` | Non-PII | Relasi `1:1` dompet per toko |
| `tier` | `WalletTier` | `@default(BASIC)` | Non-PII | `BASIC` (limit Rp 5.000.000/bulan) atau `VERIFIED` (tanpa batas bulanan). *Catatan kode aktual*: upgrade `BASIC` → `VERIFIED` bersifat satu arah (tidak otomatis turun saat `verifyShop(REJECT)` atau `approveShop(ACTIVE_BASIC/SUSPENDED)`) |
| `balance` | `Decimal` (`DECIMAL(15,0)`) | `@default(0)` | Non-PII | Saldo tersedia kotor (belum dikurangi mandatory buffer Rp 600.000) |
| `frozenBalance` | `Decimal` (`DECIMAL(15,0)`) | `@default(0)` | Non-PII | Dana yang dibekukan selama ada penarikan `PENDING_REVIEW` / `PROCESSING` |
| `totalEarnings`, `totalWithdrawn` | `Decimal` (`DECIMAL(15,0)`) | `@default(0)` | Non-PII | Akumulator historis pemasukan escrow & total dana berhasil ditarik |
| `monthlyWithdrawalLimit` | `Decimal?` (`DECIMAL(15,0)`) | `NULL` (`5000000` saat `BASIC`) | Non-PII | Limit bulanan; diubah menjadi `NULL` saat KYC disetujui (*satu arah* — tidak di-reset kembali ke `5000000` saat penolakan/suspensi, dan `WithdrawalService` hanya memeriksa `wallet.tier` tanpa `shop.verificationStatus`) |
| `monthlyWithdrawnAmount`, `currentMonthYear` | `Decimal(15,0)`, `String?` | `@default(0)`, `NULL` | Non-PII | Pelacak akumulasi penarikan bulan berjalan (`YYYY-MM`) untuk reset bulanan (*catatan kode aktual*: belum di-increment oleh `WithdrawalService`) |
| `createdAt`, `updatedAt` | `DateTime` | `now()`, `@updatedAt` | Non-PII | Audit timestamp |

### D. Tabel `wallet_transactions` (Model `WalletTransaction`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `walletId` | `String` (`TEXT`) | PK, FK → `seller_wallets.id` (Cascade) | Non-PII | Baris ledger immutable |
| `transactionType` | `TransactionType` | `CREDIT` \| `DEBIT` | Non-PII | `CREDIT` (settlement order / refund payout) atau `DEBIT` (pencairan dana) |
| `amount` | `Decimal` (`DECIMAL(15,0)`) | `NOT NULL` | Non-PII | Nominal mutasi bilangan bulat IDR selalu bernilai positif |
| `description` | `String` (`TEXT`) | `NOT NULL` | Non-PII | Keterangan manusiawi untuk tampilan mutasi penjual |
| `referenceId` | `String?` (`TEXT`) | `UNIQUE`, Indexed | Non-PII | Kunci idempoten (contoh: `subOrderId`, `payout-failed-{withdrawalId}`) |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Timestamp pencatatan ledger (tanpa `updatedAt` karena immutable) |

### E. Tabel `withdrawals` (Model `Withdrawal`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `walletId`, `shopId` | `String` (`TEXT`) | PK, FKs (Cascade) | Non-PII | Tiket penarikan dana |
| `amount` | `Decimal` (`DECIMAL(15,0)`) | `NOT NULL` | Non-PII | Nominal penarikan kotor (*gross*, bilangan bulat IDR sebelum potong biaya IRIS Rp 5.000) |
| `status` | `WithdrawalStatus` | `@default(PENDING)` | Non-PII | Status alur pencairan |
| `shopBankAccountId` | `String?` (`TEXT`) | Optional FK → `shop_bank_accounts.id` | Non-PII | Referensi rekening tujuan |
| `bankCode`, `bankAccountNumber`, `bankAccountName` | `String` (`TEXT`) | `NOT NULL` | **PII-Sensitif** | Snapshot data rekening saat tiket dibuat (immutable terhadap ubah rekening nanti) |
| `adminNotes`, `processedAt`, `processedBy`, `proofUrl`, `referenceNumber` | `String?` / `DateTime?` | `NULL` | Non-PII | Catatan finance admin, bukti transfer, & `reference_no` dari Midtrans IRIS |
| `createdAt`, `updatedAt` | `DateTime` | `now()`, `@updatedAt` | Non-PII | Audit timestamp |

### F. Tabel `shop_bank_accounts` & `bank_account_change_logs`

**`shop_bank_accounts`:**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId` | `String` (`TEXT`) | PK, FK → `shops.id` (Cascade) | Non-PII | Maks 3 rekening non-inactive/non-blocked per toko |
| `bankCode`, `bankName`, `bankAccountNumber`, `bankAccountName` | `String` (`TEXT`) | `NOT NULL` | **PII-Sensitif** | Detail rekening; dimasking `***XXXX` pada API vendor |
| `status` | `BankAccountStatus` | `@default(PENDING_VERIFICATION)` | Non-PII | `PENDING_VERIFICATION` → `ACTIVE` (cooling-off 48h prod) → `READY` |
| `isPrimary`, `isBlocked`, `blockedReason` | `Boolean`, `Boolean`, `String?` | `false`, `false`, `NULL` | Non-PII | Flag rekening utama & blokir fraud oleh admin |
| `verifiedAt`, `activeAt`, `verifiedByOtp` | `DateTime?`, `DateTime?`, `Boolean` | `NULL`, `NULL`, `false` | Non-PII | Waktu lolos OTP & waktu berakhirnya masa cooling-off 48 jam |
| `addedByIp`, `lastUsedAt`, `deactivatedAt`, `createdAt`, `updatedAt` | `String?` / `DateTime` | — | PII-Umum | IP pendaftar & jejak siklus hidup rekening |

**`bank_account_change_logs`:**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId`, `bankAccountId` | `String`, `String`, `String?` | PK, FK (Cascade / SetNull) | Non-PII | Jejak audit immutable per mutasi rekening |
| `action`, `performedBy`, `performedByRole` | `BankAccountAction`, `String`, `String` | `NOT NULL` | Non-PII | Jenis aksi & identitas pelaku |
| `ipAddress`, `userAgent`, `metadata` | `String?`, `String?`, `Json?` | `NULL` | PII-Umum | Metadata forensik & detail tambahan (`JSONB`) |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu aksi |

### G. Tabel Staf & Audit (`shop_members`, `shop_staff_invitations`, `shop_activity_logs`)

**`shop_members`:**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId`, `userId` | `String` (`TEXT`) | PK, `@@unique([shopId, userId])` | Non-PII | Mendukung *double-job* staf lintas toko secara terisolasi |
| `roleId`, `roleNameSnapshot`, `jobTitle` | `String`, `String`, `String?` | `NOT NULL` / `NULL` | Non-PII | Referensi role TENANT di `UserModule` + snapshot nama role (di-cascade saat rename) |
| `isOwner`, `status`, `invitedBy` | `Boolean`, `ShopMemberStatus`, `String?` | `false`, `ACTIVE`, `NULL` | Non-PII | Penanda pemilik toko & status keanggotaan |
| `joinedAt`, `lastAccessAt`, `createdAt`, `updatedAt` | `DateTime` / `DateTime?` | `now()` | Non-PII | Timestamp keanggotaan |

**`shop_staff_invitations`:**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId`, `roleId`, `invitedBy` | `String` (`TEXT`) | PK, FK → `shops.id` (Cascade) | Non-PII | Metadata undangan staf |
| `email`, `name`, `jobTitle` | `String`, `String`, `String?` | `NOT NULL` / `NULL` | PII-Umum | Identitas calon staf |
| `tokenHash` | `String` (`TEXT`) | `UNIQUE` | **PII-Sensitif** | Hash SHA-256 dari 32-byte random hex token aktivasi |
| `status`, `expiresAt`, `acceptedAt`, `createdAt`, `updatedAt` | `StaffInvitationStatus`, `DateTime` | `PENDING` | Non-PII | Default masa berlaku 72 jam (`PlatformSettings`) |

**`shop_activity_logs`:**

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `shopId` | `String` (`TEXT`) | PK, FK → `shops.id` (Cascade) | Non-PII | Log aktivitas operasional toko (retensi 180 hari) |
| `actorUserId`, `actorNameSnapshot`, `actorEmailSnapshot`, `actorRoleSnapshot` | `String` (`TEXT`) | `NOT NULL` | PII-Umum | Snapshot pelaku saat kejadian agar histori tetap utuh walau staf keluar |
| `category`, `action` | `ActivityLogCategory`, `String` | `NOT NULL` | Non-PII | Kategori & kode aksi (mis. `SHOP_PROFILE_UPDATED`, `PRODUCT_CREATED`) |
| `targetType`, `targetId`, `targetLabel`, `changes` | `String?`, `Json?` | `NULL` | PII-Umum | Entitas target & diff `{ before, after }` |
| `ipAddress`, `userAgent`, `traceId`, `createdAt` | `String?`, `DateTime` | `now()` | PII-Umum | Forensik request & timestamp |

---

## 4. Strategi Indexing & Connection Pool PostgreSQL

### A. Index Utama (`schema.prisma`)

- `shops`: `@unique(userId)`, `@unique(slug)`, `@@index([userId])`, `@@index([status])`
- `shop_couriers`: `@@unique([shopId, courierName])`, `@@index([shopId])`
- `seller_wallets`: `@unique(shopId)`, `@@index([shopId])`
- `wallet_transactions`: `@unique(referenceId)`, `@@index([walletId])`, `@@index([referenceId])`
- `withdrawals`: `@@index([shopId])`, `@@index([status])`
- `shop_bank_accounts`: `@@index([shopId])`, `@@index([shopId, isPrimary])`, `@@index([shopId, status])`
- `bank_account_change_logs`: `@@index([shopId])`, `@@index([bankAccountId])`
- `shop_members`: `@@unique([shopId, userId])`, `@@index([shopId])`, `@@index([userId])`, `@@index([shopId, status])`
- `shop_staff_invitations`: `@unique(tokenHash)`, `@@index([shopId])`, `@@index([email])`, `@@index([shopId, status])`
- `shop_activity_logs`: `@@index([createdAt])` (mendukung *chunked purge*), `@@index([shopId, createdAt(sort: Desc)])`, `@@index([shopId, category, createdAt(sort: Desc)])`

### B. Konfigurasi Connection Pool (`VendorPrismaService`)

- **Env Var**: `VENDOR_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_vendors?schema=public"`
- **Asymmetric Pool**: `DB_POOL_MAX_VENDOR=3` (`defaultMax: 3` di `VendorPrismaService`), `DB_POOL_MIN_DEFAULT=1`
- **Timeouts**: `DB_POOL_IDLE_TIMEOUT_MS=30000`, `DB_POOL_CONNECTION_TIMEOUT_MS=5000`
- **Query Profiler**: `DB_SLOW_QUERY_THRESHOLD_MS=150` via `attachQueryPerformanceLogger(this, { moduleName: 'Vendor' })`
