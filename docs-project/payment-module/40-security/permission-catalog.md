---
title: Katalog Permission & Tata Kelola RBAC Payment
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - scripts/seed/seed-user.ts
---

# Katalog Permission & Tata Kelola RBAC Payment

Dokumen ini menjadi *Single Source of Truth* (SSOT) untuk seluruh *permission string* global, mekanisme proteksi kepemilikan pembeli (*Buyer Ownership Guard*), otorisasi kanal WebSocket (`PaymentGateway`), serta kebijakan **Strict Portal Segregation** yang benar-benar ditegakkan di `PaymentModule`.

Untuk referensi taksonomi RBAC lintas modul, lihat [Katalog Permission User Module](../../user-module/40-security/permission-catalog.md), [Katalog Permission Order Module](../../order-module/40-security/permission-catalog.md), dan [Katalog Permission Vendor Module](../../vendor-module/40-security/permission-catalog.md).

## 1. Global Permissions (Admin & Staf Internal Platform)

*Permission* di `PaymentModule` bersifat `GLOBAL` (tidak memiliki rute *tenant-specific* milik toko/vendor karena arus uang Pay-In dan Refund dikelola oleh escrow platform). Seluruh *permission* berikut diverifikasi langsung terhadap `scripts/seed/seed-user.ts` (baris 1918–1920), `PaymentController`, dan `AdminPaymentController`.

| Permission | Scope | Status di `seed-user.ts` | Status Penegakan di Kode | Deskripsi Bisnis | Endpoint yang Dilindungi di `PaymentModule` |
| --- | --- | --- | --- | --- | --- |
| `payment:read` | `GLOBAL` | Seeded (Super Admin) | Aktif di Controller & Helper | Membaca daftar seluruh pembayaran & refund lintas pengguna, melakukan *live gateway inquiry* ke Midtrans, serta *bypass* cek kepemilikan `orderId` | `GET /api/v1/admin/payments`, `GET /api/v1/admin/payments/refunds`, `GET /api/v1/admin/payments/:orderId/inquire`, serta helper `canReadAllPayments()` pada `GET /api/v1/payments/:orderId` dan `GET /api/v1/payments/:orderId/status` |
| `payment:refund` | `GLOBAL` | Seeded (Super Admin) | Aktif di Controller | Memproses pengembalian dana (*closed-loop refund*) secara manual maupun melakukan rekonsiliasi paksa status pembayaran terhadap Midtrans | `POST /api/v1/payments/refunds`, `POST /api/v1/admin/payments/refunds`, dan `POST /api/v1/admin/payments/:orderId/reconcile` |
| `payment:manage` | `GLOBAL` | **Tidak di-seed** | Dicek secara manual di `canReadAllPayments()` & *wildcard domain* `PermissionsGuard` | *Domain-level super-permission* konvensi `PermissionsGuard` (`${domain}:manage`) untuk akses penuh domain pembayaran | Tidak ada `@RequirePermissions` yang mewajibkannya secara eksplisit, tetapi diakui oleh `PaymentController.canReadAllPayments()` (L38) dan `PermissionsGuard.checkPermission()` (L101) |
| `order:mark_paid` | `GLOBAL` | Seeded (Super Admin) | **Tidak dipakai di `PaymentModule`** | Didefinisikan di `seed-user.ts` sebagai `"Reconcile payment status to paid"` | Saat ini dipakai di `OrderModule` (`POST /api/v1/orders/parent/:parentOrderId/mark-paid`), sedangkan `POST /api/v1/admin/payments/:orderId/reconcile` justru memakai `payment:refund` |

> [!WARNING] Implementation Note — Anomali Permission yang Perlu Diketahui Developer
> Berdasarkan audit kode `src/modules/payment/` dan `scripts/seed/seed-user.ts`, terdapat **3 catatan transparansi** yang wajib dipahami sebelum memodifikasi RBAC:
>
> 1. **`payment:manage` belum di-seed**: `PaymentController.canReadAllPayments()` (L38) mengecek `perms.includes('payment:read') || perms.includes('payment:manage')`, dan `PermissionsGuard` (L101) mendukung *domain wildcard* `payment:manage` / `payment:manage_all`. Namun `scripts/seed/seed-user.ts` hanya men-seed `payment:read` dan `payment:refund`. Jika peran kustom baru dibuat di Admin Panel, gunakan `payment:read` dan `payment:refund` — bukan `payment:manage`.
> 2. **Endpoint `/reconcile` memakai `payment:refund` alih-alih `order:mark_paid`**: Di `AdminPaymentController` (L51–L52), `POST /api/v1/admin/payments/:orderId/reconcile` diproteksi oleh `@RequirePermissions({ action: 'payment:refund' })`. Akibatnya, staf Finance yang diberi izin rekonsiliasi otomatis juga bisa memicu refund (dan sebaliknya), meskipun `seed-user.ts` (L1918) sudah menyediakan permission `order:mark_paid`.
> 3. **WebSocket `PaymentGateway` tidak mengecek `payment:read`**: Di `PaymentGateway` (L163, L236, L267), hak akses lintas pesanan/user diberikan kepada **siapa pun** yang lolos `isPlatformAdminOrStaff(principal.role)` — termasuk staf platform non-keuangan seperti Content Editor atau Marketing yang tidak memegang `payment:read`.

## 2. Matriks Proteksi Endpoint HTTP & WebSocket

Setiap rute di `PaymentModule` terbagi ke dalam 4 zona keamanan: **Buyer Authenticated**, **Admin RBAC**, **Public Cryptographic Webhook**, dan **Authenticated WebSocket**.

| Kanal / Rute | Method | Guard & Dekorator | Kontrol Kepemilikan / Otorisasi | Rate Limit Tier |
| --- | --- | --- | --- | --- |
| `/api/v1/payments/methods` | `GET` | `@UseGuards(JwtAuthGuard)` | Semua user login (mengembalikan daftar statis 7 metode pembayaran) | `public_read` (240/menit) |
| `/api/v1/payments` | `POST` | `@UseGuards(JwtAuthGuard)` | Controller menimpa `userId: request.user.id`; `PaymentService.createPayment` memverifikasi `orderData.userId === dto.userId` via `ORDER_CONTRACT` | `transactional_write` (30/menit) |
| `/api/v1/payments/charge` | `POST` | `@UseGuards(JwtAuthGuard)` | Sama seperti `POST /payments` + kunci idempotensi di-scope per `{userId}:{orderId}:{key}` | `transactional_write` (30/menit) |
| `/api/v1/payments` | `GET` | `@UseGuards(JwtAuthGuard)` | Query selalu difilter ketat dengan `where: { userId: request.user.id }` | `public_read` (240/menit) |
| `/api/v1/payments/:orderId` | `GET` | `@UseGuards(JwtAuthGuard)` | Pemilik (`payment.userId === request.user.id`) ATAU `canReadAllPayments(request.user)` | `public_read` (240/menit) |
| `/api/v1/payments/:orderId/status` | `GET` | `@UseGuards(JwtAuthGuard)` | Pemilik (`payment.userId === request.user.id`) ATAU `canReadAllPayments(request.user)` (memicu *Active Reconciliation* ke Midtrans jika belum `PAID`/`REFUNDED`) | `public_read` (240/menit) |
| `/api/v1/payments/:orderId` | `DELETE` | `@UseGuards(JwtAuthGuard)` | **Hanya pemilik** (`allowAdminRead = false` secara default pada `getPaymentByOrderId`) | `transactional_write` (30/menit) |
| `/api/v1/payments/refunds` | `POST` | `@UseGuards(JwtAuthGuard, PermissionsGuard)` + `@RequirePermissions({ action: 'payment:refund' })` | Global RBAC `payment:refund` (atau `SUPER_ADMIN` / `ADMIN`) | `transactional_write` (30/menit) |
| `/api/v1/payments/webhook` | `GET` | Publik + `@SkipRateLimit()` | Health probe reachability Midtrans (tanpa mutasi DB) | Dilewati (`@SkipRateLimit`) |
| `/api/v1/payments/webhook` | `POST` | Publik + `@SkipRateLimit()` | Verifikasi kriptografis SHA-512 `timingSafeEqual` + *Decimal Amount Guard* | Dilewati (`@SkipRateLimit`) |
| `/api/v1/payments/webhook/iris` | `GET` | Publik + `@SkipRateLimit()` | Health probe reachability Midtrans IRIS (tanpa mutasi DB) | Dilewati (`@SkipRateLimit`) |
| `/api/v1/payments/webhook/iris` | `POST` | Publik + `@SkipRateLimit()` | Verifikasi raw-body SHA-512 `timingSafeEqual` (*fail-closed*, kecuali bypass `NODE_ENV === 'test'`) | Dilewati (`@SkipRateLimit`) |
| `/api/v1/admin/payments` | `GET` | Class-level `JwtAuthGuard`, `PermissionsGuard` + `payment:read` | Global RBAC `payment:read` | `public_read` (240/menit) |
| `/api/v1/admin/payments/refunds` | `GET` | Class-level `JwtAuthGuard`, `PermissionsGuard` + `payment:read` | Global RBAC `payment:read` | `public_read` (240/menit) |
| `/api/v1/admin/payments/refunds` | `POST` | Class-level `JwtAuthGuard`, `PermissionsGuard` + `payment:refund` | Global RBAC `payment:refund` | `transactional_write` (30/menit) |
| `/api/v1/admin/payments/:orderId/inquire` | `GET` | Class-level `JwtAuthGuard`, `PermissionsGuard` + `payment:read` | Global RBAC `payment:read` | `public_read` (240/menit) |
| `/api/v1/admin/payments/:orderId/reconcile` | `POST` | Class-level `JwtAuthGuard`, `PermissionsGuard` + `payment:refund` | Global RBAC `payment:refund` + Zero-Trust live check Midtrans | `transactional_write` (30/menit) |
| WS `/socket.io/` (`?orderId=`, `subscribeToOrder`, `join_order_room`) | `WS` | `SocketAuthService.authenticate()` | `canAccessOrderPayment(orderId, principal.userId, isPlatformAdminOrStaff(principal.role))` | Tidak terkena HTTP guard |
| WS `/socket.io/` (`subscribeToUser`) | `WS` | `SocketAuthService.authenticate()` | `requestedUserId === principal.userId` ATAU `isPlatformAdminOrStaff(principal.role)` | Tidak terkena HTTP guard |

## 3. Mekanisme Buyer Ownership Guard & Anti-IDOR

Karena pembeli (`CUSTOMER`) tidak memiliki `global_permissions` (array kosong di `seed-user.ts` L1975), proteksi data pembayaran pembeli mengandalkan **Ownership Guard** di lapisan controller dan service:

```mermaid
flowchart TD
    Req["HTTP / WS Request dengan JWT"] --> Jwt["JwtAuthGuard / SocketAuthService"]
    Jwt --> Inject["Overwrite userId = request.user.id (abaikan dto.userId)"]
    Inject --> CheckAdmin{"canReadAllPayments(user) atau isPlatformAdminOrStaff(role)?"}
    CheckAdmin -- "Ya (Admin / Berizin)" --> Allow["Akses Diberikan"]
    CheckAdmin -- "Tidak (Buyer / Vendor)" --> Lookup{"Cek row Payment di larisin_payments"}
    Lookup -- "Ditemukan" --> MatchPay{"payment.userId === userId?"}
    MatchPay -- "Ya" --> Allow
    MatchPay -- "Tidak" --> Deny["403 FORBIDDEN / WS Disconnect"]
    Lookup -- "Belum ada (khusus WS waiting room / createPayment)" --> OrderFallback["Fallback ke ORDER_CONTRACT.getOrderById(orderId)"]
    OrderFallback --> MatchOrd{"order.userId === userId?"}
    MatchOrd -- "Ya" --> Allow
    MatchOrd -- "Tidak" --> Deny
```

### Detail Implementasi Kunci

1. **Penimpaan `userId` di Controller (`payment.controller.ts` L75–L92)**:
   Meskipun `CreatePaymentDto` memiliki field opsional `userId?: string` (untuk kebutuhan internal contract), `PaymentController.createPayment()` dan `chargePayment()` selalu melakukan `{ ...dto, userId: request.user.id }`. Nilai `userId` dari body HTTP tidak pernah dipercaya.
2. **Validasi Kepemilikan Pesanan Sebelum Charge (`payment.service.ts` L93–L105)**:
   Sebelum menghubungi Midtrans Snap, `createPayment()` mengambil data otoritatif dari `ORDER_CONTRACT.getOrderById(dto.orderId)` dan menolak permintaan dengan `403 FORBIDDEN` jika `orderData.userId !== dto.userId`.
3. **Helper `canReadAllPayments(user)` (`payment.controller.ts` L31–L39)**:
   Digunakan pada `GET /api/v1/payments/:orderId` dan `GET /api/v1/payments/:orderId/status`. Mengembalikan `true` hanya jika `isSuperAdminRole(role)` (`SUPER_ADMIN` / `ADMIN`) atau `user.global_permissions` memuat `payment:read` atau `payment:manage`.
4. **Helper `canAccessOrderPayment(orderId, userId, isAdmin)` (`payment.service.ts` L326–L345)**:
   Digunakan khusus oleh `PaymentGateway` untuk mencegah IDOR pada room `order:{orderId}`. Jika baris `Payment` belum sempat tersimpan saat klien membuka halaman *checkout waiting room*, fungsi ini melakukan *fallback* ke `ORDER_CONTRACT.getOrderById(orderId)` untuk memastikan `order.userId === userId`.

## 4. Strict Portal Segregation & Evaluasi `PermissionsGuard`

Kebijakan pemisahan portal didefinisikan secara terpusat di `src/core/auth/portal-policy.ts` dan ditegakkan oleh `PermissionsGuard`:

- **Platform Admin / Internal Staff** (`SUPER_ADMIN`, `ADMIN`, Finance, Ops, CS, atau siapa pun yang memiliki minimal 1 `global_permissions`):
  - Beroperasi di **Admin Panel** (`/api/v1/admin/payments/*` dan `POST /api/v1/payments/refunds`).
  - Diblokir total mengakses endpoint `isTenantSpecific: true` milik Seller Center (`PermissionsGuard` L73–L75).
- **Vendor Owner & Vendor Staff** (`VENDOR_OWNER`, `VENDOR_STAFF`, `Admin Toko`, `Keuangan Toko`, dll.):
  - **Tidak memiliki** `payment:read` maupun `payment:refund` di daftar `tenantPermissions` (`seed-user.ts` L1941–L1961).
  - Akibatnya, vendor tidak dapat mengakses `/api/v1/admin/payments/*`, tidak bisa memicu refund langsung ke Midtrans, dan hanya dapat mengelola penarikan dana toko melalui `VendorModule` (`wallet:withdrawal:request`), yang selanjutnya memancarkan event internal `payout.initiate` ke `PaymentModule`.
- **Customer (`CUSTOMER`)**:
  - Array `global_permissions` kosong (`[]`).
  - Hanya dapat memanggil endpoint `/api/v1/payments/*` miliknya sendiri dan **tidak pernah** lolos `PermissionsGuard` pada rute admin maupun refund.
- **Isolasi Sesi WebSocket (`SocketAuthService`)**:
  - `SocketAuthService.authenticate()` (L94–L107) memvalidasi klaim `typ === 'access'` dan `aud` sesuai `clientApp` (`b2c-storefront` vs `b2b-portal`) tanpa fallback cookie lintas aplikasi, sehingga token B2C tidak bisa digunakan untuk membajak koneksi B2B dan sebaliknya.

## 5. Matriks Akses Role Bawaan (`seed-user.ts`)

| Role Sistem | Tipe Role | `payment:read` | `payment:refund` | Akses Buyer `/payments/*` (Milik Sendiri) | Akses Admin `/admin/payments/*` | Akses WS Room Lintas Order |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| `Super Admin` | `GLOBAL` | Ya | Ya | Ya (plus semua order) | Ya (penuh) | Ya (`isPlatformAdminOrStaff`) |
| Staf Platform Kustom (tanpa `payment:*`) | `GLOBAL` | Tidak | Tidak | Hanya milik sendiri | Ditolak (`403 INSUFFICIENT_PERMISSION`) | **Ya** (lihat Implementation Note #3) |
| `Vendor Owner` / `Keuangan Toko` | `TENANT` | Tidak | Tidak | Hanya jika bertransaksi sebagai pembeli | Ditolak (`403 INSUFFICIENT_PERMISSION`) | Tidak |
| `Customer` | `GLOBAL` (`perms: []`) | Tidak | Tidak | Ya (hanya milik sendiri) | Ditolak (`403 INSUFFICIENT_PERMISSION`) | Tidak |

## 6. Referensi Terkait

- [Kontrol Keamanan & Defense-in-Depth Payment](./security-controls.md)
- [Privasi Data (UU PDP), Observabilitas & Runbook Operasional](./data-privacy-and-operations.md)
- [Panduan Melindungi Endpoint & WebSocket Payment](../50-guides/protecting-a-payment-endpoint.md)
