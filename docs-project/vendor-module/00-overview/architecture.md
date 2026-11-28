---
title: Arsitektur Sistem & Topologi Modul Vendor
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/modules/vendor/repository/vendor-prisma.service.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Arsitektur Sistem & Topologi Modul Vendor

Dokumen ini menjelaskan filosofi desain, *mental model* bagi junior developer, diagram C4 (Container & Component), siklus hidup HTTP request, matriks komunikasi lintas modul (sinkron, asinkron, dan *scheduled jobs*), serta batas kegagalan infrastruktur (*failure-mode boundaries*) pada **Vendor Module** di **Larisin Monolith**.

---

## 1. Mental Model untuk Junior Developer ("Mengapa Dirancang Seperti Ini?")

Modul Vendor bukan sekadar CRUD profil toko — modul ini memegang **uang riil penjual (*fintech ledger*)**, **dokumen identitas sensitif (KTP/NPWP)**, dan **akses multi-staf per toko**. Pahami 6 prinsip arsitektur utamanya:

1. **Database-per-Module (`larisin_vendors`)**: Modul Vendor memiliki database PostgreSQL tersendiri (`VENDOR_DATABASE_URL`) dan Prisma Client terpisah (`@prisma/client-vendor`). Modul lain (`Order`, `ProductCatalog`, `Chat`) tidak pernah meng-query tabel `shops` atau `seller_wallets` secara langsung — semuanya melalui `VENDOR_CONTRACT`.
2. **Hybrid Shop Tier & Centralized Onboarding Policy**: Penjual baru bisa langsung mendaftar (`ACTIVE_BASIC` + `PENDING_REVIEW`) dengan dompet `BASIC` berlimit penarikan Rp 5.000.000/bulan, lalu naik ke `ACTIVE_VERIFIED` (`VERIFIED`, tanpa batas bulanan) setelah KYC disetujui Admin (*catatan kode aktual*: upgrade `SellerWallet` masih bersifat satu arah tanpa downgrade otomatis saat `REJECT`/`ACTIVE_BASIC`/`SUSPENDED` maupun *optimistic locking*, dan `monthlyWithdrawnAmount` belum di-increment — lihat [Security Backlog](../40-security/security-controls.md)). Seluruh status onboarding diputuskan oleh satu sumber kebenaran `VendorOnboardingPolicy` via `GET /api/v1/vendors/me/onboarding`, sehingga B2C dan B2B tidak perlu menebak status dari JWT.
3. **Double-Entry Financial Ledger + Pessimistic Row Lock**: Setiap perubahan saldo pada `seller_wallets` WAJIB memakai tipe presisi tinggi `Decimal(15, 2)`, dikunci barisnya dengan `SELECT ... FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE` di dalam Prisma `$transaction`, dan selalu mencatat baris mutasi immutable di `wallet_transactions` dengan `referenceId` unik (*idempotency*).
4. **Delegasi Eksekusi Payout ke `PaymentModule` (Separation of Concerns)**: `VendorModule` bertanggung jawab atas aturan bisnis penarikan dana (OTP, buffer Rp 600.000, limit BASIC, anti-smurfing Rp 10.000.000, pembekuan saldo `frozenBalance`), lalu memancarkan event `payout.initiate`. Urusan panggilan API Midtrans IRIS, tanda tangan SHA-512, dan webhook `POST /api/v1/payments/webhook/iris` 100% ditangani oleh `PaymentModule` yang kemudian mengembalikan hasil via event `payout.queued`, `payout.completed`, atau `payout.failed`.
5. **Multi-Tenant Staff Sub-Accounts & Strict Portal Segregation**: Satu toko dapat dikelola pemilik (`Vendor Owner`) beserta staf dengan 5 preset role atau custom role per toko (`shop_members` ber-constraint `@@unique([shopId, userId])` sehingga mendukung *double-job* lintas toko). Di sisi lain, **Platform Admin/Staff** dilarang keras memiliki toko atau mengakses rute tenant (`403 SELLER_CENTER_NOT_ELIGIBLE` / `SHOP_ACCESS_DENIED` / `INSUFFICIENT_PERMISSION`).
6. **Jejak Audit di PostgreSQL, Media Biner di File Gateway**: Aktivitas operasional toko dicatat secara asinkron via `ShopAuditPublisher` ke tabel PostgreSQL `shop_activity_logs` (retensi 180 hari + *chunked purge cron*) agar dapat difilter dan diekspor XLSX/CSV. MinIO/File Gateway hanya digunakan untuk berkas biner (KTP, NPWP, logo, banner).

---

## 2. Diagram C4 Container

```mermaid
flowchart TD
    subgraph Clients ["Klien Eksternal"]
        B2C["Storefront B2C<br/>(Daftar Toko & Profil Publik)"]
        B2B["Seller Center B2B<br/>(Dashboard, Wallet, Staff, KYC)"]
        ADM["Admin Portal<br/>(Review KYC, Approval Withdrawal)"]
    end

    subgraph Monolith ["Larisin Monolith (NestJS 12 + Fastify : PORT 8010 / fallback 8000)"]
        subgraph CoreLayer ["Core Layer (/api/v1)"]
            RL["ApiRateLimitGuard (APP_GUARD)"]
            RI["ResponseInterceptor (Envelope / StreamableFile)"]
            GEF["GlobalExceptionFilter (Error + Retry-After)"]
        end

        subgraph VendorCtx ["Vendor Module Bounded Context (10 Controllers)"]
            ShopSvc["VendorService + OnboardingPolicy<br/>+ VendorRoleReconciler"]
            StaffSvc["VendorStaffService + ShopAuditPublisher<br/>+ VendorMaintenanceScheduler"]
            FinSvc["WalletService + BankAccountService<br/>+ WithdrawalService + WithdrawalCron"]
            MediaCtrl["VendorMediaController &<br/>Shared MediaController"]
            StockSvc["ProductStockService"]
            VContract["VENDOR_CONTRACT (IVendorContract)"]
        end

        subgraph PeerModules ["Modul Domain Tetangga"]
            UserMod["User & Auth Module"]
            OrderMod["Order Module (PlatformSettings & Orders)"]
            PayMod["Payment Module (Midtrans IRIS)"]
            ProdMod["Product Catalog Module"]
            NotifMod["Notification Module (OtpService)"]
            ChatMod["Chat Module"]
        end
    end

    subgraph Infra ["Infrastruktur Penyimpanan"]
        PG[("PostgreSQL 16<br/>DB: larisin_vendors (Pool Max: 3)")]
        REDIS[("Redis DB 0<br/>Idempotency, Lock, OTP, Rate Limit")]
        FG["File Gateway :8001<br/>(MinIO/S3 + WebP)"]
    end

    Clients -->|"HTTPS + Cookie / Bearer + x-shop-id"| CoreLayer
    CoreLayer --> VendorCtx
    ShopSvc -->|"USER_CONTRACT"| UserMod
    StaffSvc -->|"USER_CONTRACT & PLATFORM_SETTINGS_CONTRACT"| UserMod
    StaffSvc -->|"PLATFORM_SETTINGS_CONTRACT"| OrderMod
    FinSvc -->|"Event: payout.initiate"| PayMod
    PayMod -->|"Event: payout.queued / completed / failed"| FinSvc
    OrderMod -->|"Event: suborder.completed & order.paid"| FinSvc
    OrderMod -->|"VENDOR_CONTRACT"| VContract
    ProdMod -->|"VENDOR_CONTRACT & ShopAuditPublisher"| VendorCtx
    ChatMod -->|"VENDOR_CONTRACT"| VContract
    FinSvc -->|"OtpService & Events"| NotifMod
    VendorCtx -->|"Prisma 7 (@prisma/adapter-pg)"| PG
    VendorCtx -->|"ioredis"| REDIS
    MediaCtrl -->|"VENDOR_FILE_GATEWAY_TOKEN"| FG
```

---

## 3. Diagram C4 Component (Clean Architecture Layering)

```mermaid
flowchart LR
    REQ["HTTP Request"] --> CTRL["10 Controllers<br/>(Vendor, AdminVendor, VendorMedia,<br/>VendorStaff, Wallet, Withdrawal,<br/>AdminWithdrawal, BankAccount,<br/>AdminBankAccount, ProductStock)"]
    CTRL --> GUARDS["Guards & ValidationPipe<br/>(JwtAuthGuard, ShopOwnershipGuard,<br/>PermissionsGuard, MediaUploadRateLimiter,<br/>DTOs + @IsSafeStorageUrl)"]
    GUARDS --> DOMAIN["Domain Policies & Presenters<br/>(VendorOnboardingPolicy,<br/>VENDOR_PRESET_ROLES, ShopPresenter)"]
    DOMAIN --> SVC["Services, Handlers & Crons<br/>(VendorService, VendorStaffService,<br/>WalletService, BankAccountService,<br/>WithdrawalService, VendorRoleReconciler,<br/>VendorEventHandler, WithdrawalCron,<br/>VendorMaintenanceScheduler)"]
    SVC --> DATA["Data & Integration<br/>(VendorPrismaService, RedisService,<br/>FileUploaderService, ReportExporterService,<br/>USER_CONTRACT, PLATFORM_SETTINGS_CONTRACT)"]
    SVC --> OUT["Outbound<br/>(EventEmitter2 16 Events &<br/>VENDOR_CONTRACT 5 Methods)"]
```

---

## 4. Siklus Hidup Request HTTP (Request Lifecycle Pipeline)

```mermaid
flowchart LR
    A["1. Fastify Adapter<br/>(Cookie + Multipart 50MB)"] --> B["2. CORS Middleware<br/>(allowedHeaders: x-shop-id, idempotency-key)"]
    B --> C["3. ApiRateLimitGuard<br/>(transactional_write 30/m,<br/>mutation 90/m, public_read 240/m)"]
    C --> D["4. JwtAuthGuard<br/>(HS256 + aud check)"]
    D --> E["5. ShopOwnershipGuard<br/>(Portal Segregation + Owner/Tenant check)"]
    E --> F["6. PermissionsGuard<br/>(Portal Segregation -> Tenant(shopId) -> SuperAdmin -> Global -> Step 5 Any-Tenant Fallback)"]
    F --> G["7. ValidationPipe<br/>(whitelist + transform)"]
    G --> H["8. Controller & Service<br/>(Prisma Tx / Redis / Events)"]
    H -->|"JSON"| I["9a. ResponseInterceptor<br/>(Envelope + optional summary)"]
    H -->|"StreamableFile"| J["9b. Raw Binary Export<br/>(XLSX / CSV Bypass)"]
    H -->|"Exception"| K["9c. GlobalExceptionFilter<br/>(Error Envelope + Retry-After)"]
```

> [!WARNING] Implementation Note
>
> 1. Pada `ShopOwnershipGuard` (`src/modules/vendor/guards/shop-ownership.guard.ts:34-36`), jika `shopId` tidak ditemukan di database, guard mengembalikan `false` — yang oleh NestJS otomatis diubah menjadi `403 Forbidden` (bukan `404 SHOP_NOT_FOUND`).
> 2. Pada `PermissionsGuard` (`src/core/guards/permissions.guard.ts:108-110`), penguncian tenant (`tenant_permissions[shopId]`) hanya berjalan bila `extractShopId()` menemukan `shopId` di `params.shopId`, `body.shopId`, atau header `x-shop-id`. Jika `shopId` tidak ada (atau pada route global non-tenant), guard jatuh ke **Step 5 (*Any-Tenant Fallback*)** yang memindai seluruh `tenant_permissions` lintas toko — menyebabkan kebocoran lintas portal untuk permission `promotion:manage` dan `report:read` ke route global admin. Setiap route `isTenantSpecific: true` wajib memastikan `shopId` selalu dikirim (atau memverifikasi `actor.tenantPermissions[targetShopId]` di service).
> 3. Selain itu, 3 endpoint pada `AdminBankAccountController` saat ini belum memasang `JwtAuthGuard` maupun `PermissionsGuard` (detail seluruh celah di [40-security/permission-catalog.md](../40-security/permission-catalog.md) dan [40-security/security-controls.md](../40-security/security-controls.md)).

---

## 5. Matriks Komunikasi Lintas Modul

### A. Komunikasi Sinkron (In-Process DI Contracts)

| Arah | Token / Service | Modul Terkait | Kegunaan Utama |
|---|---|---|---|
| **Exported** | `VENDOR_CONTRACT` (`IVendorContract`) | `OrderModule`, `ProductCatalogModule`, `ChatModule` | `getShopById`, `getShopDetails`, `getShopsDetailsBatch`, `searchShops`, `countShops` |
| **Exported** | `ShopAuditPublisher` | `ProductCatalogModule` (+ internal `VendorModule`) | Mencatat aktivitas toko (produk, promo, toko, staf, keuangan) secara seragam ke `shop_activity_logs` |
| **Exported** | `VendorStaffService` | Modul internal yang memerlukan resolusi konteks staf toko | Resolusi keanggotaan & peran staf |
| **Consumed** | `USER_CONTRACT` (`IUserContract`) | `UserModule` | Cek Portal Segregation, sinkronisasi role `Vendor Owner` / staf, CRUD custom tenant roles, `createStaffUser` |
| **Consumed** | `PLATFORM_SETTINGS_CONTRACT` | `OrderModule` (`forwardRef`) | `getEffectiveShopLimits` (kuota staf, kuota custom role, durasi undangan, retensi audit log) |
| **Consumed** | `AuthCookieService`, `TokenService`, `AuthClaimsService`, `OtpService`, `RedisService` | `AuthModule`, `NotificationModule` | Auto-login aktivasi staf, verifikasi Step-Up OTP rekening/withdrawal, Redis cache & lock |

### B. Komunikasi Asinkron & Scheduled Jobs

- **16 Emitted Events**: `vendor.created`, `vendor.verification_requested`, `vendor.approved`, `vendor.suspended`, `vendor.verified`, `vendor.verification_rejected`, `vendor.withdrawal_requested`, `payout.initiate`, `withdrawal.completed`, `vendor.withdrawal_success`, `vendor.withdrawal_failed`, `admin.withdrawal_sla_reminder` (*orphan*), `user.staff_invited`, `vendor.activity.logged`, `stock.check-active-orders` (`emitAsync`), `product-stock-depleted` (*orphan*).
- **6 Listened Events**: `order.paid` (log-only), `suborder.completed` (pencairan escrow ke `SellerWallet`), `payout.queued`, `payout.completed`, `payout.failed`, dan `vendor.activity.logged`.
- **2 Scheduled Jobs (`@Cron`)**:
  - `WithdrawalCronService` (`EVERY_HOUR`): Cek `PENDING_REVIEW` pada kelipatan 6 jam.
  - `VendorMaintenanceScheduler` (`0 30 2 * * *` harian): Expire undangan staf & *chunked purge* audit log 180 hari (2.000 baris/batch, Redis lock 1.800 detik).

Detail lengkap seluruh kontrak, payload event, dan cron tersedia di [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md).

---

## 6. Batas Kegagalan Infrastruktur (Failure-Mode Boundaries)

| Komponen | Perilaku Saat Gangguan | Dampak & Mitigasi |
|---|---|---|
| **PostgreSQL (`larisin_vendors`)** | **Fail-Closed**: Seluruh endpoint toko, wallet, bank, withdrawal, dan staff mengembalikan `500 INTERNAL_SERVER_ERROR`. | Pool terisolasi (`DB_POOL_MAX_VENDOR=3`) memastikan lonjakan query di modul lain tidak menguras koneksi Vendor. |
| **Redis DB 0** | **Hybrid**: `ApiRateLimitGuard` & `MediaUploadRateLimiter` otomatis **fallback ke bounded FIFO in-memory Map**; OTP & `VendorMaintenanceScheduler` lock **fail-closed**; `Idempotency-Key` registrasi di-bypass ke DB unique constraint `userId`. | Keamanan rate limit dan anti-duplikat toko (`@@unique([userId])`) tetap terjaga meski Redis terputus. |
| **File Gateway (`:8001`)** | **Fail-Closed untuk Upload**: Unggah KTP/NPWP/logo/banner gagal dengan error eksplisit, tanpa merusak data toko yang sudah ada (*orphan-safe*). | Klien cukup mengulang unggahan atau retry form JSON menggunakan URL yang sudah berhasil tersimpan. |
| **Midtrans IRIS (`PaymentModule`)** | **Fail-Safe Refund**: Jika eksekusi payout gagal atau timeout di `PaymentModule`, event `payout.failed` mengembalikan 100% `grossAmount` dari `frozenBalance` ke `balance` disertai ledger `CREDIT` (`payout-failed-{id}`). | Tidak ada dana penjual yang hilang (*zero lost funds*). |
