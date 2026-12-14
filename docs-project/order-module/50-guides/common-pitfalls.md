---
title: Common Pitfalls — 11 Kesalahan Umum di Order Module
module: order-module
doc_type: guide
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/order.module.ts
  - src/modules/chat/service/room.service.ts
  - src/prisma/order/schema.prisma
---

# Common Pitfalls — 11 Kesalahan Umum di Order Module

Kumpulan **11 jebakan nyata (*real-world pitfalls*)** yang paling sering ditemui saat mengembangkan atau memelihara `OrderModule` — sebagian berasal dari karakteristik domain *multi-vendor split checkout*, dan sebagian lainnya adalah *tech debt* aktual yang masih ada di kode produksi sehingga jangan sampai ditiru di fitur baru.

## Pitfall 1: Menghitung GMV dari `parent_orders` Alih-Alih `sub_orders`

**Mengapa fatal?** Satu `ParentOrder` dapat memiliki 3 `SubOrder` dari 3 toko berbeda: 2 toko `COMPLETED` dan 1 toko `CANCELLED`/`RETURNED`. Jika Anda menjumlahkan `parent_orders.totalAmount`, omzet yang batal ikut terhitung dan angka subsidi voucher membuat total tidak pernah klop dengan laporan vendor! **Single Source of Truth (SSOT) GMV adalah tabel `sub_orders`** (`CompletedGross + EscrowGross`).

```ts
// SALAH (Bad): Menggunakan parent_orders untuk GMV platform
const wrongGmv = await this.prisma.parentOrder.aggregate({
  where: { paymentStatus: 'PAID' },
  _sum: { totalAmount: true },
});

// BENAR (Good): Agregasi dari sub_orders (sesuai getPlatformDashboardStats L1380)
const validSubOrdersAgg = await this.prisma.subOrder.aggregate({
  where: {
    paymentStatus: 'PAID',
    status: { notIn: ['CANCELLED', 'RETURNED'] },
  },
  _sum: { subtotal: true, shippingCost: true, adminFeeAmount: true },
});
const totalGMV =
  Number(validSubOrdersAgg._sum.subtotal ?? 0) +
  Number(validSubOrdersAgg._sum.shippingCost ?? 0);
```

---

## Pitfall 2: Lupa Mengosongkan State Keranjang Saat Logout di Frontend/Client

**Mengapa fatal?** `OrderModule` menerapkan **Force-Login Cart** (`CartController` wajib `JwtAuthGuard`, tanpa *guest cart*). Jika klien/storefront tidak membersihkan state keranjang lokal (`clearLocalCart()`) saat pengguna *logout* atau berganti akun di perangkat bersama, item milik Akun A dapat tampil di UI Akun B lalu memicu kesalahan *cart sync* atau checkout ke alamat salah.

```ts
// SALAH (Bad): Logout hanya menghapus token tanpa mereset store keranjang klien
async function handleLogout() {
  await api.post('/auth/logout');
  authStore.clearUser();
}

// BENAR (Good): Selalu reset state cart lokal (jangan panggil DELETE /api/v1/cart milik DB user!)
async function handleLogout() {
  await api.post('/auth/logout');
  authStore.clearUser();
  cartStore.resetLocalState(); // Bersihkan memori/localStorage UI, biarkan Cart DB user aman
}
```

---

## Pitfall 3: Menggunakan `Float` / `Number` JS untuk Operasi Aritmetika Uang

**Mengapa fatal?** Tipe `Float` (seperti pada model legacy `Order`) rentan terhadap galat presisi IEEE-754 (`0.1 + 0.2 = 0.30000000000000004`) yang menyebabkan selisih Rp 1 saat rekonsiliasi buku besar dan *SellerWallet*. Seluruh tabel aktif memakai `@db.Decimal(12, 2)` (dan `@db.Decimal(5, 2)` untuk `adminFeePercent`).

```ts
// SALAH (Bad): Operasi floating-point JS mentah
const adminFee = Number(subOrder.subtotal) * (Number(subOrder.adminFeePercent) / 100);
const netPayout = Number(subOrder.subtotal) + Number(subOrder.shippingCost) - adminFee;

// BENAR (Good): Gunakan Decimal dari decimal.js hingga tahap penyimpanan/serialization
import { Decimal } from 'decimal.js';

const subtotal = new Decimal(subOrder.subtotal.toString());
const shippingCost = new Decimal(subOrder.shippingCost.toString());
const adminFee = subtotal.times(subOrder.adminFeePercent.toString()).dividedBy(100);
const netPayout = subtotal.plus(shippingCost).minus(adminFee);
```

---

## Pitfall 4: Memotong Subsidi Voucher Platform dari `netPayoutAmount` Penjual atau Membagi Diskon Kategori Secara Naif

**Mengapa fatal?** Kebijakan bisnis Larisin adalah **100% Platform-Funded Voucher Subsidy**. Voucher platform (`GADGETON50K`, `HEMAT20K`, `AUDIO20PCT`, dll.) hanya mengurangi uang yang dibayar pembeli (`buyerPaidAmount`), **bukan** pendapatan bersih penjual (`netPayoutAmount`). Selain itu, **dilarang** membagi diskon voucher kategori secara naif memakai rasio `subOrder.subtotal / parentSubtotal` karena toko non-eligible akan ikut terpotong diskonnya! Selalu gunakan nilai persisten `SubOrder.discountAmount` (dari `allocateVoucherDiscountProrata` saat checkout) melalui `resolveSubOrderAllocatedDiscount()`.

```ts
// SALAH (Bad): Mengurangi netPayout penjual atau membagi rata tanpa membaca SubOrder.discountAmount
const wrongNetPayout = subtotal.plus(shippingCost).minus(adminFee).minus(allocatedDiscount);
const wrongDiscount = (subOrder.subtotal / parentOrder.subtotal) * parentOrder.discountAmount;

// BENAR (Good): Baca alokasi persisten (0 eksplisit utk toko non-eligible; fallback hanya bila null/legacy)
const allocatedDiscount = resolveSubOrderAllocatedDiscount({
  persistedSubOrderDiscount: subOrder.discountAmount,
  subOrderSubtotal: subtotal.toNumber(),
  parentSubtotal: Number(parentOrder.subtotal || 0),
  parentDiscount: Number(parentOrder.discountAmount || 0),
});
const netPayoutAmount = subtotal.plus(shippingCost).minus(adminFee);
const buyerPaidAmount = Decimal.max(
  0,
  subtotal.plus(shippingCost).minus(allocatedDiscount),
);
```

---

## Pitfall 5: Menormalisasi Status `PACKED` Menjadi `PROCESSING` di Database

**Mengapa fatal?** Di UI pembeli (B2C), status `PACKED` sering ditampilkan dengan label ramah pengguna `"Sedang Dikemas"` / `"Diproses"`. Namun di **database `sub_orders`**, status `PACKED` memiliki konsekuensi hukum transaksi berbeda: pada `PROCESSING` pembeli dapat membatalkan pesanan secara **instan**, sedangkan pada `PACKED` pembatalan **wajib menunggu persetujuan penjual (SLA 24 jam)** melalui kolom `cancelRequestedAt`.

```ts
// SALAH (Bad): Mengubah PACKED menjadi PROCESSING saat menyimpan di backend
const statusToSave = incomingStatus === 'PACKED' ? 'PROCESSING' : incomingStatus;
await this.prisma.subOrder.update({ where: { id }, data: { status: statusToSave } });

// BENAR (Good): Simpan status granular 'PACKED' apa adanya di DB; normalisasi label hanya di UI B2C
await this.prisma.subOrder.update({ where: { id }, data: { status: 'PACKED' } });
```

---

## Pitfall 6: Menebus Voucher Tanpa Kondisional Atomik `updateMany({ isUsed: false })`

**Mengapa fatal?** Melakukan `findUnique` untuk mengecek `isUsed === false` lalu diikuti `update({ where: { id }, data: { isUsed: true } })` membuka celah **TOCTOU (*Time-of-Check to Time-of-Use*) double-spend**: dua request checkout paralel dapat sama-sama lulus cek awal dan memakai voucher yang sama dua kali.

```ts
// SALAH (Bad): Read-then-write tidak atomik (rawan double-spend)
const uv = await tx.userVoucher.findUnique({ where: { id: userVoucherId } });
if (!uv || uv.isUsed) throw new BadRequestAppException('Voucher sudah dipakai');
await tx.userVoucher.update({ where: { id: userVoucherId }, data: { isUsed: true } });

// BENAR (Good): Atomic conditional updateMany di dalam $transaction (parent-order.service.ts L705)
const updated = await tx.userVoucher.updateMany({
  where: { id: userVoucherId, isUsed: false },
  data: { isUsed: true },
});
if (updated.count === 0) {
  throw new BadRequestAppException(
    'Voucher ini sudah digunakan pada transaksi lain',
    ErrorCode.BAD_REQUEST,
  );
}
```

---

## Pitfall 7: Menempatkan Rute Parametrik `GET vouchers/:id` Sebelum `GET vouchers/my` & Fallback `userId` Tak Terpercaya

**Mengapa fatal?** Ini adalah bug aktual pada `VoucherController` (`voucher.controller.ts` L38 vs L105 & L117–150):

1. Jika `@Get('vouchers/:id')` dideklarasikan sebelum `@Get('vouchers/my')`, Fastify/NestJS dapat mencocokkan string `"my"` sebagai parameter `:id`.
2. Memakai `OptionalJwtAuthGuard` lalu jatuh kembali ke `queryUserId || bodyUserId || req.headers['x-user-id']` memungkinkan penyerang memalsukan `userId` milik orang lain (**IDOR**).

```ts
// SALAH (Bad): Rute :id di atas /my dan membaca userId dari query/header mentah
@Get('vouchers/:id')
getById(@Param('id') id: string) { /* ... */ }

@Get('vouchers/my')
@UseGuards(OptionalJwtAuthGuard)
getMy(@Req() req: any, @Query('userId') queryUserId?: string) {
  const userId = req.user?.id || queryUserId || req.headers['x-user-id'];
}

// BENAR (Good): Rute statis /my di atas /:id, wajib JwtAuthGuard, userId hanya dari JWT
@Get('vouchers/my')
@UseGuards(JwtAuthGuard)
getMyVouchers(@CurrentActor() actor: ActorContext) {
  return this.parentOrderService.getUserClaimedVouchers(actor.userId);
}

@Get('vouchers/:id')
getVoucherById(@Param('id') id: string) {
  return this.parentOrderService.getVoucherById(id);
}
```

---

## Pitfall 8: Menerima `@Body() data: any` Tanpa Kelas DTO `class-validator`

**Mengapa fatal?** `ValidationPipe` global tidak bisa memvalidasi tipe atau menghapus properti ilegal apabila parameter controller bertipe `any` atau tipe *inline* TypeScript (karena tipe TypeScript hilang saat runtime kompilasi ke JS). Pola ini masih tersisa di `SettingsController.updateSettings` dan `VoucherController.validateVoucher` dan **tidak boleh diulang**.

```ts
// SALAH (Bad): Tipe inline / any tidak divalidasi oleh ValidationPipe saat runtime
@Put()
async updateSettings(@Body() data: any) {
  return this.settingsService.updateSettings(data);
}

// BENAR (Good): Gunakan kelas DTO berdekorator class-validator
@Put()
async updateSettings(@Body() dto: UpdatePlatformSettingsDto) {
  return this.settingsService.updateSettings(dto);
}
```

---

## Pitfall 9: Mengecek `user?.shopId` Alih-Alih `tenant_permissions[subOrder.shopId]` pada Rute Dispute

**Mengapa fatal?** Pada sistem RBAC multi-tenant Larisin, seorang penjual atau staf toko membawa izin per toko di dalam klaim `user.tenant_permissions[shopId]`. Pemeriksaan naif `subOrder.shopId === user?.shopId` (yang saat ini masih ada di `getSubOrderDispute`, `respondSubOrderDispute`, `confirmSubOrderReturnReceived`, dan `DisputeMediaController`) akan gagal (*false 403*) untuk akun staf atau pemilik multi-toko.

```ts
// SALAH (Bad): Mengandalkan properti top-level user?.shopId yang tidak standar
const isSeller = subOrder.shopId === user?.shopId;

// BENAR (Good): Cek peta tenant_permissions[subOrder.shopId] + live fallback USER_CONTRACT
let isSeller =
  actor.tenantPermissions?.[subOrder.shopId]?.includes('order:process') ?? false;

if (!isSeller && actor.userId) {
  const check = await this.userContract.validateUserPermissions(
    actor.userId,
    ['order:process'],
    subOrder.shopId,
  );
  isSeller = check.is_authorized;
}
```

---

## Pitfall 10: Mengimpor `OrderPrismaService` Langsung dari Modul Lain

**Mengapa fatal?** Melanggar isolasi *Bounded Context* database `larisin_orders`. Saat ini `ChatModule` (`src/modules/chat/service/room.service.ts` L14) masih menginjeksi `OrderPrismaService` secara langsung — ini adalah **anti-pattern legacy yang dijadwalkan untuk direfaktor**. Setiap perubahan skema `sub_orders` berisiko mematahkan modul lain secara diam-diam.

```ts
// SALAH (Bad): Akses langsung tabel DB order dari modul lain (seperti di ChatModule RoomService)
constructor(private readonly orderPrisma: OrderPrismaService) {}
const order = await this.orderPrisma.subOrder.findUnique({ where: { id: orderId } });

// BENAR (Good): Konsumsi token kontrak resmi ORDER_CONTRACT atau PLATFORM_SETTINGS_CONTRACT
constructor(
  @Inject(ORDER_CONTRACT) private readonly orderContract: IOrderContract,
) {}
const order = await this.orderContract.getOrderById(orderId);
```

---

## Pitfall 11: `@Cron` Scheduler Wajib Memakai Redis Distributed Lock (Dispute SLA vs Reservation Sweeper)

**Status per 2026-12-14:** `OrderModule` kini memiliki `OrderReservationSweeperScheduler` (`@Cron(CronExpression.EVERY_MINUTE)` dengan Redis distributed lock `lock:order:reservation-sweeper`) untuk membatalkan pesanan `PENDING/UNPAID` yang melewati `paymentExpiresAt` dan merilis `StockReservation`. Namun untuk Dispute SLA (`evaluateExpiredDisputes()`), evaluasi tetap bersifat *lazy* saat vendor membuka `GET /api/v1/shops/:shopId/orders`. Jangan pernah menambahkan `@Cron` baru tanpa Redis distributed lock.

```ts
// SALAH (Bad): Mengasumsikan dispute berstatus PENDING_SELLER_REVIEW pasti sudah otomatis
// diputuskan begitu sellerResponseDeadline lewat tanpa ada pemicu
const isAutoApprovedAlready = dispute.sellerResponseDeadline < new Date();

// BENAR (Good): Selalu evaluasi status aktual di DB, dan bila perlu eksekusi penegakan SLA
// melalui endpoint arbitrase admin atau tambahkan @Cron terjadwal dengan distributed lock Redis
if (dispute.status === 'PENDING_SELLER_REVIEW' && dispute.sellerResponseDeadline <= new Date()) {
  // Tangani sebagai SLA overdue (panggil arbitrase / evaluasi SLA secara eksplisit)
}
```

---

## Pitfall 12: Jebakan `Prisma.Decimal instanceof Decimal` (Prisma 7) & Falsy `0` pada Stok

**Mengapa fatal?**
1. Di Prisma 7, instance `Decimal` yang dikembalikan model database berasal dari class internal `Decimal2`, sehingga `value instanceof Decimal` (dari paket `decimal.js`) bernilai **`false`** meskipun `Decimal.isDecimal(value)` bernilai **`true`**. Unit test dengan mock JS `number` tidak akan menangkap bug ini, sementara runtime PostgreSQL nyata akan melempar `RangeError` (HTTP 500). Selalu gunakan `normalizeMoneyInput()` (`Decimal.isDecimal(value)` + cek method `.toFixed` & `.toString`).
2. Di JavaScript/TypeScript frontend, `0 || 10` bernilai `10`. Jangan pernah memakai operator `||` untuk fallback stok (`product.stock || 10`), karena produk habis (`stock === 0`) akan terlihat masih memiliki stok `10`. Selalu pakai pengecekan numerik eksplisit atau nullish coalescing (`??`).

## Referensi Terkait

- [40-security/security-controls.md](../40-security/security-controls.md) — Backlog prioritas P0–P3 untuk memperbaiki celah yang dibahas di atas.
- [50-guides/protecting-an-order-endpoint.md](./protecting-an-order-endpoint.md) — Template lengkap endpoint yang aman & bebas `any`.
- [50-guides/integrating-order-contracts-and-events.md](./integrating-order-contracts-and-events.md) — Panduan kontrak resmi lintas modul.
