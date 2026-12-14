---
title: Kontrol Keamanan & Security Backlog Order Module
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-12-05
source_of_truth:
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/order/controller/admin.voucher.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/controller/shipping.controller.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order.service.ts
---

# Kontrol Keamanan & Security Backlog Order Module

Dokumen ini memetakan seluruh kontrol keamanan defensif yang sudah aktif melindungi transaksi `OrderModule` — meliputi *Distributed Tiered Rate Limiting*, validasi finansial *zero-trust* di sisi server, penebusan voucher atomik anti-*double-spend*, kontrol ukuran/tipe media sengketa — sekaligus menyajikan **Security Backlog (P0–P3)** secara transparan berdasarkan audit kode aktual di `src/modules/order/`.

## 1. Distributed Rate Limiting (`ApiRateLimitGuard`)

`ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) berjalan secara global di level aplikasi menggunakan **Redis atomic `INCR`/`EXPIRE`** dengan *fallback* ke *bounded FIFO in-memory map* (maks. `20.000` kunci, tidak pernah memanggil `.clear()` agar tidak bisa direset penyerang).

Kunci rate limit diikat pada IP klien terpercaya (`resolveTrustedClientIp`) atau kombinasi `userId + IP` apabila `request.user` telah terisi di hulu:

- `ratelimit:api:<tier>:ip:<clientIp>`
- `ratelimit:api:<tier>:u:<userId>:<clientIp>`

Klasifikasi URL `OrderModule` berdasarkan fungsi `classifyApiRateLimitTier(method, url)` (jendela default `API_RATE_LIMIT_WINDOW_SEC=60` detik):

| Tier Rate Limit | Default Limit | Env Override | Metode & Pola URL `OrderModule` yang Terkena | Tujuan Perlindungan |
| --- | --- | --- | --- | --- |
| `transactional_write` | **30 req / menit** | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | `POST`/`PUT`/`PATCH`/`DELETE` yang path-nya mengandung `/vouchers`, `/orders`, atau `/checkout` (mencakup checkout `POST /orders/parent`, klaim voucher `POST /vouchers/:id/claim`, validasi voucher, cancel, dispute, complete, mark-paid, ekspor `/shops/:shopId/orders/export`, update status sub-order) | Mencegah *voucher farming*, *order spam*, *inventory hoarding*, dan *brute-force* kode voucher |
| `mutation` | **90 req / menit** | `API_RATE_LIMIT_MUTATION_MAX` | Seluruh `POST`/`PUT`/`PATCH`/`DELETE` lainnya yang tidak masuk Tier 1/2: `/cart/items*`, `DELETE /cart`, `POST /shipping/options`, `POST /shipping`, `PATCH /shipping/:orderId/status`, `PUT /admin/settings`, `POST /admin/reports/*/export`, `POST /shops/:shopId/reports/top-products/export` | Membatasi mutasi keranjang, kalkulasi ongkir berulang, dan beban generator file XLSX/CSV |
| `public_read` | **240 req / menit** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Seluruh `GET` (misalnya `GET /vouchers`, `GET /orders/parent/:id`, `GET /shops/:shopId/orders`, `GET /shipping/provinces`, `GET /admin/reports/*`, `GET /admin/settings`) | Mencegah *scraping* masif dan *denial-of-wallet* pada query laporan |

Saat batas terlampaui, `ApiRateLimitGuard` mengembalikan HTTP `429 Too Many Requests` dengan header standar RFC 9110 (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`) dan *error envelope* berkode `RATE_LIMIT_EXCEEDED`.

---

## 2. Verifikasi Finansial Server-Side (Zero-Trust Pricing)

Prinsip inti pada `ParentOrderService.createParentOrder` (`src/modules/order/service/parent-order.service.ts`) adalah **tidak pernah mempercayai kalkulasi finansial mentah dari klien**:

1. **Anti-Price-Tampering (Baris 479–504)**:
   - Server melakukan *batch lookup* produk ke `PRODUCT_CONTRACT.getProductsBatch(productIds)`.
   - Harga produk riil dihitung ulang di server menggunakan `Decimal`: `realPrice = price * (100 - discountPercent) / 100`.
   - Jika selisih `|realPrice - item.price| > 1` IDR, server mencatat peringatan `[Anti-Price Tampering]` dan **menimpa** `item.price` dengan `realPrice`.
2. **Validasi Status Toko Aktif (Baris 509–524)**:
   - Setiap `shopId` unik pada keranjang diverifikasi melalui `VENDOR_CONTRACT.getShopDetails(shopId)`. Hanya toko berstatus `ACTIVE` atau `ACTIVE_VERIFIED` yang diizinkan menerima pesanan.
3. **Verifikasi Ongkos Kirim Server-Side (Baris 527–595 — Niat Desain vs Bug Fail-Open)**:
   - Server menghitung ulang berat gabungan per toko dari DTO klien (`weight` per item, default `300g` per item / `1000g` minimum) dan memanggil `InternalShippingService.getShippingCost(...)`.
   - **Perhatian (Dead Code & Fail-Open)**: Secara niat desain, selisih `|matchedCost - selection.shippingCost| > 500` IDR seharusnya ditolak dengan `400 Bad Request`. Namun di kode aktual (`parent-order.service.ts:564-594`), `selection.courierName` adalah kode kurir (`jne`/`pos`/...) sedangkan `c.service` adalah nama layanan (`REG`/`YES`/`Pos Reguler`/`ECO`), sehingga `c.service === selection.courierName` selalu `false`. Akibatnya blok throw `> 500` tidak pernah tercapai dan nominal klien yang dimanipulasi jatuh ke cabang `else` (*fail-open*). Lihat entri Security Backlog di Bagian 5.
4. **Komisi Platform Otoritatif dari `PlatformSettings` (Baris 598–626)**:
   - Persentase komisi (`adminFeePercent`, default `2.0%`) diambil langsung dari tabel `platform_settings` (`id = 'global'`), lalu diterapkan **hanya pada `subtotal` produk** (bukan ongkir).
5. **Subsidi Voucher 100% Ditanggung Platform & Refund Proporsional**:
   - Validasi minimum belanja dan kategori voucher (`validateVoucherEligibility`) dijalankan ulang di server.
   - Uang yang dibayar pembeli dihitung dengan batas bawah nol: `BuyerPaid = max(0, Subtotal + Shipping - AllocatedDiscount)`.
   - Pendapatan bersih penjual (`NetPayout = Subtotal + Shipping - AdminFee`) **tidak pernah dipotong** oleh voucher platform.
   - Saat pembatalan atau pengajuan dispute per *sub-order*, `allocatedDiscount` dihitung proporsional terhadap kontribusi subtotal toko: `Math.round((subOrderSubtotal / parentSubtotal) * parentDiscount)`, sehingga nominal refund tidak pernah melebihi uang riil yang dibayarkan pembeli (`maxRefund`).

---

## 3. Penebusan Voucher Atomik (Anti-Double-Spend)

Pada `ParentOrderService.createParentOrder` (baris 702–714), penandaan voucher terpakai dijalankan **di dalam transaksi Prisma (`$transaction`)** menggunakan *conditional atomic update*:

```ts
const updatedVoucher = await tx.userVoucher.updateMany({
  where: { id: userVoucherToMark, isUsed: false },
  data: { isUsed: true },
});
if (updatedVoucher.count === 0) {
  throw new BadRequestException(
    'Voucher ini sudah digunakan atau tidak valid pada transaksi lain.',
  );
}
```

Mekanisme `WHERE id = $1 AND isUsed = false` menjamin bahwa jika dua request checkout paralel menggunakan `userVoucher` yang sama pada milidetik yang identik, hanya **1 transaksi** yang memperoleh `count === 1`, sedangkan transaksi kedua otomatis *rollback* dengan `400 Bad Request`.

Selain itu, apabila seluruh `SubOrder` pada sebuah `ParentOrder` dibatalkan oleh pembeli (`cancelSubOrder`, baris 2917–2926), sistem mengembalikan `isUsed = false` secara atomik agar voucher pembeli tidak hangus.

---

## 4. Kontrol Media Bukti Sengketa (`DisputeMediaController`)

Pada `src/modules/order/controller/dispute-media.controller.ts`, setiap unggahan bukti komplain/sanggahan diteruskan ke **File Gateway** (`ORDER_FILE_GATEWAY_TOKEN`) dengan batasan:

| Endpoint | Mekanisme Upload | Batas Ukuran & Tipe MIME Terverifikasi | Folder Isolasi Objek |
| --- | --- | --- | --- |
| `POST /orders/suborder/:subOrderId/dispute/media/photo` | Single multipart via `uploadImageFromRequest` | Maks. **10 MB**, auto-compress WebP kualitas 80 | `orders/disputes/:subOrderId/photos` |
| `POST /orders/suborder/:subOrderId/dispute/media/upload` | Generic multipart via `uploadGenericFileFromRequest` | Allowlist MIME eksplisit: `image/jpeg`, `image/png`, `image/webp`, `video/mp4`, `video/webm`, `video/quicktime` (maks. 50 MB) | `orders/disputes/:subOrderId/media` |
| `POST /orders/suborder/:subOrderId/dispute/media/video/initiate` | Multipart 3-fase (chunk 5 MB) | Validasi eksplisit `body.fileSize <= 50 * 1024 * 1024` (**50 MB**) | `orders/disputes/:subOrderId/videos` |
| `POST /orders/suborder/:subOrderId/dispute/media/video/part` | Streaming chunk via `req.parts()` | Wajib `multipart/form-data`, wajib `uploadId`, `filePath`, `partNumber`, dan binary chunk | Diteruskan ke `uploadVideoPart` |

---

## 5. Security Backlog & Implementation Notes (Audit Kode Aktual)

> [!WARNING] Implementation Note — Transparansi Celah & Utang Teknis Aktual
> Tabel di bawah merangkum seluruh celah keamanan dan *race condition* nyata yang diverifikasi langsung pada kode yang berjalan per `2026-11-24`. Gunakan daftar prioritas ini sebagai acuan *hardening sprint* dan tinjauan PR.

| Prioritas | Komponen & Lokasi Kode | Temuan Aktual di Kode | Dampak Risiko | Rekomendasi Perbaikan |
| --- | --- | --- | --- | --- |
| **P0 (Critical) — ✅ RESOLVED (2026-12-05)** | `AdminVoucherController` (`admin.voucher.controller.ts`) + `PermissionsGuard` (`permissions.guard.ts`) | **Selesai diperbaiki**: Seluruh endpoint mutasi & baca admin dipisahkan ke `AdminVoucherController` (`/api/v1/admin/vouchers*`) dengan `@RequirePermissions({ action: 'promotion:read' / 'promotion:manage', isGlobalOnly: true })`. Akun Vendor/Tenant yang hanya memiliki `promotion:manage` di `tenant_permissions` diblokir tegas (`403 FORBIDDEN`). | Celah *Cross-Portal Privilege Escalation* voucher platform tertutup total. | Diverifikasi lewat unit test `permissions.guard.spec.ts` & `voucher.service.spec.ts`. |
| **P0 (Critical) — ✅ RESOLVED (2026-12-05)** | `VoucherController.getMyVouchers`, `claimVoucher`, `claimVoucherByCode` (`voucher.controller.ts`) | **Selesai diperbaiki**: `OptionalJwtAuthGuard` & seluruh fallback `queryUserId`/`bodyUserId`/`x-user-id` dihapus. Ketiga endpoint memakai `JwtAuthGuard` murni (`req.user.id`), `GET vouchers/my` dideklarasikan **sebelum** `GET vouchers/:id`, dan seluruh alias ganda `/api/v1/api/*` dihapus. | Celah IDOR, *Account Impersonation*, dan *Route Shadowing* tertutup total. | Frontend B2C `orderService.getMyVouchers` tidak lagi mengirim `userId` di query string. |
| **P0 (Critical)** | `ShippingController` legacy write/read (`shipping.controller.ts` L98–125) | `GET /shipping/:orderId`, `POST /shipping`, dan `PATCH /shipping/:orderId/status` hanya memakai `@UseGuards(JwtAuthGuard)` tanpa verifikasi kepemilikan order maupun `PermissionsGuard`. | **Broken Object Level Authorization (BOLA/IDOR)**: pengguna login mana pun dapat membaca, membuat, atau mengubah status `ShippingDetails` milik order legacy orang lain. | Tambahkan cek kepemilikan `order.userId === req.user.id` atau batasi mutasi hanya untuk role admin/internal, atau *deprecate* rute legacy. |
| **P0 (Critical)** | `OrderController.updateOrderStatus` (`order.controller.ts` L258–270, `order.service.ts` L227–239) | Endpoint legacy `PATCH /orders/:orderId/status` mengizinkan pemilik order mengirim status bebas (`DELIVERED`, `SHIPPED`, dll.) tanpa validasi transisi atau peran penjual/admin. | Pembeli dapat memanipulasi status order legacy sesuka hati. | Batasi *state transition* atau tandai endpoint legacy sebagai *read-only/deprecated* dan nonaktifkan di produksi. |
| **P1 (High) — ✅ RESOLVED (2026-12-14)** | `ParentOrderService.createParentOrder` (`parent-order.service.ts`) & `CheckoutIdempotencyService` | **Selesai diperbaiki (`ADR-0010`)**: `OrderController` membaca header `Idempotency-Key` / `X-Idempotency-Key` melalui `CheckoutIdempotencyService` (Redis 24j + mutex 30d + payload hash guard), anti-hoarding limit (`ORDER_UNPAID_LIMIT_EXCEEDED`), dan reservasi stok atomik `reserveStockForOrder` dengan `StockReservation` ledger. | Risiko *double-order*, *TOCTOU overselling*, dan *inventory hoarding* tertutup total. | Diverifikasi lewat `order-soft-reservation.spec.ts`. |
| **P1 (High) — ✅ RESOLVED (2026-12-14)** | `ParentOrderService.markParentOrderAsPaid` (`parent-order.service.ts`) | **Selesai diperbaiki (`ADR-0010`)**: Menggunakan `SELECT ... FOR UPDATE`, idempotency guard (`ALREADY_PAID` tidak emit event ganda), `confirmOrderReservation`, serta *late-payment safety net* (`tryReReserveAndConfirmOrder` → fallback `order.late_payment_refund_required`). | *Non-idempotent settlement* & *late-payment overselling* tertutup total. | Diverifikasi lewat `order-soft-reservation.spec.ts`. |
| **P1 (High) — ✅ RESOLVED (2026-12-05)** | `VoucherService.claimVoucher` & `claimVoucherByCode` (`voucher.service.ts`) | **Selesai diperbaiki**: Menggunakan 1-query row-level lock `SELECT * FROM vouchers WHERE ... FOR UPDATE` di dalam `prisma.$transaction`, validasi `claimedCount < quota`, dan increment atomik `claimedCount + 1`. Seluruh `inMemoryVouchers` & `inMemoryUserVouchers` dihapus permanen (0 phantom fallback). | *Race condition over-claim* & data *phantom* tertutup total. | Diverifikasi lewat `voucher.service.spec.ts`. |
| **P1 (High)** | `AdminReportController` & `OrderController.getLedgerReports` (`admin.report.controller.ts` L30–120) | Menyertakan `{ action: 'report:read' }` (non-tenant) pada daftar `@RequirePermissions` endpoint `/admin/reports/*`. | **Privilege Escalation Lintas Portal**: akun Vendor yang memiliki `report:read` di tokonya dapat lolos `PermissionsGuard` baris 108–110 ke laporan finansial global seluruh platform. | Hapus `{ action: 'report:read' }` dari endpoint `/admin/reports/*` dan `/orders/reports/ledger` (gunakan hanya `report:read_all`, `report:export_all`, `wallet:read_all`). |
| **P1 (High)** | `ParentOrderService` Dispute Methods & `DisputeMediaController` (`parent-order.service.ts` L4607, L4641, L4779; `dispute-media.controller.ts` L38) | Pengecekan penjual memakai `subOrder.shopId === user?.shopId` alih-alih `user.tenant_permissions?.[subOrder.shopId]` + `userContract.validateUserPermissions`. | Staf toko sah gagal merespons sengketa/mengunggah bukti (false `403`), sementara klaim `user.shopId` tidak terstandardisasi dengan model multi-tenant RBAC. | Samakan dengan pola Hybrid Guard di `updateSubOrderStatus` (`tenant_permissions[subOrder.shopId]` + `validateUserPermissions`). |
| **P2 (Medium)** | `ParentOrderService.markSubOrderAsCompleted` (`parent-order.service.ts` L4359–4393) | Pengecekan idempotensi `if (subOrder.status === 'COMPLETED')` dan `prisma.subOrder.update` tidak berada dalam satu operasi `updateMany({ where: { id, status: { not: 'COMPLETED' } } })` atomik. | Dua request `POST /complete` simultan dapat sama-sama membaca status `DELIVERED` dan memancarkan event `suborder.completed` dua kali (bergantung pada idempotensi `WalletService` di hilir). | Bungkus transisi ke `COMPLETED` dengan `updateMany` kondisional (`status: { notIn: ['PENDING', 'CANCELLED', 'COMPLETED'] }`) dan hanya emit event jika `count === 1`. |
| **P2 (Medium) — PARTIAL (Voucher ✅ RESOLVED)** | Missing DTO Validation (`VoucherController.validateVoucher` ✅ selesai via `ValidateVoucherDto`; 4 endpoint non-voucher masih terbuka) | `POST /vouchers/validate` kini memakai `ValidateVoucherDto` ketat + menimpa harga/kategori dari DB Product Catalog (*Zero-Trust*) + menolak enumerasi `PRIVATE`. 4 endpoint non-voucher (`SettingsController`, `VendorSubOrderController`, `DisputeMediaController`) tetap terbuka di backlog. | Celah bypass validasi voucher tertutup total. | Selesaikan DTO untuk 4 endpoint non-voucher pada sprint berikutnya. |
| **P2 (Medium)** | `ParentOrderService` Shipping Verification Fallback (`parent-order.service.ts` L564–594) | Karena `selection.courierName` adalah kode kurir (`jne`/`pos`/...) sedangkan `c.service` adalah nama layanan (`REG`/`YES`/`Pos Reguler`/`ECO`), pengecekan `c.service === selection.courierName` selalu `false` (blok throw `> 500` adalah *dead code*), sehingga nominal ongkir yang tidak sama persis jatuh ke cabang `else` (*fail-open*) dan memakai `selection.shippingCost` dari klien. | Penyerang dapat mengirim `shippingCost: 0` untuk mem-bypass ongkos kirim pada checkout multi-toko. | Terima field `serviceName` terpisah pada `ShippingSelectionDto`, cocokkan secara ketat terhadap `c.service`, dan ubah fallback menjadi *fail-closed* (`throw BadRequestException`) jika layanan kurir tidak ditemukan. |
| **P2 (Medium)** | `OrderModule` Direct Export `OrderPrismaService` (`order.module.ts` L83, `chat/service/room.service.ts:14,26,50,222,273`) | `OrderModule` mengekspor `OrderPrismaService` secara langsung dan diinjeksi oleh `ChatModule` (`RoomService`) untuk query langsung ke tabel `sub_orders` pada **3 *call sites*** (cek eligibilitas `L50`, `enrichRoomDetail` `L222`, serta loop **N+1** pada `findRoomsByUserId` `L273`). | **Pelanggaran Batas Database-per-Module (Boundary Tech Debt)** + N+1 query: memecah enkapsulasi domain `larisin_orders`, menyulitkan migrasi skema/pemisahan service, dan mem-bypass aturan otorisasi terpusat di `OrderModule`. | Tambahkan method `getSubOrderChatEligibility(subOrderId)` & batch summary di `ORDER_CONTRACT` (`IOrderContract`), migrasikan `RoomService` ke kontrak tersebut, lalu hapus `OrderPrismaService` dari `OrderModule.exports` (lihat [ADR-0006 Chat Module](../../chat-module/90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)). |
| **P3 (Low)** | Raw NestJS Exceptions di `ParentOrderService` & `DisputeMediaController` | Sebagian besar error masih melempar `BadRequestException` / `ForbiddenException` / `NotFoundException` standar alih-alih `AppException` dengan `ErrorCode` terstruktur, serta `DisputeMediaController` mengembalikan `{ success: true, data }` manual. | Kode error generik (`BAD_REQUEST` / `FORBIDDEN`) menyulitkan penanganan error spesifik di frontend. | Migrasi bertahap ke `BadRequestAppException` / `ForbiddenAppException` / `ConflictAppException` beserta `ErrorCode` dan kembalikan raw payload agar dibungkus `ResponseInterceptor`. |

## Referensi Terkait

- [40-security/permission-catalog.md](./permission-catalog.md) — Daftar lengkap Global & Tenant Permissions serta Strict Portal Segregation.
- [40-security/data-privacy-and-operations.md](./data-privacy-and-operations.md) — Kepatuhan UU PDP, observability, dan 4 runbook insiden produksi.
- [50-guides/protecting-an-order-endpoint.md](../50-guides/protecting-an-order-endpoint.md) — Cara menulis endpoint aman beserta DTO `class-validator`.
