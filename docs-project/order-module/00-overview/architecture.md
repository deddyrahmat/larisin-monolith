---
title: Arsitektur Sistem & Topologi Modul Order
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/order/domain/cart-availability.policy.ts
  - src/modules/order/presenter/cart.presenter.ts
  - src/modules/order/repository/order-prisma.service.ts
  - src/modules/order/service/order-event.handler.ts
  - src/modules/order/service/settings.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Arsitektur Sistem & Topologi Modul Order

Dokumen ini memaparkan filosofi desain, *mental model* untuk junior developer, diagram C4 (Container & Component), siklus hidup HTTP request, matriks komunikasi lintas modul (sinkron dan asinkron), serta batas kegagalan (*failure-mode boundaries*) pada **Order Module** di **Larisin Monolith**.

---

## 1. Mental Model untuk Junior Developer ("Mengapa Dirancang Seperti Ini?")

Modul Order adalah jembatan utama antara pembeli, penjual, dan aliran uang platform. Pahami 6 fondasi desainnya sebelum membaca `ParentOrderService` (6.267 baris kode):

1. **Analogi Food Court (`ParentOrder` vs `SubOrder`)**: Ketika pembeli memesan barang dari 3 toko berbeda sekaligus, sistem menerbitkan **1 `ParentOrder`** (satu invoice gabungan untuk 1 transaksi Midtrans) yang dipecah secara atomik menjadi **3 `SubOrder`** terpisah — masing-masing punya kurir, resi, status fulfillment, dan jendela komplain independen.
2. **Immutable Snapshots di Waktu Checkout**: Harga produk (`SubOrderItem.price`), nama/foto produk, alamat pengiriman, serta persentase komisi (`SubOrder.adminFeePercent`, default `2.0%` dari `PlatformSettings`) disalin permanen (*snapshot*) saat checkout. Perubahan harga produk atau alamat profil di kemudian hari **tidak pernah** mengubah histori invoice.
3. **100% Platform-Funded Voucher Subsidy**: Voucher resmi platform mengurangi tagihan pembeli (`buyerPaidAmount`), tetapi **tidak pernah mengurangi penghasilan bersih penjual** (`netPayoutAmount = subtotal + shippingCost - adminFeeAmount`). Platform menanggung 100% nilai diskon sebagai subsidi promosi.
4. **`sub_orders` sebagai Single Source of Truth (SSOT) GMV**: Analitik dan laporan finansial **WAJIB** mengagregasi dari `sub_orders` (bukan `parent_orders`). Jika 1 dari 3 toko dalam satu `ParentOrder` dibatalkan, GMV 2 toko lainnya tetap akurat.
5. **Pemisahan Status DB (`PACKED`) vs Presentasi UI B2C**: Database menyimpan status granular `PACKED` agar tim gudang penjual memiliki pelacakan SLA kemasan dan batas pembatalan 24 jam. Di sisi Storefront B2C, `PROCESSING` dan `PACKED` digabung secara visual menjadi *"Sedang Diproses Penjual"* agar pengalaman pembeli tetap sederhana.
6. **Transparansi Jalur Legacy & Zero-Cron Reality**: `OrderModule` masih menyimpan 3 tabel single-vendor lama (`Order`, `OrderItem`, `ShippingDetails`) di `OrderService`, memakai mock `InternalShippingService` untuk ongkir multi-store saat ini, dan belum memiliki `@Cron` scheduler — SLA sengketa 3×24 jam dievaluasi secara *lazy* saat penjual membuka daftar pesanan (`getShopOrders()`).

---

## 2. Diagram C4 Container

```mermaid
flowchart TD
    subgraph Clients ["Klien Eksternal"]
        B2C["Storefront B2C<br/>(Cart, Checkout, Promo, Orders, Dispute)"]
        B2B["Seller Center B2B<br/>(Fulfillment PACKED/SHIPPED, Dashboard, Export)"]
        ADM["Admin Portal<br/>(Orders, Mediation, Financial Reports, Settings)"]
    end

    subgraph Monolith ["Larisin Monolith (NestJS 12 + Fastify : PORT 8010 / fallback 8000)"]
        subgraph CoreLayer ["Core Layer (/api/v1)"]
            RL["ApiRateLimitGuard (APP_GUARD)"]
            RI["ResponseInterceptor (Envelope / StreamableFile)"]
            GEF["GlobalExceptionFilter (Error + Retry-After)"]
        end

        subgraph OrderCtx ["Order Module Bounded Context (12 Controller Classes)"]
            CartSvc["CartService"]
            ParentSvc["ParentOrderService<br/>(Checkout, Vouchers, Cancel, Dispute, Reports)"]
            ShipSvc["ShippingService + InternalShippingService<br/>+ ShippingGatewayClient (Legacy)"]
            SetSvc["SettingsService (PLATFORM_SETTINGS_CONTRACT)"]
            LegacySvc["OrderService (Legacy Single-Vendor)"]
            EvtHdl["OrderEventHandler (payment.success, stock.check)"]
            MediaCtrl["DisputeMediaController"]
            Contracts["ORDER_CONTRACT & PLATFORM_SETTINGS_CONTRACT"]
        end

        subgraph PeerModules ["Modul Domain Tetangga"]
            UserMod["User & Auth Module"]
            VendorMod["Vendor Module"]
            ProdMod["Product Catalog Module"]
            PayMod["Payment Module (Midtrans)"]
            RevMod["Review Module"]
            ChatMod["Chat Module"]
            NotifMod["Notification Module"]
        end
    end

    subgraph Infra ["Infrastruktur Penyimpanan"]
        PG[("PostgreSQL 16<br/>DB: larisin_orders (Pool Max: 3)")]
        REDIS[("Redis DB 0<br/>platform:settings:global (300s)")]
        FG["File Gateway :8001<br/>(Dispute Photos & Chunked Videos)"]
    end

    Clients -->|"HTTPS + Cookie / Bearer"| CoreLayer
    CoreLayer --> OrderCtx
    OrderCtx -->|"USER / VENDOR / PRODUCT / PAYMENT Contracts"| PeerModules
    PayMod -->|"ORDER_CONTRACT & payment.success"| OrderCtx
    RevMod -->|"ORDER_CONTRACT & suborder.completed"| OrderCtx
    VendorMod -->|"PLATFORM_SETTINGS_CONTRACT & suborder.completed"| OrderCtx
    ChatMod -->|"OrderPrismaService (direct leak) & suborder.*"| OrderCtx
    OrderCtx -->|"parent_order.created, suborder.*"| ProdMod
    OrderCtx -->|"order.*, suborder.*"| NotifMod
    OrderCtx -->|"Prisma 7 (@prisma/adapter-pg)"| PG
    SetSvc -->|"ioredis"| REDIS
    MediaCtrl -->|"ORDER_FILE_GATEWAY_TOKEN"| FG
```

---

## 3. Diagram C4 Component (Clean Architecture Layering)

```mermaid
flowchart LR
    REQ["HTTP Request"] --> CTRL["12 Controller Classes<br/>(Cart, Order, Voucher, Shipping,<br/>Settings, DisputeMedia, VendorOrder,<br/>VendorSubOrder, VendorDashboard,<br/>AdminOrder, AdminDashboard, AdminReport)"]
    CTRL --> GUARDS["Guards & ValidationPipe<br/>(JwtAuthGuard, OptionalJwtAuthGuard,<br/>PermissionsGuard, DTOs)"]
    GUARDS --> SVC["Services & Handlers<br/>(ParentOrderService, CartService, VoucherService,<br/>SettingsService, ShippingService,<br/>OrderService, OrderEventHandler)"]
    SVC --> DOMAIN["Pure Domain & Presenter<br/>(cart-availability.policy, order-pricing.policy,<br/>voucher-*.policy, cart.presenter, voucher.presenter)"]
    DOMAIN --> DATA["Data & Integration<br/>(OrderPrismaService, RedisService,<br/>ReportExporterService, FileUploaderService,<br/>USER/VENDOR/PRODUCT/PAYMENT Contracts)"]
    SVC --> OUT["Outbound<br/>(13 Events via EventEmitter2,<br/>ORDER_CONTRACT, PLATFORM_SETTINGS_CONTRACT)"]
```

---

## 4. Siklus Hidup Request HTTP (Request Lifecycle Pipeline)

```mermaid
flowchart LR
    A["1. Fastify Adapter<br/>(Cookie + Multipart 50MB)"] --> B["2. CORS Middleware<br/>(credentials: true, x-shop-id)"]
    B --> C["3. ApiRateLimitGuard<br/>(transactional_write 30/m,<br/>mutation 90/m, public_read 240/m)"]
    C --> D["4. Auth Guard<br/>(JwtAuthGuard / OptionalJwtAuthGuard)"]
    D --> E["5. PermissionsGuard<br/>(Strict Portal Segregation + Global/Tenant RBAC)"]
    E --> F["6. ValidationPipe<br/>(whitelist + transform)"]
    F --> G["7. Controller & Service<br/>(Prisma Tx, Contracts, Ownership Check)"]
    G -->|"JSON"| H["8a. ResponseInterceptor<br/>(Envelope + optional summary)"]
    G -->|"StreamableFile"| I["8b. Binary Stream Export<br/>(XLSX / CSV Bypass)"]
    G -->|"Exception"| J["8c. GlobalExceptionFilter<br/>(Error Envelope + Retry-After)"]
```

---

## 5. Matriks Komunikasi Lintas Modul

### A. Komunikasi Sinkron (In-Process DI)

| Arah | Token / Service | Modul Terkait | Kegunaan Utama |
|---|---|---|---|
| **Exported** | `ORDER_CONTRACT` (`IOrderContract`) | `PaymentModule`, `ReviewModule` | `getOrderById` (verifikasi `totalAmount` pembayaran), `verifyCompletedSubOrderItem`, `getCompletedSubOrderItemsForUser` (catatan: `checkActiveOrders` 0 caller) |
| **Exported** | `PLATFORM_SETTINGS_CONTRACT` | `VendorModule` | `getEffectiveShopLimits` (kuota staf, custom role, durasi undangan, retensi log 180 hari) |
| **Exported (Tech Debt)** | `OrderPrismaService` | `ChatModule` (`RoomService`) | Query langsung ke tabel `sub_orders` (melanggar enkapsulasi Database-per-Module) |
| **Consumed** | `USER_CONTRACT` | `UserModule` | `getUserById`, `getUserDefaultAddress`, `countUsers`, `validateUserPermissions` |
| **Consumed** | `VENDOR_CONTRACT` | `VendorModule` | `getShopDetails`, `getShopsDetailsBatch`, `getShopById`, `countShops`, `searchShops` |
| **Consumed** | `PRODUCT_CONTRACT` | `ProductCatalogModule` | `getProductsBatch`, `checkStockAvailability` (hanya `CartService` & legacy `OrderService`, bukan `ParentOrderService`), `getProductById`, `countProductsByVendor`, `getVendorCategories`, `getProductIdsByVendorAndCategory` |
| **Consumed (`@Optional`)** | `PAYMENT_CONTRACT` | `PaymentModule` | `getPaymentsRefundSummaryByOrderIds` (ringkasan status refund di detail pesanan) |

### B. Komunikasi Asinkron (`EventEmitter2`)

- **13 Emitted Events**: `parent_order.created`, `order.new_seller`, `payment.success` (re-emit post-paid tanpa `orderId`), `order.paid`, `suborder.shipped`, `suborder.completed` (`emitAsync`), `suborder.cancel_requested`, `suborder.cancelled`, `suborder.cancelled_refund_required`, `suborder.returned`, ditambah 3 event *orphan* tanpa listener (`suborder.dispute_created`, `order.created`, `order.processing`).
- **2 Listened Events** (`OrderEventHandler`): `payment.success` (menandai `ParentOrder` atau legacy `Order` sebagai `PAID`) dan `stock.check-active-orders` (`emitAsync` dari `VendorModule`, mengembalikan `boolean` apakah ada `PENDING`/`PROCESSING` sub-order).

Detail payload seluruh event & kontrak tersedia di [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md).

---

## 6. Batas Kegagalan Infrastruktur (Failure-Mode Boundaries)

| Komponen | Perilaku Saat Gangguan | Dampak & Mitigasi |
|---|---|---|
| **PostgreSQL (`larisin_orders`)** | **Fail-Closed**: Cart, checkout, riwayat pesanan, dan laporan mengembalikan `500 INTERNAL_SERVER_ERROR`. | Pool terisolasi (`DB_POOL_MAX_ORDER=3`) mencegah gangguan modul lain menguras koneksi Order. |
| **Redis DB 0** | **Fail-Open**: `SettingsService` otomatis fallback membaca langsung dari tabel `platform_settings` di PostgreSQL; `ApiRateLimitGuard` fallback ke bounded FIFO in-memory Map. | Checkout dan pengaturan platform tetap berjalan tanpa henti meski Redis sementara terputus. |
| **File Gateway (`:8001`)** | **Fail-Closed untuk Bukti Sengketa**: Upload foto/video di `DisputeMediaController` gagal dengan error eksplisit; pembuatan tiket dispute tanpa media tetap dapat diajukan. | Pembeli dapat mengulang upload bukti sebelum mengirim form dispute JSON. |
| **Layanan Ongkir Eksternal** | Jalur multi-store aktif memakai `InternalShippingService` (in-memory mock 7 provinsi/10 kota tanpa query tabel wilayah `UserModule`; rumus `10000 + ceil(w/1000)*5000 + (origin !== destination ? 10000 : 0)`); jalur legacy memakai `ShippingGatewayClient` (RajaOngkir HTTP). | Checkout multi-store kebal dari downtime pihak ketiga, namun tarifnya deterministik lokal dan belum mencerminkan tarif kurir riil (lihat [20-business-flows/shipping-calculator-and-legacy-orders.md](../20-business-flows/shipping-calculator-and-legacy-orders.md)). |
