---
title: Kesalahan Umum & Anti-Patterns VendorModule
module: vendor-module
doc_type: guide
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/core/guards/permissions.guard.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/prisma/vendor/schema.prisma
---

# Kesalahan Umum & Anti-Patterns VendorModule

Daftar **11 kesalahan paling sering terjadi** saat mengembangkan atau mengintegrasikan `VendorModule` beserta perbandingan kode **SALAH (Bad)** vs **BENAR (Good)**. Baca halaman ini sebelum membuka PR yang menyentuh dompet, penarikan dana, RBAC multi-tenant, media KYC, atau frontend Seller Center.

---

## 1. Memakai `number` JavaScript untuk Aritmetika Keuangan

Floating-point IEEE 754 di JavaScript menyebabkan kesalahan pembulatan (`0.1 + 0.2 === 0.30000000000000004`) dan berisiko membuat saldo tidak cocok saat audit ledger. Semua kolom keuangan pada `schema.prisma` bertipe `Decimal(15, 2)`.

```ts
// SALAH (Bad) - Aritmetika float rawan drift desimal
const fee = 5000;
const netAmount = Number(wallet.balance) - Number(amount) - fee;
if (netAmount < 600000) {
  throw new BadRequestAppException('Saldo tidak cukup');
}
```

```ts
// BENAR (Good) - Gunakan Decimal dari 'decimal.js' secara konsisten
import { Decimal } from 'decimal.js';

const balance = new Decimal(wallet.balance.toString());
const amountDecimal = new Decimal(amount.toString());
const bufferBalance = new Decimal(600000);
const maxWithdrawable = balance.minus(bufferBalance);

if (amountDecimal.gt(maxWithdrawable)) {
  throw new BadRequestAppException('Nominal penarikan melebihi saldo dapat ditarik');
}
```

## 2. Mengubah `seller_wallets` Tanpa `SELECT ... FOR UPDATE` atau Tanpa Baris Ledger

Mengupdate `balance` tanpa *pessimistic row lock* membuka celah *race condition* (dua penarikan bersamaan menguras saldo menjadi negatif), sedangkan mengupdate saldo tanpa `WalletTransaction` merusak rekonsiliasi *double-entry*.

```ts
// SALAH (Bad) - Read-then-write tanpa lock & tanpa catatan ledger
const wallet = await this.prisma.sellerWallet.findUnique({ where: { shopId } });
if (Number(wallet.balance) >= amount) {
  await this.prisma.sellerWallet.update({
    where: { shopId },
    data: { balance: { decrement: amount } },
  });
}
```

```ts
// BENAR (Good) - Transaksi ACID + Pessimistic Row Lock + Immutable Ledger
await this.prisma.$transaction(async (tx) => {
  const wallets = await tx.$queryRaw<Array<{ id: string; balance: string }>>`
    SELECT id, balance FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE
  `;
  const wallet = wallets[0];
  if (!wallet) throw new NotFoundAppException('Dompet tidak ditemukan', ErrorCode.WALLET_NOT_FOUND);

  await tx.sellerWallet.update({
    where: { id: wallet.id },
    data: { balance: { decrement: amountDecimal }, frozenBalance: { increment: amountDecimal } },
  });

  await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      transactionType: 'DEBIT',
      amount: amountDecimal,
      description: `Pengajuan penarikan #${withdrawalId}`,
      referenceId: withdrawalId,
    },
  });
});
```

## 3. Lupa Idempotency Key `referenceId` pada Kredit Escrow & Refund

Event `suborder.completed` maupun callback webhook `payout.failed` dapat terkirim lebih dari sekali (*at-least-once delivery*). Tanpa pengecekan `referenceId` unik pada `wallet_transactions`, toko bisa menerima kredit saldo ganda!

```ts
// SALAH (Bad) - Tidak menyertakan referenceId unik saat kredit saldo
await this.walletService.addFunds(shopId, netAmount, 'Pendapatan pesanan selesai');
```

```ts
// BENAR (Good) - Selalu kirim referenceId deterministik (subOrderId / payout-failed-<id>)
await this.walletService.addFunds(
  payload.shopId,
  payload.netAmount,
  `Pendapatan dari pesanan selesai #${payload.subOrderId}`,
  payload.subOrderId, // Dicek di dalam transaksi ber-lock & dijaga @unique di DB
);
```

## 4. Mengambil Dokumen KTP/NPWP Lewat `axios` Blob di Frontend Admin

Dokumen KYC berada di origin File Gateway/MinIO yang sering memblokir CORS *credentialed fetch* atau merusak rendering PDF/image besar di memori browser.

```ts
// SALAH (Bad) - Memaksa unduh KTP/NPWP lewat axios blob di browser
const res = await axios.get(shop.documentKtpUrl, { responseType: 'blob' });
const objectUrl = URL.createObjectURL(res.data);
window.open(objectUrl);
```

```tsx
// BENAR (Good) - Gunakan tautan navigasi native dengan rel keamanan
<a
  href={shop.documentKtpUrl}
  target="_blank"
  rel="noopener noreferrer"
>
  Lihat Dokumen KTP
</a>
```

## 5. Lupa `isTenantSpecific: true` pada Endpoint Toko

Tanpa `isTenantSpecific: true`, `PermissionsGuard` akan mengizinkan staf Toko A mengakses Toko B (karena pengecekan fallback memeriksa seluruh nilai di `Object.values(tenantPermissions)`) DAN meloloskan `SUPER_ADMIN` sehingga melanggar *Strict Portal Segregation*.

```ts
// SALAH (Bad) - Bocor lintas toko & meloloskan SUPER_ADMIN!
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'shop:update' })
@Patch(':shopId')
updateShop(@Param('shopId') shopId: string) { /* ... */ }
```

```ts
// BENAR (Good) - Kunci ketat pada :shopId & blokir Platform Admin/Staff
@UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
@RequirePermissions({ action: 'shop:update', isTenantSpecific: true })
@Patch(':shopId')
updateShop(@Param('shopId') shopId: string, @CurrentActor() actor: ActorContext) { /* ... */ }
```

## 6. Mengirim `fileId` UUID Mentah ke Endpoint Registrasi / Verifikasi KYC

Walaupun `RegisterShopDto` masih menerima properti legacy `*FileId`, `VendorService.registerShop()` secara ketat memanggil `isValidSafeStorageUrl(trimmed, { allowUuid: false })` sehingga UUID mentah seperti `550e8400-e29b-41d4-a716-446655440000` akan **diabaikan** dan memicu error `400 KYC_DOCUMENT_REQUIRED`.

```ts
// SALAH (Bad) - Mengirim UUID fileId hasil upload ke payload registrasi
const uploaded = await uploadMedia('vendor-onboarding-ktp', file);
await api.post('/api/v1/vendors/register', {
  ...form,
  ktpUrl: uploaded.data.fileId, // Ditolak oleh @IsSafeStorageUrl()!
});
```

```ts
// BENAR (Good) - Selalu kirim canonical URL penyimpanan (url / public_url)
const uploaded = await uploadMedia('vendor-onboarding-ktp', file);
await api.post('/api/v1/vendors/register', {
  ...form,
  ktpUrl: uploaded.data.url, // Contoh: "https://cdn.larisin.com/files/..."
});
```

## 7. Tertukar Antara Buffer Rp 600k, Cap Bulanan BASIC Rp 5M, dan Express Harian Rp 10M

Ketiga angka batas finansial di `WithdrawalService` memiliki fungsi yang benar-benar berbeda — dan perhatikan juga perbedaan rumus `withdrawableBalance` pada kontrak internal:

| Konstanta | Nilai Kode | Fungsi Sebenarnya |
| --- | :---: | --- |
| **Mandatory Buffer Balance** | `Rp 600.000` | Saldo minimum yang **wajib tersisa** di `seller_wallets.balance` (`withdrawableBalance = max(0, balance - 600000)`) |
| **BASIC Monthly Limit** | `Rp 5.000.000` | Batas total penarikan per bulan khusus toko tier `BASIC` (tier `VERIFIED`: `null` / unlimited) |
| **Daily Express Threshold** | `Rp 10.000.000` | Ambang akumulasi penarikan harian anti-smurfing: `<= 10M` → auto `PROCESSING`; `> 10M` → `PENDING_REVIEW` |

```ts
// SALAH (Bad) - Mengira withdrawableBalance = balance - frozenBalance (terjadi di VendorContractImpl!)
// Catatan: balance SUDAH dikurangi saat dana masuk ke frozenBalance.
const withdrawable = Math.max(0, wallet.balance - wallet.frozenBalance);
```

```ts
// BENAR (Good) - Gunakan rumus WalletService.getWalletSummary() (kurangi buffer Rp 600.000)
const BUFFER_BALANCE = 600_000;
const withdrawableBalance = Math.max(0, wallet.balance - BUFFER_BALANCE);
```

> [!WARNING] Implementation Note — Inkonsistensi `VendorContractImpl`
> Saat ini `VendorContractImpl.getShopById()` dan `getShopsDetailsBatch()` (`src/modules/vendor/contract/vendor-contract.impl.ts` baris 24–27 & 54–57) masih menghitung `withdrawableBalance: Math.max(0, balance - frozenBalance)`. Untuk UI Seller Center maupun validasi withdrawal, selalu gunakan `GET /api/v1/wallets/:shopId/summary` (`WalletService.getWalletSummary()`).

## 8. Membaca atau Menulis Kolom Legacy `shops.bank*` Alih-Alih `ShopBankAccount`

Kolom `shops.bankCode`, `shops.bankAccountNumber`, dan `shops.bankAccountName` di `schema.prisma` sudah ditandai **Deprecated** (hanya diisi saat snapshot awal registrasi toko). Sumber kebenaran rekening pencairan yang diverifikasi OTP dan memiliki 48h cooling-off adalah tabel **`shop_bank_accounts`**.

```ts
// SALAH (Bad) - Mengambil rekening penarikan dari kolom deprecated tabel shops
const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
const targetAccount = shop.bankAccountNumber;
```

```ts
// BENAR (Good) - Gunakan shop_bank_accounts berstatus READY & tidak diblokir
const bankAccount = await this.prisma.shopBankAccount.findFirst({
  where: { shopId, id: shopBankAccountId, status: 'READY', isBlocked: false },
});
if (!bankAccount) {
  throw new BadRequestAppException('Rekening bank tidak valid atau belum READY');
}
```

## 9. Menyimpan File Ekspor Audit Log ke MinIO / Object Storage

Menyimpan setiap ekspor CSV/XLSX `ShopActivityLog` ke MinIO menyebabkan pembengkakan *orphan files* dan risiko kebocoran PII (email staf + IP address) di bucket publik.

```ts
// SALAH (Bad) - Mengunggah hasil ekspor Excel ke File Gateway/MinIO
const report = await this.reportExporter.buildReportBuffer({ ... });
const uploaded = await this.fileStorage.uploadFile(report, `vendors/${shopId}/exports`);
return { downloadUrl: uploaded.public_url };
```

```ts
// BENAR (Good) - Stream buffer langsung di memori via StreamableFile (zero MinIO footprint)
const result = await this.staffService.exportActivityLogs(shopId, query, format);
return new StreamableFile(result.buffer, {
  type: result.contentType,
  disposition: `attachment; filename="${result.filename}"`,
});
```

## 10. Menjadikan Error Jaringan `/me/onboarding` Sebagai Tampilan "Daftar Toko"

Jika panggilan `GET /api/v1/vendors/me/onboarding` gagal karena `500`, `503`, atau timeout jaringan, frontend yang melakukan `.catch(() => null)` akan salah mengira penjual belum punya toko (`NOT_REGISTERED`) dan menampilkan formulir pendaftaran toko baru.

```ts
// SALAH (Bad) - Menelan error 5xx/network menjadi state NOT_REGISTERED
const onboarding = await fetchOnboarding().catch(() => null);
if (!onboarding || onboarding.state === 'NOT_REGISTERED') {
  router.push('/register-shop'); // Salah redirect saat backend error!
}
```

```ts
// BENAR (Good) - Bedakan error jaringan/403 dengan state bisnis NOT_REGISTERED
try {
  const { data } = await fetchOnboarding();
  if (data.state === 'NOT_REGISTERED') {
    router.push('/register-shop');
  }
} catch (err) {
  if (err.response?.data?.error?.code === 'SELLER_CENTER_NOT_ELIGIBLE') {
    showPortalSegregationBanner();
  } else {
    showRetryableErrorState('Gagal memuat status toko. Silakan muat ulang.');
  }
}
```

## 11. Lupa Memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` pada Admin Controller Baru

Controller admin tanpa guard di NestJS **langsung terbuka ke publik** (terjadi di `src/modules/vendor/controller/admin.bank-account.controller.ts` yang kini tercatat sebagai temuan **P0** di Security Backlog).

```ts
// SALAH (Bad) - Admin controller tanpa guard (terbuka ke publik!)
@Controller('admin/shops')
export class AdminBankAccountController {
  @Get(':shopId/bank-accounts')
  getBankAccounts(@Param('shopId') shopId: string) { /* ... */ }
}
```

```ts
// BENAR (Good) - Wajib pasang JwtAuthGuard + PermissionsGuard di level class & @RequirePermissions di setiap handler
@Controller('admin/shops')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminBankAccountController {
  @RequirePermissions({ action: 'wallet:read_all' })
  @Get(':shopId/bank-accounts')
  getBankAccounts(@Param('shopId') shopId: string) { /* ... */ }
}
```

## Dokumen Terkait

- [Panduan Melindungi Endpoint Vendor](./protecting-a-vendor-endpoint.md)
- [Kontrol Keamanan, Anti-Fraud & Security Backlog](../40-security/security-controls.md)
- [Panduan Pengujian (Testing) & QA Matrix](./testing.md)
- [Menambahkan Audit Log Aktivitas Toko](./adding-a-shop-activity-audit.md)
