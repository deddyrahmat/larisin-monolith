/**
 * Pure Domain Policy for Voucher Lifecycle, Financial Guardrails, and Edit/Delete Immutability.
 *
 * Clean Architecture constraints:
 * - ZERO `@nestjs/*` imports
 * - ZERO `@prisma/*` imports
 * - 100% pure, deterministic, and unit-testable in milliseconds via `node:test`
 */

export type VoucherDiscountTypeValue = 'FIXED_AMOUNT' | 'PERCENTAGE';
export type VoucherVisibilityValue = 'PUBLIC' | 'PRIVATE';
export type VoucherScopeTypeValue = 'ALL_PRODUCTS' | 'CATEGORY';
export type VoucherLifecycleStatus =
  | 'ACTIVE'
  | 'UPCOMING'
  | 'PAUSED'
  | 'EXHAUSTED'
  | 'EXPIRED'
  | 'ENDED';

export type VoucherDomainErrorCode =
  | 'VOUCHER_INVALID_SCHEDULE'
  | 'VOUCHER_INVALID_DISCOUNT_CONFIG'
  | 'VOUCHER_INVALID_CATEGORIES'
  | 'VOUCHER_FIELD_LOCKED'
  | 'VOUCHER_QUOTA_BELOW_CLAIMED'
  | 'VOUCHER_CANNOT_DELETE_CLAIMED'
  | 'VOUCHER_ALREADY_ENDED';

export interface VoucherPolicyResult {
  allowed: boolean;
  errorCode?: VoucherDomainErrorCode;
  message?: string;
  details?: Record<string, unknown>;
}

export interface VoucherLifecycleSnapshot {
  isActive: boolean;
  startsAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  quota: number;
  claimedCount: number;
  usedCount?: number;
}

export interface VoucherFinancialInput {
  discountType: VoucherDiscountTypeValue;
  discountAmount: number;
  discountPercent: number | null;
  maxDiscountAmount: number | null;
  minPurchase: number;
  quota: number;
  scopeType: VoucherScopeTypeValue;
  targetCategoryIds: readonly string[];
}

export interface ExistingVoucherForEdit extends VoucherLifecycleSnapshot, VoucherFinancialInput {
  id: string;
  name: string;
  code: string;
  description: string;
  visibility: VoucherVisibilityValue;
  maxUsagePerUser: number;
  usedCount: number;
}

export interface VoucherEditPatch {
  name?: string;
  code?: string;
  description?: string;
  discountType?: VoucherDiscountTypeValue;
  discountAmount?: number;
  discountPercent?: number | null;
  maxDiscountAmount?: number | null;
  minPurchase?: number;
  quota?: number;
  maxUsagePerUser?: number;
  visibility?: VoucherVisibilityValue;
  scopeType?: VoucherScopeTypeValue;
  targetCategoryIds?: string[];
  isActive?: boolean;
  startsAt?: Date;
  expiresAt?: Date;
}

export const MIN_VOUCHER_DISCOUNT_AMOUNT = 1000;
export const MIN_VOUCHER_DISCOUNT_PERCENT = 1;
export const MAX_VOUCHER_DISCOUNT_PERCENT = 90;
export const MIN_SCHEDULE_DURATION_MS = 60_000; // 1 minute

/**
 * Deterministic 6-state lifecycle derivation (Shopee 2026 Industry Standard).
 * Priority: ENDED -> EXPIRED -> PAUSED -> UPCOMING -> EXHAUSTED -> ACTIVE
 */
export function computeVoucherDerivedStatus(
  voucher: VoucherLifecycleSnapshot,
  now: Date = new Date(),
): VoucherLifecycleStatus {
  if (voucher.endedAt !== null) {
    return 'ENDED';
  }
  if (voucher.expiresAt.getTime() <= now.getTime()) {
    return 'EXPIRED';
  }
  if (!voucher.isActive) {
    return 'PAUSED';
  }
  if (voucher.startsAt.getTime() > now.getTime()) {
    return 'UPCOMING';
  }
  if (voucher.claimedCount >= voucher.quota) {
    return 'EXHAUSTED';
  }
  return 'ACTIVE';
}

/**
 * Computes worst-case platform subsidy exposure (ADR-0003: 100% platform-funded).
 */
export function computeMaxSubsidyExposure(input: {
  discountType: VoucherDiscountTypeValue;
  discountAmount: number;
  maxDiscountAmount: number | null;
  quota: number;
}): number {
  const safeQuota = Math.max(0, Number(input.quota) || 0);
  if (input.discountType === 'PERCENTAGE') {
    return Math.max(0, Number(input.maxDiscountAmount) || 0) * safeQuota;
  }
  return Math.max(0, Number(input.discountAmount) || 0) * safeQuota;
}

/**
 * Returns `true` when core terms (code, discount, minPurchase, scope, startsAt) must be locked.
 */
export function isVoucherCoreFieldsLocked(
  voucher: VoucherLifecycleSnapshot,
  now: Date = new Date(),
): boolean {
  const status = computeVoucherDerivedStatus(voucher, now);
  return (
    status === 'ACTIVE' ||
    status === 'EXHAUSTED' ||
    status === 'EXPIRED' ||
    status === 'ENDED' ||
    voucher.claimedCount > 0 ||
    (voucher.usedCount ?? 0) > 0
  );
}

/**
 * Validates voucher validity schedule (`startsAt` & `expiresAt`).
 */
export function validateVoucherSchedule(
  startsAt: Date,
  expiresAt: Date,
  now: Date,
  mode: 'CREATE' | 'UPDATE',
): VoucherPolicyResult {
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_SCHEDULE',
      message: 'Format tanggal mulai atau tanggal berakhir tidak valid.',
    };
  }

  if (expiresAt.getTime() - startsAt.getTime() < MIN_SCHEDULE_DURATION_MS) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_SCHEDULE',
      message: 'Waktu berakhir harus minimal 1 menit setelah waktu mulai.',
    };
  }

  if (mode === 'CREATE' && expiresAt.getTime() <= now.getTime()) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_SCHEDULE',
      message: 'Waktu berakhir tidak boleh di masa lalu saat membuat voucher baru.',
    };
  }

  return { allowed: true };
}

/**
 * Validates financial guardrails for `FIXED_AMOUNT` & `PERCENTAGE` + relational category scope.
 */
export function validateVoucherFinancialGuardrails(
  input: VoucherFinancialInput,
): VoucherPolicyResult {
  if (!Number.isFinite(input.quota) || input.quota < 1 || !Number.isInteger(input.quota)) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
      message: 'Kuota klaim harus berupa bilangan bulat minimal 1.',
    };
  }

  if (!Number.isFinite(input.minPurchase) || input.minPurchase < 0) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
      message: 'Syarat minimal belanja tidak boleh bernilai negatif.',
    };
  }

  if (input.discountType === 'FIXED_AMOUNT') {
    if (!Number.isFinite(input.discountAmount) || input.discountAmount < MIN_VOUCHER_DISCOUNT_AMOUNT) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
        message: 'Nominal potongan minimal Rp 1.000.',
      };
    }

    if (input.minPurchase > 0 && input.discountAmount > input.minPurchase) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
        message: 'Nominal potongan tidak boleh lebih besar dari syarat minimal belanja.',
        details: { discountAmount: input.discountAmount, minPurchase: input.minPurchase },
      };
    }
  } else if (input.discountType === 'PERCENTAGE') {
    const pct = input.discountPercent;
    const cap = input.maxDiscountAmount;

    if (
      pct === null ||
      !Number.isInteger(pct) ||
      pct < MIN_VOUCHER_DISCOUNT_PERCENT ||
      pct > MAX_VOUCHER_DISCOUNT_PERCENT
    ) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
        message: `Persentase diskon wajib bilangan bulat antara ${MIN_VOUCHER_DISCOUNT_PERCENT}% hingga ${MAX_VOUCHER_DISCOUNT_PERCENT}%.`,
      };
    }

    if (cap === null || !Number.isFinite(cap) || cap < MIN_VOUCHER_DISCOUNT_AMOUNT) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
        message: 'Batas maksimal potongan (Rp) wajib diisi minimal Rp 1.000 untuk voucher persentase.',
      };
    }

    if (input.minPurchase > 0 && cap > input.minPurchase) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
        message: 'Batas maksimal potongan tidak boleh lebih besar dari syarat minimal belanja.',
        details: { maxDiscountAmount: cap, minPurchase: input.minPurchase },
      };
    }
  } else {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_DISCOUNT_CONFIG',
      message: 'Tipe diskon voucher tidak valid.',
    };
  }

  if (input.scopeType === 'CATEGORY' && input.targetCategoryIds.length === 0) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_INVALID_CATEGORIES',
      message: 'Pilih minimal satu kategori produk untuk voucher khusus kategori.',
    };
  }

  return { allowed: true };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  if (sortedA.length !== sortedB.length) return false;
  return sortedA.every((val, idx) => val === sortedB[idx]);
}

/**
 * Enforces campaign immutability rules during Admin edit (`PUT /admin/vouchers/:id`).
 */
export function evaluateVoucherUpdatePolicy(
  existing: ExistingVoucherForEdit,
  patch: VoucherEditPatch,
  now: Date = new Date(),
): VoucherPolicyResult {
  const status = computeVoucherDerivedStatus(existing, now);

  if (status === 'ENDED' || status === 'EXPIRED') {
    return {
      allowed: false,
      errorCode: 'VOUCHER_ALREADY_ENDED',
      message: 'Voucher ini sudah berakhir dan bersifat arsip (read-only). Gunakan "Duplikat" untuk membuat kampanye baru.',
    };
  }

  const coreLocked = isVoucherCoreFieldsLocked(existing, now);
  if (coreLocked) {
    const lockedFields: string[] = [];

    if (patch.code !== undefined && patch.code.trim().toUpperCase() !== existing.code) {
      lockedFields.push('code');
    }
    if (patch.discountType !== undefined && patch.discountType !== existing.discountType) {
      lockedFields.push('discountType');
    }
    if (
      patch.discountAmount !== undefined &&
      existing.discountType === 'FIXED_AMOUNT' &&
      Number(patch.discountAmount) !== Number(existing.discountAmount)
    ) {
      lockedFields.push('discountAmount');
    }
    if (
      patch.discountPercent !== undefined &&
      (patch.discountPercent ?? null) !== (existing.discountPercent ?? null)
    ) {
      lockedFields.push('discountPercent');
    }
    if (
      patch.maxDiscountAmount !== undefined &&
      (patch.maxDiscountAmount === null ? null : Number(patch.maxDiscountAmount)) !==
        (existing.maxDiscountAmount === null ? null : Number(existing.maxDiscountAmount))
    ) {
      lockedFields.push('maxDiscountAmount');
    }
    if (patch.minPurchase !== undefined && Number(patch.minPurchase) !== Number(existing.minPurchase)) {
      lockedFields.push('minPurchase');
    }
    if (patch.scopeType !== undefined && patch.scopeType !== existing.scopeType) {
      lockedFields.push('scopeType');
    }
    if (
      patch.targetCategoryIds !== undefined &&
      !sameStringArray(patch.targetCategoryIds, existing.targetCategoryIds)
    ) {
      lockedFields.push('targetCategoryIds');
    }
    if (
      patch.startsAt !== undefined &&
      Math.abs(patch.startsAt.getTime() - existing.startsAt.getTime()) >= 1000
    ) {
      lockedFields.push('startsAt');
    }
    if (
      patch.maxUsagePerUser !== undefined &&
      patch.maxUsagePerUser !== existing.maxUsagePerUser
    ) {
      lockedFields.push('maxUsagePerUser');
    }

    if (lockedFields.length > 0) {
      return {
        allowed: false,
        errorCode: 'VOUCHER_FIELD_LOCKED',
        message: 'Beberapa ketentuan tidak dapat diubah karena voucher sudah aktif atau telah diklaim pembeli.',
        details: { lockedFields },
      };
    }

    if (patch.quota !== undefined) {
      const minAllowedQuota =
        status === 'ACTIVE' || status === 'EXHAUSTED'
          ? Math.max(existing.quota, existing.claimedCount)
          : existing.claimedCount;
      if (patch.quota < minAllowedQuota) {
        return {
          allowed: false,
          errorCode: 'VOUCHER_QUOTA_BELOW_CLAIMED',
          message: `Kuota baru minimal ${minAllowedQuota} (tidak boleh lebih kecil dari jumlah klaim/kuota saat aktif).`,
          details: { minAllowedQuota, requestedQuota: patch.quota },
        };
      }
    }

    if (patch.expiresAt !== undefined) {
      if (patch.expiresAt.getTime() <= now.getTime()) {
        return {
          allowed: false,
          errorCode: 'VOUCHER_INVALID_SCHEDULE',
          message: 'Waktu berakhir baru harus lebih besar dari waktu saat ini. Gunakan "Akhiri Sekarang" untuk menghentikan voucher.',
        };
      }
    }
  }

  const nextStartsAt = patch.startsAt ?? existing.startsAt;
  const nextExpiresAt = patch.expiresAt ?? existing.expiresAt;
  const scheduleCheck = validateVoucherSchedule(nextStartsAt, nextExpiresAt, now, 'UPDATE');
  if (!scheduleCheck.allowed) {
    return scheduleCheck;
  }

  const nextDiscountType = patch.discountType ?? existing.discountType;
  const nextFinancialCheck = validateVoucherFinancialGuardrails({
    discountType: nextDiscountType,
    discountAmount:
      nextDiscountType === 'PERCENTAGE'
        ? 0
        : patch.discountAmount !== undefined
          ? patch.discountAmount
          : existing.discountAmount,
    discountPercent:
      nextDiscountType === 'PERCENTAGE'
        ? patch.discountPercent !== undefined
          ? patch.discountPercent
          : existing.discountPercent
        : null,
    maxDiscountAmount:
      nextDiscountType === 'PERCENTAGE'
        ? patch.maxDiscountAmount !== undefined
          ? patch.maxDiscountAmount
          : existing.maxDiscountAmount
        : null,
    minPurchase: patch.minPurchase ?? existing.minPurchase,
    quota: patch.quota ?? existing.quota,
    scopeType: patch.scopeType ?? existing.scopeType,
    targetCategoryIds: patch.targetCategoryIds ?? existing.targetCategoryIds,
  });

  if (!nextFinancialCheck.allowed) {
    return nextFinancialCheck;
  }

  return { allowed: true };
}

/**
 * Hard-delete is strictly forbidden once any buyer has claimed or redeemed the voucher.
 */
export function evaluateVoucherDeletePolicy(voucher: {
  claimedCount: number;
  usedCount: number;
}): VoucherPolicyResult {
  if (voucher.claimedCount > 0 || voucher.usedCount > 0) {
    return {
      allowed: false,
      errorCode: 'VOUCHER_CANNOT_DELETE_CLAIMED',
      message:
        'Voucher yang sudah diklaim atau digunakan pembeli tidak dapat dihapus permanen. Gunakan aksi "Akhiri Sekarang" atau "Jeda".',
      details: { claimedCount: voucher.claimedCount, usedCount: voucher.usedCount },
    };
  }
  return { allowed: true };
}
