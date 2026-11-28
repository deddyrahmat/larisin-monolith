import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as crypto from 'node:crypto';
import snap from 'midtrans-client';

export type MidtransIrisMode = 'simulation' | 'sandbox' | 'production';
export type IrisSimulationOutcome = 'completed' | 'failed';

export interface IrisRuntimeConfig {
  mode: MidtransIrisMode;
  isProduction: boolean;
  autoApprove: boolean;
  hasCreatorKey: boolean;
  hasApproverKey: boolean;
  hasWebhookSecret: boolean;
  simulationOutcome: IrisSimulationOutcome;
  misconfigurationReason?: string;
}

export interface IrisPayoutRequest {
  withdrawalId?: string;
  referenceNo: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankCode: string;
  /** Nominal bersih (net) yang ditransfer ke rekening tujuan */
  amount: number;
  grossAmount?: number;
  disbursementFee?: number;
  netAmount?: number;
  description?: string;
}

export interface IrisPayoutResult {
  irisReferenceNo: string | null;
  status: string;
  autoApproved: boolean;
  mode: MidtransIrisMode;
  raw: unknown;
}

@Injectable()
export class MidtransService implements OnModuleInit {
  private static readonly DIRECT_REFUND_METHODS = new Set([
    'credit_card',
    'gopay',
    'qris',
    'shopeepay',
  ]);

  private readonly logger = new Logger(MidtransService.name);
  private readonly isSnapProduction: boolean;
  private readonly snapClient: any;
  private readonly irisCreatorClient: any | null;
  private readonly irisApproverClient: any | null;
  private readonly irisConfig: IrisRuntimeConfig;

  constructor() {
    const snapEnvironment = (process.env.MIDTRANS_ENV || 'sandbox').trim().toLowerCase();
    const serverKey = (process.env.MIDTRANS_SERVER_KEY || '').trim();
    const clientKey = (process.env.MIDTRANS_CLIENT_KEY || '').trim();
    // Defense-in-depth: never route Sandbox SB-Mid-* keys to Midtrans Production endpoint
    this.isSnapProduction =
      snapEnvironment === 'production' && !serverKey.startsWith('SB-');

    this.snapClient = new snap.Snap({
      isProduction: this.isSnapProduction,
      serverKey,
      clientKey,
    });

    this.irisConfig = this.resolveIrisConfig(snapEnvironment);

    const creatorKey = this.getIrisCreatorKey();
    const approverKey = this.getIrisApproverKey();

    this.irisCreatorClient =
      this.irisConfig.mode !== 'simulation' && creatorKey && !this.irisConfig.misconfigurationReason
        ? new snap.Iris({
            isProduction: this.irisConfig.isProduction,
            serverKey: creatorKey,
          })
        : null;

    this.irisApproverClient =
      this.irisConfig.mode !== 'simulation' && approverKey && !this.irisConfig.misconfigurationReason
        ? new snap.Iris({
            isProduction: this.irisConfig.isProduction,
            serverKey: approverKey,
          })
        : null;
  }

  onModuleInit() {
    if (this.irisConfig.misconfigurationReason) {
      this.logger.error(
        `[Midtrans IRIS] FAIL-CLOSED MISCONFIGURATION (mode=${this.irisConfig.mode}): ${this.irisConfig.misconfigurationReason}`,
      );
      return;
    }

    this.logger.log(
      `[Midtrans IRIS] Initialized in mode=${this.irisConfig.mode} ` +
        `(isProduction=${this.irisConfig.isProduction}, autoApprove=${this.irisConfig.autoApprove}, ` +
        `hasCreatorKey=${this.irisConfig.hasCreatorKey}, hasApproverKey=${this.irisConfig.hasApproverKey}, ` +
        `hasWebhookSecret=${this.irisConfig.hasWebhookSecret})`,
    );

    if (this.irisConfig.mode !== 'simulation' && this.irisConfig.autoApprove && !this.irisConfig.hasApproverKey) {
      this.logger.warn(
        '[Midtrans IRIS] MIDTRANS_IRIS_AUTO_APPROVE=true but MIDTRANS_IRIS_APPROVER_KEY is missing. ' +
          'Payouts will remain in QUEUED state until approved in Midtrans IRIS Portal.',
      );
    }
  }

  private getIrisCreatorKey(): string {
    return (
      process.env.MIDTRANS_IRIS_CREATOR_KEY ||
      process.env.MIDTRANS_IRIS_SERVER_KEY ||
      ''
    ).trim();
  }

  private getIrisApproverKey(): string {
    return (process.env.MIDTRANS_IRIS_APPROVER_KEY || '').trim();
  }

  private getIrisWebhookSecret(): string {
    return (
      process.env.MIDTRANS_IRIS_MERCHANT_KEY ||
      process.env.MIDTRANS_IRIS_WEBHOOK_SECRET ||
      this.getIrisCreatorKey()
    ).trim();
  }

  private looksLikeSnapKey(key: string): boolean {
    return /^(SB-)?Mid-(server|client)-/i.test(key);
  }

  private resolveIrisConfig(snapEnvironment: string): IrisRuntimeConfig {
    const rawMode = (process.env.MIDTRANS_IRIS_MODE || '').trim().toLowerCase();
    const creatorKey = this.getIrisCreatorKey();
    const approverKey = this.getIrisApproverKey();
    const webhookSecret = this.getIrisWebhookSecret();
    const autoApprove = (process.env.MIDTRANS_IRIS_AUTO_APPROVE || 'false').trim().toLowerCase() === 'true';
    const rawSimOutcome = (process.env.MIDTRANS_IRIS_SIMULATION_OUTCOME || 'completed').trim().toLowerCase();
    const simulationOutcome: IrisSimulationOutcome =
      rawSimOutcome === 'failed' ? 'failed' : 'completed';

    let mode: MidtransIrisMode;
    let misconfigurationReason: string | undefined;

    if (rawMode === 'simulation' || rawMode === 'sandbox' || rawMode === 'production') {
      mode = rawMode;
    } else if (rawMode) {
      mode = snapEnvironment === 'production' ? 'production' : 'sandbox';
      misconfigurationReason =
        `Invalid MIDTRANS_IRIS_MODE='${rawMode}'. Allowed values: simulation | sandbox | production.`;
    } else if (snapEnvironment === 'production') {
      // Fail-Closed: Never silently default to simulation when Pay-In MIDTRANS_ENV is production
      mode = 'production';
    } else {
      mode = creatorKey ? 'sandbox' : 'simulation';
    }

    // Production Safety Lock (Fail-Closed): forbid simulation when MIDTRANS_ENV=production
    if (!misconfigurationReason && snapEnvironment === 'production' && mode === 'simulation') {
      misconfigurationReason =
        'MIDTRANS_IRIS_MODE=simulation is forbidden when MIDTRANS_ENV=production. ' +
        'Set MIDTRANS_IRIS_MODE=production with valid IRIS production credentials.';
    }

    // Strict Credential Isolation: IRIS must never fall back to Snap server key
    if (!misconfigurationReason && mode !== 'simulation') {
      if (!creatorKey) {
        misconfigurationReason =
          `MIDTRANS_IRIS_CREATOR_KEY (or MIDTRANS_IRIS_SERVER_KEY) is required when MIDTRANS_IRIS_MODE=${mode}.`;
      } else if (this.looksLikeSnapKey(creatorKey)) {
        misconfigurationReason =
          'MIDTRANS_IRIS_CREATOR_KEY appears to be a Snap/Core API key (Mid-server-*). ' +
          'Use your dedicated Midtrans IRIS Creator API Key (IRIS-merchant-*).';
      } else if (approverKey && this.looksLikeSnapKey(approverKey)) {
        misconfigurationReason =
          'MIDTRANS_IRIS_APPROVER_KEY appears to be a Snap/Core API key (Mid-server-*). ' +
          'Use your dedicated Midtrans IRIS Approver API Key.';
      }
    }

    return {
      mode,
      isProduction: mode === 'production',
      autoApprove,
      hasCreatorKey: Boolean(creatorKey),
      hasApproverKey: Boolean(approverKey),
      hasWebhookSecret: Boolean(webhookSecret),
      simulationOutcome,
      misconfigurationReason,
    };
  }

  getIrisRuntimeConfig(): Readonly<IrisRuntimeConfig> {
    return this.irisConfig;
  }

  getSnapVtwebBaseUrl(): string {
    return this.isSnapProduction
      ? 'https://app.midtrans.com/snap/v2/vtweb/'
      : 'https://app.sandbox.midtrans.com/snap/v2/vtweb/';
  }

  private appendOrderIdQuery(rawUrl: string, orderId: string): string {
    try {
      const parsed = new URL(rawUrl);
      parsed.searchParams.set('orderId', orderId);
      return parsed.toString();
    } catch {
      const sep = rawUrl.includes('?') ? '&' : '?';
      return `${rawUrl}${sep}orderId=${encodeURIComponent(orderId)}`;
    }
  }

  /**
   * Builds Midtrans Snap callback URLs from env single source of truth
   * (PAYMENT_SUCCESS_URL / PAYMENT_FAILURE_URL / PAYMENT_PENDING_URL) with FRONTEND_URL fallback.
   */
  buildSnapCallbacks(orderId: string): {
    finish: string;
    error: string;
    pending: string;
  } {
    const frontendOrigin = (
      process.env.FRONTEND_URL ||
      process.env.STOREFRONT_URL ||
      'http://localhost:3000'
    )
      .trim()
      .replace(/\/+$/, '');

    const successBase = (
      process.env.PAYMENT_SUCCESS_URL || `${frontendOrigin}/payment/success`
    ).trim();
    const failureBase = (
      process.env.PAYMENT_FAILURE_URL || `${frontendOrigin}/payment/failed`
    ).trim();
    const pendingBase = (
      process.env.PAYMENT_PENDING_URL || `${frontendOrigin}/checkout/waiting`
    ).trim();

    return {
      finish: this.appendOrderIdQuery(successBase, orderId),
      error: this.appendOrderIdQuery(failureBase, orderId),
      pending: this.appendOrderIdQuery(pendingBase, orderId),
    };
  }

  isDirectRefundSupported(paymentMethod?: string | null): boolean {
    const normalized = String(paymentMethod || '').trim().toLowerCase();
    return MidtransService.DIRECT_REFUND_METHODS.has(normalized);
  }

  async createTransaction(payload: unknown): Promise<unknown> {
    try {
      return await this.snapClient.createTransaction(payload);
    } catch (error) {
      this.logger.error('Failed to create Midtrans transaction', error);
      throw error;
    }
  }

  async getTransactionStatus(transactionId: string): Promise<unknown> {
    return this.snapClient.transaction.status(transactionId);
  }

  async approveTransaction(transactionId: string): Promise<unknown> {
    return this.snapClient.transaction.approve(transactionId);
  }

  async cancelTransaction(transactionId: string): Promise<unknown> {
    return this.snapClient.transaction.cancel(transactionId);
  }

  async refundTransaction(
    transactionId: string,
    amount?: number,
    refundKey?: string,
  ): Promise<unknown> {
    return this.snapClient.transaction.refund(transactionId, {
      refund_key: refundKey || `refund-${transactionId}-${Date.now()}`,
      amount,
    });
  }

  verifyWebhookSignature(
    orderId: string,
    statusCode: string,
    grossAmount: string,
    serverKey: string,
  ): string {
    return crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
      .digest('hex');
  }

  /**
   * Constant-time SHA-512 signature check per Midtrans webhook security spec.
   */
  isValidWebhookSignature(
    orderId: string,
    statusCode: string,
    grossAmount: string,
    signatureKey: string,
    serverKey: string = process.env.MIDTRANS_SERVER_KEY || '',
  ): boolean {
    if (!orderId || !statusCode || !grossAmount || !signatureKey || !serverKey) {
      return false;
    }
    const expected = this.verifyWebhookSignature(
      String(orderId),
      String(statusCode),
      String(grossAmount),
      serverKey,
    );
    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(String(signatureKey).trim().toLowerCase(), 'utf8');
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  async createPayout(payload: IrisPayoutRequest): Promise<IrisPayoutResult> {
    if (this.irisConfig.misconfigurationReason) {
      throw new Error(`Midtrans IRIS misconfiguration: ${this.irisConfig.misconfigurationReason}`);
    }

    if (!this.irisCreatorClient) {
      throw new Error(
        `Midtrans IRIS Creator client is not initialized for mode='${this.irisConfig.mode}'.`,
      );
    }

    const roundedAmount = Math.round(Number(payload.netAmount ?? payload.amount));
    if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) {
      throw new Error(`Invalid payout net amount: ${payload.netAmount ?? payload.amount}`);
    }

    // Anti-Over-Disbursement Guard: net transfer must never exceed gross withdrawal request
    if (payload.grossAmount !== undefined) {
      const roundedGross = Math.round(Number(payload.grossAmount));
      if (!Number.isFinite(roundedGross) || roundedAmount > roundedGross) {
        throw new Error(
          `Disbursement integrity check failed: netAmount (${roundedAmount}) exceeds grossAmount (${roundedGross})`,
        );
      }
    }

    const beneficiaryBank = String(payload.bankCode || '').trim().toLowerCase();
    const beneficiaryAccount = String(payload.bankAccountNumber || '').replace(/\s+/g, '');
    const beneficiaryName = String(payload.bankAccountName || '').trim().slice(0, 70);
    // Midtrans IRIS requires alphanumeric/space notes without special characters like '#'
    const sanitizedNotes = String(payload.description || `Payout ${payload.referenceNo}`)
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);

    try {
      // 1. Create Payout using official midtrans-client plural method (POST /iris/api/v1/payouts)
      const result = await this.irisCreatorClient.createPayouts({
        payouts: [
          {
            beneficiary_name: beneficiaryName,
            beneficiary_account: beneficiaryAccount,
            beneficiary_bank: beneficiaryBank,
            amount: String(roundedAmount),
            notes: sanitizedNotes || `Payout ${payload.referenceNo}`,
          },
        ],
      });

      const createdItem = Array.isArray(result?.payouts) ? result.payouts[0] : null;
      const irisReferenceNo: string | null = createdItem?.reference_no || null;
      let status: string = createdItem?.status || 'queued';
      let autoApproved = false;

      // 2. Optional Dual-Control Auto-Approve (recommended: false in production, optional true in sandbox)
      if (this.irisConfig.autoApprove && irisReferenceNo) {
        if (this.irisApproverClient) {
          await this.irisApproverClient.approvePayouts({
            reference_nos: [irisReferenceNo],
          });
          autoApproved = true;
          status = 'processed';
          this.logger.log(
            `[Midtrans IRIS] Auto-approved payout irisRef=${irisReferenceNo} (mode=${this.irisConfig.mode})`,
          );
        } else {
          this.logger.warn(
            `[Midtrans IRIS] Payout irisRef=${irisReferenceNo} created in QUEUED state; ` +
              `MIDTRANS_IRIS_APPROVER_KEY not configured for auto-approve.`,
          );
        }
      }

      return {
        irisReferenceNo,
        status,
        autoApproved,
        mode: this.irisConfig.mode,
        raw: result,
      };
    } catch (error) {
      this.logger.error(
        `[Midtrans IRIS] Failed to create payout ref=${payload.referenceNo} (mode=${this.irisConfig.mode})`,
        error,
      );
      throw error;
    }
  }

  /**
   * Constant-time SHA-512 signature verification per Midtrans IRIS Webhook spec:
   * header `iris-signature` = SHA512(rawBody + merchantKey)
   */
  verifyIrisWebhookSignature(
    signature: string,
    payload: unknown,
    rawBody?: Buffer | string,
  ): boolean {
    const webhookSecret = this.getIrisWebhookSecret();
    if (!signature || !webhookSecret) {
      return false;
    }

    const bodyString =
      typeof rawBody === 'string'
        ? rawBody
        : Buffer.isBuffer(rawBody)
          ? rawBody.toString('utf8')
          : JSON.stringify(payload ?? {});

    const expected = crypto
      .createHash('sha512')
      .update(`${bodyString}${webhookSecret}`)
      .digest('hex');

    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(String(signature).trim().toLowerCase(), 'utf8');
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }
}
