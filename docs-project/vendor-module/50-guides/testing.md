---
title: Panduan Pengujian (Testing) & QA Matrix Vendor
module: vendor-module
doc_type: guide
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/core/guards/permissions.guard.spec.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.spec.ts
  - package.json
---

# Panduan Pengujian (Testing) & QA Matrix Vendor

Dokumen ini menjelaskan status pengujian otomatis `VendorModule` saat ini, cara menjalankan *test runner* bawaan repositori (`node:test` + `tsx`), dua template unit test siap jalan berbasis pola **Arrange-Act-Assert**, serta **QA & Engineering Testing Matrix** lengkap untuk regresi sebelum rilis.

## 1. Status Unit Test Saat Ini (Transparansi)

> [!WARNING] Implementation Note — 0 File `*.spec.ts` di `src/modules/vendor/`
> Per 2026-11-24, direktori `src/modules/vendor/` **belum memiliki satu pun file `*.spec.ts` (`0` unit test)**. Seluruh 5 file test yang saat ini ada di repositori berada di modul inti/lain (`permissions.guard.spec.ts`, `media-upload.policy.spec.ts`, `api-rate-limit.guard.spec.ts`, `auth.session.spec.ts`, `media.controller.spec.ts`).
>
> Setiap PR baru yang menyentuh logika onboarding, RBAC staf, rekening bank, dompet, atau penarikan dana **wajib** mulai menambahkan unit test menggunakan standar di bawah ini.

## 2. Menjalankan Native Test Runner (`node:test` + `tsx`)

Larisin Monolith **tidak** menggunakan Jest ataupun Vitest, melainkan *test runner* bawaan Node.js (`node:test` + `node:assert/strict`) yang dieksekusi langsung melalui `tsx`:

### Di Linux / macOS / Git Bash

```bash
# Menjalankan 1 file test spesifik
npx tsx --test src/core/guards/permissions.guard.spec.ts

# Menjalankan seluruh test core yang berkaitan dengan Vendor (guard, media policy, rate limit)
npx tsx --test src/core/guards/permissions.guard.spec.ts \
  src/core/infrastructure/file-gateway/media-upload.policy.spec.ts \
  src/core/security/api-rate-limit.guard.spec.ts

# Verifikasi tipe TypeScript & linter sebelum push
pnpm run typecheck
pnpm run lint
```

### Di Windows PowerShell

Gunakan **`npx.cmd`** agar tidak terblokir *PowerShell ExecutionPolicy*:

```powershell
npx.cmd tsx --test src/core/guards/permissions.guard.spec.ts
npx.cmd tsx --test src/modules/vendor/domain/vendor-onboarding.policy.spec.ts
pnpm run typecheck
```

## 3. Template Unit Test 1: State Machine `resolveOnboarding()`

Simpan sebagai `src/modules/vendor/domain/vendor-onboarding.policy.spec.ts` dan jalankan dengan `npx.cmd tsx --test` (Windows) atau `npx tsx --test` (Bash):

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VerificationStatus } from '@prisma/client-vendor';
import { resolveOnboarding } from './vendor-onboarding.policy.js';

describe('resolveOnboarding() state machine', () => {
  it('returns NOT_REGISTERED when shop is null', () => {
    // Arrange
    const shop = null;

    // Act
    const result = resolveOnboarding(shop);

    // Assert
    assert.deepEqual(result, {
      state: 'NOT_REGISTERED',
      nextAction: 'REGISTER_SHOP',
      sellerCenterEligible: false,
    });
  });

  it('prioritizes SUSPENDED over verificationStatus', () => {
    // Arrange
    const shop = {
      status: 'SUSPENDED',
      verificationStatus: VerificationStatus.VERIFIED,
    };

    // Act
    const result = resolveOnboarding(shop);

    // Assert
    assert.deepEqual(result, {
      state: 'SUSPENDED',
      nextAction: 'CONTACT_SUPPORT',
      sellerCenterEligible: true,
    });
  });

  it('maps VERIFIED, PENDING_REVIEW, REJECTED, and UNVERIFIED accurately', () => {
    // Arrange & Act & Assert
    assert.equal(
      resolveOnboarding({
        status: 'ACTIVE_VERIFIED',
        verificationStatus: VerificationStatus.VERIFIED,
      }).nextAction,
      'OPEN_SELLER_CENTER',
    );

    assert.equal(
      resolveOnboarding({
        status: 'ACTIVE_BASIC',
        verificationStatus: VerificationStatus.PENDING_REVIEW,
      }).state,
      'KYC_PENDING',
    );

    assert.equal(
      resolveOnboarding({
        status: 'ACTIVE_BASIC',
        verificationStatus: VerificationStatus.REJECTED,
      }).nextAction,
      'RESUBMIT_KYC',
    );

    assert.equal(
      resolveOnboarding({
        status: 'ACTIVE_BASIC',
        verificationStatus: VerificationStatus.UNVERIFIED,
      }).state,
      'KYC_REQUIRED',
    );
  });
});
```

## 4. Template Unit Test 2: 4-Layer Withdrawal & Buffer Rp 600.000

Simpan sebagai `src/modules/vendor/service/withdrawal.service.spec.ts` untuk memverifikasi aturan finansial kritis pada `WithdrawalService.createWithdrawal()` (buffer wajib `Rp 600.000`, jalur ekspres `<= Rp 10.000.000`, jalur reguler `> Rp 10.000.000`, serta potongan biaya IRIS `Rp 5.000`) tanpa membutuhkan koneksi PostgreSQL riil:

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { WithdrawalStatus } from '@prisma/client-vendor';
import { WithdrawalService } from './withdrawal.service.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';

interface MockWalletRow {
  id: string;
  shopId: string;
  tier: 'BASIC' | 'VERIFIED';
  balance: Decimal;
  frozenBalance: Decimal;
  monthlyWithdrawalLimit: Decimal | null;
  monthlyWithdrawnAmount: Decimal;
}

function buildWithdrawalServiceFixture(options: {
  walletBalance: number;
  dailyAccumulated: number;
  activeTicketExists?: boolean;
}) {
  const emittedEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];
  let createdWithdrawalStatus: WithdrawalStatus | null = null;

  const mockTx = {
    $queryRaw: async (): Promise<MockWalletRow[]> => [
      {
        id: 'wlt_001',
        shopId: 'shp_vendor_001',
        tier: 'VERIFIED',
        balance: new Decimal(options.walletBalance),
        frozenBalance: new Decimal(0),
        monthlyWithdrawalLimit: null,
        monthlyWithdrawnAmount: new Decimal(0),
      },
    ],
    withdrawal: {
      aggregate: async () => ({
        _sum: { amount: new Decimal(options.dailyAccumulated) },
      }),
      create: async (args: { data: { status: WithdrawalStatus; amount: Decimal } }) => {
        createdWithdrawalStatus = args.data.status;
        return {
          id: 'wd_test_001',
          shopId: 'shp_vendor_001',
          walletId: 'wlt_001',
          amount: args.data.amount,
          status: args.data.status,
          bankCode: 'BCA',
          bankAccountNumber: '8820391001',
          bankAccountName: 'PT GADGETON',
        };
      },
    },
    sellerWallet: {
      update: async () => ({}),
    },
    walletTransaction: {
      create: async () => ({}),
    },
  };

  const mockPrisma = {
    shop: {
      findUnique: async () => ({ id: 'shp_vendor_001', userId: 'usr_vendor_001' }),
    },
    withdrawal: {
      findFirst: async () => (options.activeTicketExists ? { id: 'wd_active' } : null),
    },
    shopBankAccount: {
      findUnique: async () => ({
        id: 'sba_001',
        shopId: 'shp_vendor_001',
        status: 'READY',
        isBlocked: false,
        bankCode: 'BCA',
        bankAccountNumber: '8820391001',
        bankAccountName: 'PT GADGETON',
      }),
      update: async () => ({}),
    },
    $transaction: async <T>(cb: (tx: typeof mockTx) => Promise<T>) => cb(mockTx),
  };

  const mockVendorService = {
    getUserInfo: async () => ({ email: 'owner.gadgeton@larisin.com', name: 'Reza Fahlevi' }),
  };

  const mockOtpService = {
    verifyOtp: async () => ({ valid: true }),
  };

  const mockEventEmitter = {
    emit: (event: string, payload: Record<string, unknown>) => {
      emittedEvents.push({ event, payload });
      return true;
    },
  };

  const service = new WithdrawalService(
    mockPrisma as never,
    {} as never,
    mockVendorService as never,
    mockEventEmitter as never,
    mockOtpService as never,
  );

  return {
    service,
    emittedEvents,
    getCreatedStatus: () => createdWithdrawalStatus,
  };
}

describe('WithdrawalService.createWithdrawal() 4-layer financial rules', () => {
  it('rejects withdrawal when remaining balance would fall below Rp 600.000 buffer', async () => {
    // Arrange: saldo Rp 1.000.000 -> maksimal tarik Rp 400.000; coba tarik Rp 500.000
    const { service } = buildWithdrawalServiceFixture({
      walletBalance: 1_000_000,
      dailyAccumulated: 0,
    });

    // Act & Assert
    await assert.rejects(
      () =>
        service.createWithdrawal({
          shopId: 'shp_vendor_001',
          amount: 500_000,
          shopBankAccountId: 'sba_001',
          otpCode: '123456',
        }),
      (err: unknown) => {
        assert.ok(err instanceof BadRequestAppException);
        assert.match(err.message, /600\.000/);
        return true;
      },
    );
  });

  it('auto-approves (PROCESSING) and emits payout.initiate with netAmount = gross - 5000 when daily total <= 10M', async () => {
    // Arrange
    const { service, emittedEvents, getCreatedStatus } = buildWithdrawalServiceFixture({
      walletBalance: 15_000_000,
      dailyAccumulated: 2_000_000,
    });

    // Act: akumulasi hari ini 2M + 8M = 10M (batas atas Jalur Ekspres)
    await service.createWithdrawal({
      shopId: 'shp_vendor_001',
      amount: 8_000_000,
      shopBankAccountId: 'sba_001',
      otpCode: '123456',
    });

    // Assert
    assert.equal(getCreatedStatus(), WithdrawalStatus.PROCESSING);
    const payoutEvent = emittedEvents.find((e) => e.event === 'payout.initiate');
    assert.ok(payoutEvent, 'Harus memancarkan payout.initiate setelah commit');
    assert.equal(payoutEvent.payload.grossAmount, 8_000_000);
    assert.equal(payoutEvent.payload.disbursementFee, 5_000);
    assert.equal(payoutEvent.payload.netAmount, 7_995_000);
  });

  it('routes to PENDING_REVIEW without payout.initiate when daily total exceeds 10M (Anti-Smurfing)', async () => {
    // Arrange
    const { service, emittedEvents, getCreatedStatus } = buildWithdrawalServiceFixture({
      walletBalance: 25_000_000,
      dailyAccumulated: 6_000_000,
    });

    // Act: akumulasi hari ini 6M + 5M = 11M (> 10M -> Jalur Reguler)
    await service.createWithdrawal({
      shopId: 'shp_vendor_001',
      amount: 5_000_000,
      shopBankAccountId: 'sba_001',
      otpCode: '123456',
    });

    // Assert
    assert.equal(getCreatedStatus(), WithdrawalStatus.PENDING_REVIEW);
    const payoutEvent = emittedEvents.find((e) => e.event === 'payout.initiate');
    assert.equal(payoutEvent, undefined);
  });
});
```

## 5. QA & Engineering Testing Matrix

Gunakan matriks berikut sebagai daftar periksa wajib sebelum merilis perubahan pada `VendorModule`:

| Area Uji | Skenario Pengujian | Ekspektasi Sistem |
| --- | --- | --- |
| **Onboarding & Portal Segregation** | `usr_buyer_001` daftar toko dengan `Idempotency-Key` sama 2x; `usr_admin_001` coba daftar toko | Request ke-2 mengembalikan respons cached Redis (tidak duplikat toko); Admin ditolak `403 SELLER_CENTER_NOT_ELIGIBLE` |
| **Media Upload & KYC** | Upload file `.exe` yang diganti ekstensi `.jpg`; upload logo `3 MB`; kirim raw UUID ke `ktpUrl`; Admin `APPROVE` / `REJECT` KYC | Magic-bytes ditolak `400 MEDIA_TYPE_NOT_ALLOWED`; logo `3 MB` ditolak `413 MEDIA_TOO_LARGE`; raw UUID ditolak `400 KYC_DOCUMENT_REQUIRED`; `APPROVE` meng-upgrade wallet ke `VERIFIED` (`monthlyWithdrawalLimit = null`) |
| **Staff Dual-Path Onboarding** | (1) Undang email baru → `verify` → `activate` (auto-login cookie); (2) Undang email existing → `accept`; (3) Undang `admin@larisin.com` | Jalur 1 membuat user + `ShopMember ACTIVE` + token; Jalur 2 menolak jika email login ≠ email undangan (`403`); Jalur 3 ditolak `403 FORBIDDEN` |
| **Custom Role Governance** | Coba buat custom role dengan nama `"Vendor Owner"`, atau sertakan `wallet:bank:manage` / `staff:manage`, atau pakai custom role milik Toko B di Toko A | Ditolak `400 BAD_REQUEST`; custom role hanya dapat dihapus bila `0` staf aktif & `0` undangan pending |
| **Escrow Settlement Idempotency** | Pancarkan event `suborder.completed` 2x dengan `subOrderId` sama secara paralel | Row lock `SELECT ... FOR UPDATE` + cek `wallet_transactions.referenceId` unik memastikan saldo hanya dikreditkan **1 kali** |
| **4-Layer Withdrawal** | (1) OTP salah; (2) Ada tiket `PROCESSING` aktif; (3) Saldo `Rp 800k`, tarik `Rp 300k`; (4) Akumulasi harian `<= 10M` vs `> 10M`; (5) Tier `BASIC` melebihi `Rp 5M`/bulan | (1–3 & 5) Ditolak `400 BAD_REQUEST`; (4a) Auto `PROCESSING` + `payout.initiate` (`net = gross - 5000`); (4b) `PENDING_REVIEW` tanpa `payout.initiate` |
| **48h Bank Cooling-Off** | Tambah rekening → verifikasi OTP pada `NODE_ENV=production` → coba `setPrimary` atau `createWithdrawal` sebelum 48 jam; lalu majukan `activeAt` ke masa lalu & panggil `GET /bank-accounts` | Sebelum 48 jam ditolak `400`; setelah `activeAt <= now`, `GET /bank-accounts` mempromosikan `ACTIVE` → `READY` |
| **IRIS Callback (`completed` / `failed`)** | Mode `simulation` dengan `MIDTRANS_IRIS_SIMULATION_OUTCOME=completed` vs `failed` | `completed`: status `SUCCESS`, `frozenBalance` berkurang, `totalWithdrawn` bertambah; `failed`: status `REJECTED`, **100% `grossAmount`** kembali ke `balance` + ledger `CREDIT` (`payout-failed-<id>`) |

## 6. Dokumen Terkait

- [Setup Lokal, Konfigurasi Environment & Data Seed Vendor](./local-setup-and-configuration.md)
- [Kontrol Keamanan, Anti-Fraud & Security Backlog](../40-security/security-controls.md)
- [Kesalahan Umum & Anti-Patterns](./common-pitfalls.md)
