---
title: Siklus Hidup Voucher & Keamanan Promo (Vouchers & Promo Security)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/order/controller/admin.voucher.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/domain/voucher-lifecycle.policy.ts
  - src/modules/order/domain/voucher-eligibility.policy.ts
  - src/modules/order/presenter/voucher.presenter.ts
  - src/modules/order/dto/voucher.dto.ts
  - src/modules/order/service/parent-order.service.ts
  - src/prisma/order/schema.prisma
  - scripts/seed/seed-order.ts
---

# Siklus Hidup Voucher & Keamanan Promo (Vouchers & Promo Security)

Dokumen ini menjelaskan arsitektur *Clean Architecture* dan siklus hidup penuh voucher promo di `OrderModule` (Standar Industri 2026): mulai dari pemisahan tegas Admin vs Public controller, 6-state lifecycle machine dengan aturan imutabilitas kampanye, skema diskon `FIXED_AMOUNT` & `PERCENTAGE` (dengan plafon `maxDiscountAmount` wajib), cakupan kategori relasional 3 tingkat (`PRODUCT_CONTRACT.getCategoriesByIds()`), visibilitas `PUBLIC` vs `PRIVATE`, klaim atomik berbasis `SELECT ... FOR UPDATE`, validasi keranjang *Zero-Trust*, hingga akuntansi subsidi 100% platform dan kebijakan pemulihan voucher saat pembatalan.

---

## 1. Arsitektur Clean Separation of Concerns

Seluruh logika voucher telah diekstrak keluar dari `ParentOrderService` ke dalam 5 lapisan terpisah:

| Lapisan | File | Tanggung Jawab |
|---|---|---|
| **Pure Domain Policy** | `domain/voucher-lifecycle.policy.ts` | State machine 6 status (`UPCOMING`, `ACTIVE`, `PAUSED`, `EXHAUSTED`, `EXPIRED`, `ENDED`), *financial guardrails*, aturan imutabilitas saat edit, aturan hapus (*soft-delete* hanya jika belum pernah diklaim), kalkulasi `maxSubsidyExposure`. **0 import NestJS/Prisma.** |
| **Pure Domain Policy** | `domain/voucher-eligibility.policy.ts` | Evaluasi kelayakan keranjang berbasis `Decimal.js`, pencocokan kategori relasional $O(1)$ (`Set<string>`), perhitungan `shortfallAmount` presisi, `FIXED_AMOUNT` & `PERCENTAGE` cap math. **0 import NestJS/Prisma.** |
| **Presenter / View Mapper** | `presenter/voucher.presenter.ts` | Memisahkan bentuk respons `ADMIN` (termasuk `isCoreFieldsLocked`, `canDelete`, `maxSubsidyExposure`, audit trail), `PUBLIC`, dan `BUYER_WALLET` + menyertakan `resolvedCategoryIds` (hasil ekspansi 3 tingkat). |
| **Application Service** | `service/voucher.service.ts` | Orkestrasi transaksi Prisma PostgreSQL (`SELECT ... FOR UPDATE`), single-pass SQL summary (`COUNT(*) FILTER`), `claimVoucher`, `claimVoucherByCode` (idempoten), Zero-Trust `validateVoucherForCart`, `prepareCheckoutVoucher`, `markVoucherRedeemedInTx`, dan `restoreVoucherOnCancelInTx`. **0 in-memory fallback.** |
| **Controllers** | `controller/admin.voucher.controller.ts` & `controller/voucher.controller.ts` | Pemisahan mutlak rute Admin (`/api/v1/admin/vouchers*`, `isGlobalOnly: true`) dan rute Pembeli/Publik (`/api/v1/vouchers*`, `JwtAuthGuard` ketat, rute statis `/my` sebelum `/:id`). |

---

## 2. Diagram Alur End-to-End (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Platform Admin
    actor Buyer as Customer
    participant AdminCtrl as AdminVoucherController
    participant PubCtrl as VoucherController
    participant Svc as VoucherService
    participant Prod as PRODUCT_CONTRACT
    participant DB as OrderPrismaService (PostgreSQL)

    Note over Admin,DB: Fase 1 — Penerbitan Voucher oleh Admin (isGlobalOnly: true)
    Admin->>AdminCtrl: POST /api/v1/admin/vouchers (promotion:manage, isGlobalOnly: true)
    AdminCtrl->>Svc: createVoucher(dto, actor)
    Svc->>Prod: getCategoriesByIds(targetCategoryIds) [jika scopeType=CATEGORY]
    Svc->>DB: voucher.create({ ..., createdByUserId, createdByName })
    DB-->>Svc: Voucher
    Svc-->>AdminCtrl: PresentedVoucher (ADMIN)
    AdminCtrl-->>Admin: 201 Created

    Note over Buyer,DB: Fase 2 — Klaim Atomik (PUBLIC via /:id/claim atau PUBLIC/PRIVATE via /claim-by-code)
    Buyer->>PubCtrl: POST /api/v1/vouchers/claim-by-code { code } (JwtAuthGuard)
    PubCtrl->>Svc: claimVoucherByCode(req.user.id, code)
    Svc->>DB: BEGIN prisma.$transaction
    Svc->>DB: SELECT * FROM vouchers WHERE code = $1 AND deletedAt IS NULL FOR UPDATE
    Svc->>Svc: Cek status ACTIVE, startsAt <= now < expiresAt, claimedCount < quota
    Svc->>DB: Cek UserVoucher (idempoten: alreadyClaimed=true jika belum dipakai)
    Svc->>DB: userVoucher.create + voucher.update(claimedCount + 1)
    Svc->>DB: COMMIT prisma.$transaction
    Svc-->>PubCtrl: { alreadyClaimed, voucher, message }
    PubCtrl-->>Buyer: 201 Created

    Note over Buyer,DB: Fase 3 — Validasi Zero-Trust & Penebusan Atomik Saat Checkout
    Buyer->>PubCtrl: POST /api/v1/vouchers/validate { voucherId, items } (OptionalJwtAuthGuard)
    PubCtrl->>Svc: validateVoucherForCart(dto, req.user?.id)
    Svc->>Prod: getProductsBatch(productIds) + getCategoriesByIds(targetCategoryIds)
    Svc->>Svc: Timpa harga & categoryId klien dengan DB Product Catalog -> evaluateVoucherEligibility()
    Svc-->>PubCtrl: { isEligible, discountAmount, qualifyingSubtotal, shortfallAmount }
    PubCtrl-->>Buyer: 200 OK
```

---

## 3. Siklus Hidup 6 Status & Aturan Imutabilitas

Status turunan (`lifecycleStatus`) dihitung deterministik oleh `computeVoucherDerivedStatus()`:

1. **`ENDED`**: `endedAt !== null` — diakhiri permanen oleh admin via `POST /api/v1/admin/vouchers/:id/end` (arsip *read-only*).
2. **`EXPIRED`**: `expiresAt <= now` — masa berlaku lewat (arsip *read-only*).
3. **`PAUSED`**: `!isActive` — dijeda sementara oleh admin via `PATCH /api/v1/admin/vouchers/:id/status` (dapat diaktifkan kembali).
4. **`UPCOMING`**: `startsAt > now` — terjadwal otomatis aktif saat `startsAt` tercapai.
5. **`EXHAUSTED`**: `claimedCount >= quota` — seluruh kuota klaim habis (dapat dilanjutkan jika admin menaikkan `quota`).
6. **`ACTIVE`**: Aktif penuh dan dapat diklaim/dipakai.

### Aturan Imutabilitas & Penghapusan (`evaluateVoucherUpdatePolicy` & `evaluateVoucherDeletePolicy`)

- **Penguncian Ketentuan Inti (`isCoreFieldsLocked = true`)**: Berlaku begitu voucher berstatus `ACTIVE`/`EXHAUSTED`/`EXPIRED`/`ENDED` **atau** `claimedCount > 0` / `usedCount > 0`. Kolom terkunci: `code`, `discountType`, `discountAmount`, `discountPercent`, `maxDiscountAmount`, `minPurchase`, `scopeType`, `targetCategoryIds`, `startsAt`, `maxUsagePerUser`. Pelanggaran mengembalikan `409 Conflict` (`VOUCHER_FIELD_LOCKED`).
- **Kolom Tetap Editable**: `name`, `description`, `visibility`, `quota` (hanya boleh **dinaikkan** ≥ `max(quota, claimedCount)` saat aktif), `expiresAt` (harus > `now`), dan `isActive`.
- **Perlindungan Hapus (`DELETE /api/v1/admin/vouchers/:id`)**: Hanya diizinkan (*soft-delete* `deletedAt`) bila `claimedCount === 0 && usedCount === 0`. Jika sudah pernah diklaim/dipakai → `409 Conflict` (`VOUCHER_CANNOT_DELETE_CLAIMED`); admin diarahkan memakai `POST /:id/end`. Di level DB, FK `user_vouchers.voucherId` menggunakan `onDelete: Restrict`.

---

## 4. Cakupan Kategori Relasional 3 Tingkat & Skema Diskon

- **Zero Keyword Guessing**: Pencocokan kategori tidak lagi menebak kata kunci dari nama produk/deskripsi. Admin memilih node kategori 3 tingkat (`L1 -> L2 -> L3`) pada `targetCategoryIds`. `PRODUCT_CONTRACT.getCategoriesByIds()` mengekspansi seluruh `descendantIds` dalam 1 kueri database dan mempublikasikannya sebagai `resolvedCategoryIds` agar B2C Storefront dapat mengevaluasi kategori secara $O(1)$.
- **Skema Diskon**:
  - `FIXED_AMOUNT`: `discountAmount >= Rp 1.000`, `discount = min(discountAmount, qualifyingSubtotal)`.
  - `PERCENTAGE`: `discountPercent` antara `1–90%`, **wajib** memiliki `maxDiscountAmount >= Rp 1.000`, `discount = min(floor(qualifyingSubtotal * discountPercent / 100), maxDiscountAmount, qualifyingSubtotal)` menggunakan `Decimal.js`.
- **Visibilitas `PUBLIC` vs `PRIVATE`**:
  - `PUBLIC` (default): Tampil di `/promo`, beranda B2C, dan tab Vendor (`VendorPromotionsPage`).
  - `PRIVATE`: Disembunyikan dari `GET /vouchers`, `GET /vouchers/:id` (mengembalikan `404`), dan anonymous `POST /vouchers/validate` (mencegah enumerasi kode rahasia). Pembeli hanya dapat mengklaimnya via `POST /vouchers/claim-by-code` setelah login.

---

## 5. Subsidi 100% Platform & Kebijakan Pemulihan Saat Pembatalan

- **Akuntansi Subsidi (ADR-0003)**:
  - `BuyerPaid = max(0, Subtotal + ShippingCost - AllocatedDiscount)`
  - `NetPayout = Subtotal + ShippingCost - AdminFee` (pendapatan penjual **tidak pernah dipotong**).
- **Pemulihan Voucher (`restoreVoucherOnCancelInTx`)**:
  - Jika seluruh `SubOrder` dalam `ParentOrder` dibatalkan **sebelum pembayaran selesai (`!isPaid`)**: `UserVoucher.isUsed` dipulihkan menjadi `false`, `usedAt = null`, dan `Voucher.usedCount` dikurangi 1 (`GREATEST(usedCount - 1, 0)`).
  - Jika dibatalkan/refund **setelah dibayar (`isPaid === true`)**: voucher dianggap telah terpakai/hangus, dan refund dihitung proporsional terhadap uang riil yang dibayarkan pembeli (`BuyerPaid`).

---

## 6. Concurrency, Audit & Zero In-Memory Fallback

1. **Anti-Over-Claiming (`SELECT ... FOR UPDATE`)**: Baik `claimVoucher()` maupun `claimVoucherByCode()` mengunci baris `vouchers` via `SELECT * FROM vouchers WHERE ... FOR UPDATE` di dalam `prisma.$transaction`, memverifikasi `claimedCount < quota`, menyisipkan `UserVoucher` (`@@unique([userId, voucherId])`), dan menaikkan `claimedCount + 1` secara atomik.
2. **Anti-Double-Spending Saat Checkout**: `ParentOrderService.createParentOrder()` memanggil `prepareCheckoutVoucher()` **sebelum** `reserveStockAtomic()`, lalu mengeksekusi `markVoucherRedeemedInTx()` (`UPDATE user_vouchers SET isUsed = true, usedAt = NOW() WHERE id = $1 AND isUsed = false` + `Voucher.usedCount + 1`) di dalam `$transaction` yang sama.
3. **Audit Trail Penuh**: `createdByUserId`, `createdByName`, `updatedByUserId`, `updatedByName`, `endedByUserId`, `deletedByUserId` selalu diisi otomatis dari `ActorContext` JWT Admin.
4. **0 In-Memory Fallback**: Seluruh `inMemoryVouchers` & `inMemoryUserVouchers` telah dihapus total agar tidak pernah muncul voucher fiktif saat gangguan DB.

---

## 7. Referensi Silang

- Kontrak API & 16 ErrorCodes: [API Reference — Vouchers & Promos](../30-api-reference/vouchers-and-promos.md)
- Skema Database & Seed: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrol Keamanan & Audit Status: [Security Controls](../40-security/security-controls.md)
- Integrasi B2C Storefront: [B2C Promo & Voucher UX](../60-frontend-integration/b2c-promo-and-voucher-ux.md)
- Integrasi B2B Admin & Vendor: [B2B Admin Voucher Management UI](../60-frontend-integration/b2b-admin-voucher-management-ui.md)
