---
title: Panduan Pengujian (Testing) & QA Matrix Order Module
module: order-module
doc_type: guide
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/cart.service.spec.ts
  - src/modules/order/domain/cart-availability.policy.spec.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/admin.report.controller.ts
  - src/core/guards/permissions.guard.spec.ts
  - src/core/security/api-rate-limit.guard.spec.ts
  - package.json
---

# Panduan Pengujian (Testing) & QA Matrix Order Module

Dokumen ini memaparkan status pengujian otomatis `OrderModule` saat ini secara jujur, cara menjalankan *native test runner* Node.js (`node:test` + `tsx`) di Linux/macOS dan Windows, **2 template unit test siap jalan** berpola **Arrange-Act-Assert**, serta **QA & Engineering Testing Matrix** untuk pengujian regresi sebelum rilis.

## 1. Status Unit Test Saat Ini (Transparansi)

> [!NOTE] Cakupan Unit Test Aktif di `src/modules/order/`
> Per `2026-12-09`, `src/modules/order/` telah memiliki unit test `node:test` pada domain & service inti:
> - `src/modules/order/domain/cart-availability.policy.spec.ts` (7-state availability machine, `Prisma.Decimal` / `Decimal2` handling, harga IDR, varian)
> - `src/modules/order/service/cart.service.spec.ts` (Zero-Trust add/update, Opsi A adjustment, restock auto-recovery, snapshot fallback, bulk delete unavailable, limit 100, retry `P2002`/`P2034`)
> - `src/modules/order/domain/order-pricing.policy.spec.ts`
> - `src/modules/order/domain/voucher-*.policy.spec.ts` & `src/modules/order/service/voucher.service.spec.ts`
>
> Setiap PR baru yang mengubah kalkulasi diskon/komisi, state machine `Cart`/`SubOrder`, klaim voucher, pembatalan, atau sengketa **wajib** menambahkan atau memperbarui unit test `*.spec.ts` menggunakan standar `node:test` di bawah ini.

---

## 2. Menjalankan Native Test Runner (`node:test` + `tsx`)

Larisin Monolith **tidak** memakai Jest maupun Vitest, melainkan *native test runner* Node.js (`node:test` dan `node:assert/strict`) yang dijalankan langsung lewat `tsx`.

### Linux / macOS / Git Bash

```bash
# Menjalankan test core yang relevan dengan OrderModule (RBAC & Rate Limit)
npx tsx --test src/core/guards/permissions.guard.spec.ts \
  src/core/security/api-rate-limit.guard.spec.ts

# Menjalankan unit test OrderModule baru yang Anda buat
npx tsx --test src/modules/order/service/order-pricing.spec.ts

# Verifikasi TypeScript & linter sebelum push
pnpm run typecheck
pnpm run lint
```

### Windows PowerShell

Gunakan `npx.cmd` agar tidak terbentur kebijakan eksekusi skrip `.ps1` PowerShell:

```powershell
# Menjalankan test core yang relevan dengan OrderModule
npx.cmd tsx --test src/core/guards/permissions.guard.spec.ts src/core/security/api-rate-limit.guard.spec.ts

# Menjalankan seluruh file *.spec.ts di src/modules/order (jika sudah dibuat)
npx.cmd tsx --test "src/modules/order/**/*.spec.ts"

# Verifikasi TypeScript & linter
pnpm run typecheck
pnpm run lint
```

---

## 3. Dua Template Unit Test Siap Jalan (Arrange-Act-Assert)

Kedua file template berikut dapat langsung disalin ke `src/modules/order/service/` dan dieksekusi dengan `npx.cmd tsx --test` (Windows) atau `npx tsx --test` (Bash).

### Template 1: Subsidi Voucher Proporsional & Net Payout Komisi 2%

Menguji rumus finansial inti `ParentOrderService`:

- Subsidi voucher ditanggung **100% oleh platform**, sehingga `netPayoutAmount` penjual **tidak terpotong** oleh diskon voucher.
- Komisi `2.0%` hanya dikenakan pada **`subtotal` produk**, bukan pada `shippingCost`.
- Alokasi diskon proporsional per `SubOrder` menentukan `buyerPaidAmount` riil sebagai batas atas refund (`maxRefund`).

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';

interface SubOrderFinancialInput {
  subtotal: Decimal;
  shippingCost: Decimal;
  adminFeePercent: Decimal;
  parentSubtotal: Decimal;
  parentDiscount: Decimal;
}

function calculateSubOrderFinancials(input: SubOrderFinancialInput) {
  const adminFeeAmount = input.subtotal
    .times(input.adminFeePercent)
    .dividedBy(100)
    .ceil();

  // Pendapatan bersih penjual: subtotal + ongkir - komisi (subsidi voucher 100% ditanggung platform)
  const netPayoutAmount = input.subtotal
    .plus(input.shippingCost)
    .minus(adminFeeAmount);

  // Alokasi diskon proporsional untuk menentukan uang riil pembeli (maxRefund)
  const allocatedDiscount = input.parentSubtotal.gt(0)
    ? Math.round(
        input.subtotal
          .dividedBy(input.parentSubtotal)
          .times(input.parentDiscount)
          .toNumber(),
      )
    : input.parentDiscount.toNumber();

  const buyerPaidAmount = Math.max(
    0,
    input.subtotal
      .plus(input.shippingCost)
      .minus(allocatedDiscount)
      .toNumber(),
  );

  return {
    adminFeeAmount: adminFeeAmount.toNumber(),
    netPayoutAmount: netPayoutAmount.toNumber(),
    allocatedDiscount,
    buyerPaidAmount,
  };
}

describe('Order Financial Math — Proportional Voucher Subsidy & 2% Commission', () => {
  it('menghitung komisi 2% hanya dari subtotal produk dan menjaga netPayout penjual utuh saat memakai voucher', () => {
    // Arrange: Checkout 2 toko (Toko A subtotal 1.000.000 + ongkir 20.000; Toko B subtotal 500.000)
    // Total parentSubtotal = 1.500.000, voucher platform GADGETON50K = 50.000
    const shopAInput: SubOrderFinancialInput = {
      subtotal: new Decimal(1_000_000),
      shippingCost: new Decimal(20_000),
      adminFeePercent: new Decimal(2),
      parentSubtotal: new Decimal(1_500_000),
      parentDiscount: new Decimal(50_000),
    };

    // Act
    const result = calculateSubOrderFinancials(shopAInput);

    // Assert
    assert.equal(result.adminFeeAmount, 20_000); // 2% x 1.000.000 (bukan dari ongkir)
    assert.equal(result.netPayoutAmount, 1_000_000); // 1.000.000 + 20.000 - 20.000 (tidak dikurangi voucher)
    assert.equal(result.allocatedDiscount, 33_333); // round((1.000.000 / 1.500.000) * 50.000)
    assert.equal(result.buyerPaidAmount, 986_667); // 1.020.000 - 33.333
  });

  it('menjamin buyerPaidAmount tidak pernah negatif bila voucher melebihi subtotal + ongkir', () => {
    // Arrange
    const smallOrder: SubOrderFinancialInput = {
      subtotal: new Decimal(15_000),
      shippingCost: new Decimal(5_000),
      adminFeePercent: new Decimal(2),
      parentSubtotal: new Decimal(15_000),
      parentDiscount: new Decimal(50_000),
    };

    // Act
    const result = calculateSubOrderFinancials(smallOrder);

    // Assert
    assert.equal(result.buyerPaidAmount, 0);
    assert.equal(result.adminFeeAmount, 300);
    assert.equal(result.netPayoutAmount, 19_700);
  });
});
```

### Suite Unit Test Zero-Decimal IDR & Domain Policy Aktual (`npx tsx --test`)
- `src/core/domain/idr-money.policy.spec.ts` (termasuk property test 10.000 transaksi acak)
- `src/core/services/report-exporter.service.spec.ts` (XLSX true integer & CSV strict integer)
- `src/modules/order/domain/order-pricing.policy.spec.ts`
- `src/modules/order/domain/voucher-allocation.policy.spec.ts`
- `src/modules/order/domain/voucher-eligibility.policy.spec.ts`
- `src/modules/payment/utils/midtrans-metadata.util.spec.ts`

### Template 2: Validasi Transisi Status `SubOrder` & Pembatalan Berbasis Fase

Menguji aturan mesin status di `ParentOrderService.updateSubOrderStatus` (baris 2687–2739) dan `cancelSubOrder` (baris 2795–2882):

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

type SubOrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PROCESSING'
  | 'PACKED'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'RETURNED';

function validateVendorStatusUpdate(
  targetStatus: SubOrderStatus,
  trackingNumber?: string,
  existingTrackingNumber?: string | null,
): { requiredPermission: 'order:process' | 'order:ship' } {
  if (targetStatus === 'DELIVERED' || targetStatus === 'COMPLETED') {
    throw new Error('Vendor tidak diizinkan mengubah status ke DELIVERED atau COMPLETED');
  }
  if (!['PROCESSING', 'PACKED', 'SHIPPED'].includes(targetStatus)) {
    throw new Error('Status target vendor tidak valid');
  }
  if (targetStatus === 'SHIPPED' && !trackingNumber && !existingTrackingNumber) {
    throw new Error('Nomor resi pengiriman wajib diisi saat status SHIPPED');
  }
  return {
    requiredPermission: targetStatus === 'SHIPPED' ? 'order:ship' : 'order:process',
  };
}

function resolveBuyerCancellationMode(
  currentStatus: SubOrderStatus,
): 'INSTANT_CANCEL' | 'REQUEST_SELLER_APPROVAL' {
  if (currentStatus === 'SHIPPED') {
    throw new Error('Pesanan dalam pengiriman tidak dapat dibatalkan');
  }
  if (['DELIVERED', 'COMPLETED', 'RETURNED', 'CANCELLED'].includes(currentStatus)) {
    throw new Error('Pesanan tidak memenuhi syarat pembatalan');
  }
  if (currentStatus === 'PACKED') {
    return 'REQUEST_SELLER_APPROVAL';
  }
  return 'INSTANT_CANCEL'; // PENDING, PAID, PROCESSING
}

describe('SubOrder State Machine & Phase-Based Cancellation', () => {
  it('mewajibkan izin order:ship dan nomor resi saat vendor mengubah status ke SHIPPED', () => {
    // Arrange & Act & Assert
    assert.throws(
      () => validateVendorStatusUpdate('SHIPPED', undefined, null),
      /Nomor resi pengiriman wajib diisi/,
    );

    const allowed = validateVendorStatusUpdate('SHIPPED', 'JNE-2026-998877', null);
    assert.equal(allowed.requiredPermission, 'order:ship');
  });

  it('menolak vendor yang mencoba mengubah status ke COMPLETED secara langsung', () => {
    // Arrange & Act & Assert
    assert.throws(
      () => validateVendorStatusUpdate('COMPLETED'),
      /Vendor tidak diizinkan mengubah status ke DELIVERED atau COMPLETED/,
    );
  });

  it('menerapkan aturan fase pembatalan: instan pada PAID/PROCESSING, minta persetujuan pada PACKED, blokir pada SHIPPED', () => {
    // Arrange & Act & Assert
    assert.equal(resolveBuyerCancellationMode('PENDING'), 'INSTANT_CANCEL');
    assert.equal(resolveBuyerCancellationMode('PAID'), 'INSTANT_CANCEL');
    assert.equal(resolveBuyerCancellationMode('PROCESSING'), 'INSTANT_CANCEL');
    assert.equal(resolveBuyerCancellationMode('PACKED'), 'REQUEST_SELLER_APPROVAL');

    assert.throws(
      () => resolveBuyerCancellationMode('SHIPPED'),
      /tidak dapat dibatalkan/,
    );
  });
});
```

---

## 4. QA & Engineering Testing Matrix

Gunakan matriks berikut sebagai daftar periksa wajib pada tahap QA Staging sebelum rilis fitur yang menyentuh `OrderModule`:

| Area Uji | Skenario Pengujian | Endpoint / Aksi | Ekspektasi Hasil (Code-Verified) |
| --- | --- | --- | --- |
| **1. Force-Login Cart** | Tambah item tanpa JWT vs dengan JWT; tambah produk melebihi stok | `POST /api/v1/cart/items` | Tanpa JWT → `401 Unauthorized`; stok kurang → `400 Bad Request` (`checkStockAvailability`); sukses → item tersimpan dengan `shopId` & terhidrasi saat `GET /api/v1/cart` |
| **2. Multi-Store Split Checkout** | Checkout 2 produk dari 2 toko berbeda dengan harga klien dimanipulasi lebih murah | `POST /api/v1/orders/parent` | Terbentuk **1 `ParentOrder` + 2 `SubOrder`**; harga klien ditimpa oleh harga katalog (`[Anti-Price Tampering]`); `adminFeePercent = 2.0%` hanya dari subtotal produk; ongkir selisih `> 500` IDR ditolak `400` |
| **3. Voucher Double-Spend** | Kirim 2 request `POST /api/v1/orders/parent` paralel memakai `voucherId` milik `usr_buyer_001` yang sama | `POST /api/v1/orders/parent` (konkuren) | Tepat **1 request sukses (`201`)** menandai `user_vouchers.isUsed = true`; request kedua gagal `400 Bad Request` dan seluruh transaksi kedua *rollback* |
| **4. Alur `PACKED` & Fulfillment** | Vendor ubah status `PAID` → `PROCESSING` → `PACKED` → `SHIPPED` (dengan dan tanpa resi) | `PUT /api/v1/orders/suborder/:id/status` | Tanpa resi saat `SHIPPED` → `400`; staf tanpa `order:ship` → `403`; target `COMPLETED` oleh vendor → `400`; status `PACKED` tersimpan utuh di DB |
| **5. Cancel Berbasis Fase & Refund** | Pembeli batal di `PAID` vs `PACKED` vs `SHIPPED` | `POST /api/v1/orders/suborder/:id/cancel` | `PAID` → batal instan (`CANCELLED`, `paymentStatus = REFUNDED`), pulihkan voucher jika semua sub-order batal, emit `suborder.cancelled_refund_required` sebesar `buyerPaidAmount` proporsional; `PACKED` → set `cancelRequestedAt` (bukan status baru) & emit `suborder.cancel_requested`; `SHIPPED` → `400` |
| **6. Dispute 7 Hari & Lazy SLA** | Ajukan komplain hari ke-3 vs hari ke-8 pasca-`COMPLETED`; unggah foto 5 MB & video > 50 MB; uji SLA expired | `POST /orders/suborder/:id/dispute`, `POST .../media/video/initiate`, `GET /shops/:shopId/orders` | Hari ke-3 → `RETURN_REQUESTED` & `PENDING_SELLER_REVIEW` (`sellerResponseDeadline = +72 jam`); hari ke-8 → `400` (garansi 7 hari habis); video > 50 MB → `400`; setelah deadline lewat & vendor memanggil `GET /shops/:shopId/orders`, `evaluateExpiredDisputes()` otomatis memproses auto-approve |
| **7. Revenue Masking & Portal Segregation** | Akses `GET /shops/:shopId/dashboard/stats` dengan staf gudang (tanpa `report:read`) vs Admin Platform | `GET /api/v1/shops/:shopId/dashboard/stats` | Staf gudang → `200 OK` dengan seluruh field revenue `0`; Admin Platform (`SUPER_ADMIN`) → **`403 Forbidden`** (Strict Portal Segregation) |
| **8. Bulk Export XLSX / CSV** | Ekspor laporan vendor summary & daftar pesanan toko format `xlsx` dan `csv` | `POST /api/v1/admin/reports/vendors-summary/export`, `POST /api/v1/shops/:shopId/orders/export` | Respons berupa binary `StreamableFile` (**bukan** JSON envelope), header `Content-Disposition: attachment`, maksimum `5000` baris |

## Referensi Terkait

- [50-guides/local-setup-and-configuration.md](./local-setup-and-configuration.md) — Akun demo & 4 voucher hasil seeding untuk eksekusi QA Matrix.
- [40-security/security-controls.md](../40-security/security-controls.md) — Daftar celah P0–P3 yang perlu diverifikasi saat *security regression*.
- [20-business-flows/order-state-machine-and-fulfillment.md](../20-business-flows/order-state-machine-and-fulfillment.md) — Diagram lengkap 13 status `SubOrder`.
