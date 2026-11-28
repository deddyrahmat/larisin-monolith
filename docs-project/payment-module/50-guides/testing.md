---
title: Panduan Pengujian (Testing) & QA Matrix Payment Module
module: payment-module
doc_type: guide
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/core/guards/permissions.guard.spec.ts
  - src/core/security/api-rate-limit.guard.spec.ts
  - package.json
---

# Panduan Pengujian (Testing) & QA Matrix Payment Module

Dokumen ini memaparkan status pengujian otomatis `PaymentModule` secara jujur, cara menjalankan *native test runner* Node.js (`node:test` + `tsx`) di Linux/macOS dan Windows, **2 template unit test siap jalan** berpola **Arrange-Act-Assert**, serta **QA & Engineering Testing Matrix** sebelum rilis produksi.

## 1. Status Unit Test Saat Ini (Transparansi)

> [!WARNING] Implementation Note — 0 File `*.spec.ts` di `src/modules/payment/`
> Per `2026-11-24`, direktori `src/modules/payment/` **belum memiliki satu pun file `*.spec.ts` (`0` unit test)**. Pengujian otomatis yang sudah aktif di repositori saat ini mencakup lapisan inti seperti `src/core/guards/permissions.guard.spec.ts` dan `src/core/security/api-rate-limit.guard.spec.ts`.
>
> Karena `PaymentModule` mengelola transaksi uang nyata (Pay-In, FDS, Closed-Loop Refund, dan IRIS Disbursement), setiap PR yang mengubah verifikasi signature, pemetaan status FDS, kalkulasi kuota refund, atau *guard* IRIS **wajib** menyertakan unit test `node:test` berdasarkan 2 template di bawah ini.

## 2. Menjalankan Native Test Runner (`node:test` + `tsx`)

Larisin Monolith **tidak** memakai Jest maupun Vitest, melainkan modul bawaan Node.js (`node:test` dan `node:assert/strict`) yang dijalankan langsung melalui `tsx`.

### Bash / Linux / macOS / Git Bash

```bash
# Menjalankan unit test core yang relevan dengan PaymentModule (RBAC & Rate Limit)
npx tsx --test src/core/guards/permissions.guard.spec.ts \
  src/core/security/api-rate-limit.guard.spec.ts

# Menjalankan unit test baru di PaymentModule
npx tsx --test src/modules/payment/utils/midtrans-metadata.util.spec.ts
npx tsx --test src/modules/payment/service/payment-refund.service.spec.ts
```

### Windows PowerShell

```powershell
# Menjalankan unit test core yang relevan dengan PaymentModule
npx.cmd tsx --test src/core/guards/permissions.guard.spec.ts src/core/security/api-rate-limit.guard.spec.ts

# Menjalankan unit test baru di PaymentModule
npx.cmd tsx --test src/modules/payment/utils/midtrans-metadata.util.spec.ts
npx.cmd tsx --test src/modules/payment/service/payment-refund.service.spec.ts
```

## 3. Template Unit Test 1: FDS Matrix, Decimal Guard & SHA-512 Signature

Simpan template berikut sebagai `src/modules/payment/utils/midtrans-metadata.util.spec.ts` (semua impor dan nama fungsi cocok 100% dengan kode produksi aktual di `midtrans-metadata.util.ts` dan `midtrans.service.ts`):

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import {
  resolveMidtransPaymentStatus,
  isMidtransSettlementConfirmed,
  isGatewayAmountMatched,
} from './midtrans-metadata.util.js';
import { MidtransService } from '../service/midtrans.service.js';

describe('Payment Security Helpers — FDS Matrix, Decimal Tolerance & SHA-512', () => {
  describe('resolveMidtransPaymentStatus & isMidtransSettlementConfirmed (FDS Matrix)', () => {
    it('harus memetakan settlement dan capture+accept menjadi PAID', () => {
      // Arrange & Act & Assert
      assert.equal(resolveMidtransPaymentStatus('settlement', null), 'PAID');
      assert.equal(resolveMidtransPaymentStatus('capture', 'accept'), 'PAID');
      assert.equal(resolveMidtransPaymentStatus('capture', ''), 'PAID');
      assert.equal(isMidtransSettlementConfirmed('settlement', 'accept'), true);
      assert.equal(isMidtransSettlementConfirmed('capture', 'accept'), true);
    });

    it('harus menahan capture + fraud_status=challenge sebagai PENDING (bukan PAID)', () => {
      // Arrange & Act
      const status = resolveMidtransPaymentStatus('capture', 'challenge');
      const confirmed = isMidtransSettlementConfirmed('capture', 'challenge');

      // Assert
      assert.equal(status, 'PENDING');
      assert.equal(confirmed, false);
    });

    it('harus memetakan capture+deny, deny, cancel menjadi FAILED dan expire menjadi EXPIRED', () => {
      assert.equal(resolveMidtransPaymentStatus('capture', 'deny'), 'FAILED');
      assert.equal(resolveMidtransPaymentStatus('deny', null), 'FAILED');
      assert.equal(resolveMidtransPaymentStatus('cancel', null), 'FAILED');
      assert.equal(resolveMidtransPaymentStatus('expire', null), 'EXPIRED');
      assert.equal(resolveMidtransPaymentStatus('refund', null), 'REFUNDED');
      assert.equal(resolveMidtransPaymentStatus('partial_refund', null), 'REFUNDED');
    });
  });

  describe('isGatewayAmountMatched (Decimal.js < 0.01 Guard)', () => {
    it('harus meloloskan nominal yang cocok persis maupun berformat desimal .00', () => {
      assert.equal(isGatewayAmountMatched('250000.00', 250000), true);
      assert.equal(isGatewayAmountMatched('250000.004', 250000), true);
    });

    it('harus menolak selisih >= 0.01, nilai non-positif, atau input tidak valid', () => {
      assert.equal(isGatewayAmountMatched('250000.01', 250000), false);
      assert.equal(isGatewayAmountMatched('249999.00', 250000), false);
      assert.equal(isGatewayAmountMatched('0', 0), false);
      assert.equal(isGatewayAmountMatched('-10000', 10000), false);
      assert.equal(isGatewayAmountMatched('', 10000), false);
      assert.equal(isGatewayAmountMatched('not-a-number', 10000), false);
    });
  });

  describe('MidtransService SHA-512 Constant-Time Verification', () => {
    it('harus memverifikasi Pay-In webhook SHA-512 dengan benar dan menolak manipulasi', () => {
      // Arrange
      const serverKey = 'SB-Mid-server-unit-test-secret';
      const orderId = 'p_ord_test_001';
      const statusCode = '200';
      const grossAmount = '150000.00';
      const service = new MidtransService();

      const validSig = crypto
        .createHash('sha512')
        .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
        .digest('hex');

      // Act & Assert
      assert.equal(
        service.isValidWebhookSignature(
          orderId,
          statusCode,
          grossAmount,
          validSig,
          serverKey,
        ),
        true,
      );
      assert.equal(
        service.isValidWebhookSignature(
          orderId,
          statusCode,
          '15000.00', // nominal dimanipulasi
          validSig,
          serverKey,
        ),
        false,
      );
      assert.equal(
        service.isValidWebhookSignature(
          orderId,
          statusCode,
          grossAmount,
          '', // kosong
          serverKey,
        ),
        false,
      );
    });

    it('harus memverifikasi IRIS webhook menggunakan rawBody SHA-512 (bukan HMAC)', () => {
      // Arrange
      const prevSecret = process.env.MIDTRANS_IRIS_MERCHANT_KEY;
      process.env.MIDTRANS_IRIS_MERCHANT_KEY = 'iris-merchant-unit-test-secret';
      try {
        const service = new MidtransService();
        const rawBody = Buffer.from(
          '{"reference_no":"WD-001","status":"completed","amount":"95000"}',
          'utf8',
        );
        const validSig = crypto
          .createHash('sha512')
          .update(`${rawBody.toString('utf8')}iris-merchant-unit-test-secret`)
          .digest('hex');

        // Act & Assert
        assert.equal(
          service.verifyIrisWebhookSignature(validSig, { ignored: true }, rawBody),
          true,
        );
        assert.equal(
          service.verifyIrisWebhookSignature('deadbeef', { ignored: true }, rawBody),
          false,
        );
      } finally {
        if (prevSecret === undefined) {
          delete process.env.MIDTRANS_IRIS_MERCHANT_KEY;
        } else {
          process.env.MIDTRANS_IRIS_MERCHANT_KEY = prevSecret;
        }
      }
    });
  });
});
```

## 4. Template Unit Test 2: IRIS Fail-Closed Guard & 2-Phase Refund Quota

Simpan template berikut sebagai `src/modules/payment/service/payment-refund.service.spec.ts` untuk memverifikasi *Production Fail-Closed Lock* IRIS, *Anti-Over-Disbursement Guard*, serta *2-Phase `FOR UPDATE` Refund Quota* tanpa memerlukan database PostgreSQL hidup:

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MidtransService } from './midtrans.service.js';
import { PaymentRefundService } from './payment-refund.service.js';

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const backup: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    backup[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  const restore = () => {
    for (const [k, v] of Object.entries(backup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).finally === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
  } catch (err) {
    restore();
    throw err;
  }
}

describe('MidtransService IRIS Fail-Closed & Anti-Over-Disbursement Guard', () => {
  it('harus FAIL-CLOSED jika MIDTRANS_ENV=production dan MIDTRANS_IRIS_MODE=simulation', () => {
    withEnv(
      {
        MIDTRANS_ENV: 'production',
        MIDTRANS_SERVER_KEY: 'Mid-server-prod-key',
        MIDTRANS_IRIS_MODE: 'simulation',
      },
      () => {
        // Arrange & Act
        const service = new MidtransService();
        const cfg = service.getIrisRuntimeConfig();

        // Assert
        assert.equal(cfg.mode, 'simulation');
        assert.match(
          cfg.misconfigurationReason || '',
          /MIDTRANS_IRIS_MODE=simulation is forbidden when MIDTRANS_ENV=production/,
        );
      },
    );
  });

  it('harus menolak kunci Snap (SB-Mid-server-*) yang dipasang di MIDTRANS_IRIS_CREATOR_KEY', () => {
    withEnv(
      {
        MIDTRANS_ENV: 'sandbox',
        MIDTRANS_IRIS_MODE: 'sandbox',
        MIDTRANS_IRIS_CREATOR_KEY: 'SB-Mid-server-wrong-key',
      },
      () => {
        const service = new MidtransService();
        const cfg = service.getIrisRuntimeConfig();

        assert.match(
          cfg.misconfigurationReason || '',
          /appears to be a Snap\/Core API key/,
        );
      },
    );
  });

  it('harus menolak payout apabila netAmount melebihi grossAmount (Anti-Over-Disbursement)', async () => {
    await withEnv(
      {
        MIDTRANS_ENV: 'sandbox',
        MIDTRANS_IRIS_MODE: 'sandbox',
        MIDTRANS_IRIS_CREATOR_KEY: 'IRIS-merchant-sandbox-valid-key',
      },
      async () => {
        const service = new MidtransService();

        await assert.rejects(
          () =>
            service.createPayout({
              referenceNo: 'WD-OVER-001',
              bankAccountName: 'Toko Jaya',
              bankAccountNumber: '1234567890',
              bankCode: 'bca',
              amount: 105000,
              grossAmount: 100000,
              netAmount: 105000,
            }),
          /Disbursement integrity check failed/,
        );
      },
    );
  });
});

describe('PaymentRefundService — 2-Phase FOR UPDATE Quota & Idempotency', () => {
  it('harus menolak refund manual apabila nominal melebihi sisa kuota refundable', async () => {
    // Arrange
    let rowLockExecuted = false;
    const mockPrisma: any = {
      $transaction: async (cb: (tx: any) => Promise<any>) => {
        const tx = {
          $queryRaw: async () => {
            rowLockExecuted = true;
            return [{ id: 'pay_1' }];
          },
          payment: {
            findUnique: async () => ({
              id: 'pay_1',
              orderId: 'p_ord_1',
              userId: 'usr_buyer_1',
              amount: 100000,
              status: 'PAID',
              paymentMethod: 'bca_va',
            }),
          },
          refund: {
            findFirst: async () => null,
            findMany: async () => [{ amount: 70000 }], // sisa refundable = 30.000
          },
        };
        return cb(tx);
      },
    };
    const mockMidtrans: any = { isDirectRefundSupported: () => false };
    const mockEmitter: any = { emit: () => {} };
    const refundService = new PaymentRefundService(
      mockPrisma,
      mockMidtrans,
      mockEmitter,
    );

    // Act & Assert
    await assert.rejects(
      () =>
        refundService.executeClosedLoopRefund({
          paymentId: 'pay_1',
          requestedAmount: 50000, // melebihi sisa 30.000
          reason: 'Refund uji melebihi kuota',
          logStatus: 'refund_processed_by_admin',
          logMessagePrefix: 'Refund test',
          clampToRemaining: false,
        }),
      /melebihi sisa dana yang dapat di-refund/,
    );
    assert.equal(rowLockExecuted, true);
  });

  it('harus mengembalikan refund yang sudah ada jika idempotencyKey duplikat', async () => {
    // Arrange
    const existingRefund = {
      id: 'ref_existing_1',
      paymentId: 'pay_1',
      amount: 45000,
      status: 'PROCESSED',
      transactionId: 'ref-auto-pay_1-sub_1',
    };
    const mockPrisma: any = {
      $transaction: async (cb: (tx: any) => Promise<any>) =>
        cb({
          $queryRaw: async () => [{ id: 'pay_1' }],
          payment: {
            findUnique: async () => ({
              id: 'pay_1',
              orderId: 'p_ord_1',
              amount: 100000,
              status: 'PAID',
            }),
          },
          refund: {
            findFirst: async () => existingRefund,
          },
        }),
    };
    const refundService = new PaymentRefundService(
      mockPrisma,
      { isDirectRefundSupported: () => false } as any,
      { emit: () => {} } as any,
    );

    // Act
    const result = await refundService.executeClosedLoopRefund({
      paymentId: 'pay_1',
      requestedAmount: 45000,
      reason: 'Auto-refund suborder retry',
      logStatus: 'auto_refund_processed',
      logMessagePrefix: 'Auto-refund',
      idempotencyKey: 'ref-auto-pay_1-sub_1',
      clampToRemaining: true,
    });

    // Assert
    assert.deepEqual(result, existingRefund);
  });
});
```

## 5. QA & Engineering Testing Matrix (Pre-Release Checklist)

Gunakan matriks ini sebelum melakukan *merge* ke cabang rilis atau *deployment* staging/produksi:

| ID | Area Pengujian | Skenario Uji | Metode / Endpoint | Hasil yang Diharapkan |
| --- | --- | --- | --- | --- |
| **PAY-01** | Checkout & Anti-Tampering | Kirim `POST /api/v1/payments/charge` dengan `amount: 1000` untuk order bernilai `Rp 250.000` | HTTP `POST /payments/charge` | Tagihan di `Payment.amount` & Midtrans Snap tetap `250000` (berasal dari `ORDER_CONTRACT`) |
| **PAY-02** | Anti-IDOR Checkout | Pembeli B mengirim `POST /api/v1/payments` untuk `orderId` milik Pembeli A | HTTP `POST /payments` | Ditolak `403 FORBIDDEN` |
| **PAY-03** | Charge Idempotency | Kirim 2 request paralel `POST /api/v1/payments/charge` dengan header `x-idempotency-key` sama | HTTP `POST /payments/charge` | Hanya 1 transaksi Midtrans dibuat; respons ke-2 identik dari `inFlightCharges` / Redis cache (`300s`) |
| **PAY-04** | Webhook SHA-512 | Kirim `POST /api/v1/payments/webhook` dengan `signature_key` salah | HTTP `POST /payments/webhook` | `400 Bad Request` (`INVALID_TOKEN`), tidak ada mutasi DB |
| **PAY-05** | Webhook Amount Tamper | Kirim webhook bertanda tangan valid namun `gross_amount` berbeda `>= 0.01` dari `Payment.amount` | HTTP `POST /payments/webhook` | `400 Bad Request` + tercatat `PaymentLog` (`status: 'amount_mismatch_alert'`) |
| **PAY-06** | FDS Challenge Hold | Simulasi kartu `4811 1111 1111 1118` (`capture` + `fraud_status: 'challenge'`) | Snap Sandbox / Webhook | `Payment.status` tetap `PENDING`; `POST /admin/payments/:orderId/reconcile` ditolak `400` |
| **PAY-07** | Webhook Idempotency | Replay webhook `settlement` 3x berturut-turut via Ngrok Inspector | Ngrok Replay `POST /payments/webhook` | `200 OK`; `payment.success` hanya dipancarkan 1x |
| **PAY-08** | Synthetic Probe | Klik **Test Notification** di Midtrans MAP (`payment_notif_test_*`) | HTTP `POST /payments/webhook` | `200 OK`, `testNotification: true`, tidak menyentuh DB |
| **PAY-09** | Active Reconciliation | Bayar di Simulator dengan Ngrok dimatikan, lalu panggil `GET /api/v1/payments/:orderId/status` | HTTP `GET /payments/:orderId/status` | Backend menarik status dari Midtrans Core API dan mempromosikan `Payment.status` → `PAID` |
| **PAY-10** | Zero-Trust Admin Reconcile | Panggil `POST /api/v1/admin/payments/:orderId/reconcile` pada order yang masih `pending` di Midtrans | HTTP `POST /admin/payments/:orderId/reconcile` | Ditolak `400 PAYMENT_FAILED` meskipun dipanggil oleh Super Admin |
| **PAY-11** | Closed-Loop Over-Refund | Kirim 2 request `POST /api/v1/admin/payments/refunds` bersamaan yang totalnya melebihi `Payment.amount` | HTTP `POST /admin/payments/refunds` | Row lock `FOR UPDATE` meloloskan 1 request dan menolak request ke-2 (`400 BAD_REQUEST`) |
| **PAY-12** | IRIS Fail-Closed & Webhook | Jalankan dengan `MIDTRANS_ENV=production` + `MIDTRANS_IRIS_MODE=simulation`, serta uji `POST /payments/webhook/iris` tanpa signature valid | Env startup + HTTP `POST /payments/webhook/iris` | Payout diblokir (`payout.failed`); webhook IRIS invalid ditolak `401 Unauthorized` |
| **PAY-13** | WebSocket Anti-IDOR & Chat Coexistence | Pembeli B coba `subscribeToOrder` ke order Pembeli A; socket chat konek tanpa `?orderId=` | Socket.IO `/socket.io/` | Pembeli B mendapat `wsFail('FORBIDDEN', ...)`; koneksi `ChatGateway` tetap hidup tidak ter-disconnect |
| **PAY-14** | Rate Limit Exemption | Kirim 50 request berturut-turut ke `GET /api/v1/payments/webhook` vs `POST /api/v1/payments/charge` | HTTP Load Check | Webhook tetap `200 OK` (`@SkipRateLimit`); `/charge` terkena `429 RATE_LIMIT_EXCEEDED` setelah 30 req/menit |

## 6. Referensi Terkait

- [Panduan Testing Webhook Lokal dengan Ngrok](./local-webhook-testing-with-ngrok.md)
- [Kontrol Keamanan & Security Backlog](../40-security/security-controls.md)
- [Kesalahan Umum (Common Pitfalls)](./common-pitfalls.md)
