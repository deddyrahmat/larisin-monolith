export enum SortOption {
  LATEST = 'latest',
  OLDEST = 'oldest',
  PRICE_ASC = 'price_asc',
  PRICE_DESC = 'price_desc',
  NAME_ASC = 'name_asc',
  NAME_DESC = 'name_desc',
  STOCK_ASC = 'stock_asc',
  STOCK_DESC = 'stock_desc',
  POPULAR = 'popular',
  RATING = 'rating',
  DISCOUNT_DESC = 'discount_desc',
  DISCOUNT_ASC = 'discount_asc',
}

export const CATALOG_CACHE_MAX_ENTRIES = 200;
export const MAX_CATALOG_SEARCH_LENGTH = 100;
export const MAX_CATEGORY_TREE_DEPTH = 3;
export const MAX_PRODUCT_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_CATALOG_PAGE = 10_000;
export const DEFAULT_MAX_CATALOG_PRICE = 1_000_000_000;
export const ABSOLUTE_MAX_CATALOG_PRICE = 100_000_000_000;

/**
 * Resolves the catalog maximum price ceiling dynamically from `MAX_CATALOG_PRICE` env
 * with safe fallback to `DEFAULT_MAX_CATALOG_PRICE` (Rp 1.000.000.000).
 */
export function resolveMaxCatalogPrice(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env?.MAX_CATALOG_PRICE;
  if (!raw || !raw.trim()) return DEFAULT_MAX_CATALOG_PRICE;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 1000 || parsed > ABSOLUTE_MAX_CATALOG_PRICE) {
    return DEFAULT_MAX_CATALOG_PRICE;
  }
  return Math.floor(parsed);
}

export const MAX_CATALOG_PRICE = resolveMaxCatalogPrice();

/**
 * Zero-dependency defense-in-depth sanitizer for rich-text product descriptions.
 * Strips executable/embedded tags, inline event handlers (`on*`), and dangerous URI schemes
 * while preserving safe TipTap formatting tags (`<p>`, `<strong>`, `<ul>`, `<li>`, etc.).
 */
export function sanitizeProductDescriptionHtml(raw: string): string {
  if (!raw) return '';
  return raw
    // Remove dangerous paired blocks and their content
    .replace(/<(script|iframe|object|embed|style|svg|math|form|textarea|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    // Remove stray/self-closing dangerous tags
    .replace(/<\/?(script|iframe|object|embed|style|svg|math|form|input|button|textarea|meta|link|base)\b[^>]*>/gi, '')
    // Remove inline event handler attributes (e.g. onclick="...", onerror='...', onload=alert(1))
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize javascript:, vbscript:, and data:text/html URIs in href/src/xlink:href
    .replace(
      /(\b(?:href|src|xlink:href)\s*=\s*)(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|(?:javascript|vbscript|data\s*:\s*text\/html)[^\s>]*)/gi,
      '$1"#blocked"',
    )
    .trim();
}

export const ALLOWED_CATALOG_SORT_BY = [
  'price',
  'stock',
  'name',
  'createdAt',
  'created',
  'sold',
  'totalSold',
  'rating',
  'ratingScore',
  'discount',
  'discountPercent',
] as const;

export const ALLOWED_CATALOG_SORT_ORDERS = [
  'asc',
  'desc',
  'ascend',
  'descend',
] as const;

export const ALLOWED_CATALOG_STATUSES = ['ALL', 'ACTIVE', 'INACTIVE'] as const;

const SORT_BY_CANONICAL_MAP: Record<string, string> = {
  price: 'price',
  stock: 'stock',
  name: 'name',
  createdAt: 'createdAt',
  created: 'createdAt',
  sold: 'totalSold',
  totalSold: 'totalSold',
  rating: 'ratingScore',
  ratingScore: 'ratingScore',
  discount: 'discountPercent',
  discountPercent: 'discountPercent',
};

export const SAFE_PRODUCT_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
export const SAFE_CATEGORY_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SAFE_BANNER_CLICK_URL_REGEX = /^(?:\/(?!\/)[^\s]*|https:\/\/[^\s]+)$/;
export const SAFE_VIDEO_MIME_REGEX = /^video\/(mp4|webm|quicktime)$/;

export const ALLOWED_PRODUCT_TYPES = [
  '_deals',
  '_featured_products',
  '_trending_products',
  '_new_arrivals',
] as const;

export type ProductTypeOption = (typeof ALLOWED_PRODUCT_TYPES)[number];

/**
 * Tenant permissions that authorize a shop member to inspect non-public/draft
 * products and internal `statusCounts` for their own shop (Vendor Sovereignty).
 *
 * Intentionally excludes finance-only roles (`Keuangan Toko`) that hold no
 * product/catalog/shop management permissions (Least Privilege / 2026 Enterprise RBAC).
 */
export const CATALOG_READ_PERMISSIONS = new Set<string>([
  'product:read',
  'product:create',
  'product:update',
  'product:delete',
  'product:manage',
  'promotion:manage',
  'shop:manage',
]);

export interface PublicReadUserContext {
  id?: string;
  userId?: string;
  /** ONLY from verified JWT payload claims — NEVER from client headers (`x-shop-id`/`x-tenant-id`). */
  shopId?: string;
  role?: string;
  primaryRole?: string;
  tenant_permissions?: Record<string, string[]>;
  internal?: boolean;
}

export interface CatalogQueryFilters {
  page?: number;
  limit?: number;
  categoryId?: string;
  category?: string;
  categorySlug?: string;
  shopId?: string;
  search?: string;
  slug?: string;
  productType?: string;
  isActive?: boolean;
  status?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: SortOption;
  sortBy?: string;
  sortOrder?: string;
  minRating?: number;
  hasDiscount?: boolean;
  inStock?: boolean;
}

export type CatalogOrderBy =
  | Record<string, 'asc' | 'desc'>
  | Array<Record<string, 'asc' | 'desc'>>;

export type VendorTotalStrategy =
  | 'EXACT_COUNT'
  | 'STATUS_ACTIVE'
  | 'STATUS_INACTIVE'
  | 'STATUS_PROMO'
  | 'STATUS_ALL';

/**
 * SYNC-01 (CAT-04): Evaluates Vendor Sovereignty strictly from verified JWT claims.
 *
 * - Customer / Guest: `false` (even if they spoof `X-Shop-Id` headers — headers are never placed here).
 * - Platform Admin / Staff: `false` (Strict Portal Segregation strips `tenant_permissions`).
 * - Vendor Staff (Keuangan Toko): `false` (has `tenant_permissions[shopId]` but no catalog permission).
 * - Vendor Owner / Admin Toko / Vendor Staff / Gudang / CS: `true` for their own `targetShopId`.
 */
export function isAuthorizedShopCatalogReader(
  userContext: PublicReadUserContext | undefined,
  targetShopId: string | undefined,
): boolean {
  if (!userContext || !targetShopId) {
    return false;
  }

  const tenantPermsMap = userContext.tenant_permissions;
  if (tenantPermsMap && Object.keys(tenantPermsMap).length > 0) {
    if (!Object.prototype.hasOwnProperty.call(tenantPermsMap, targetShopId)) {
      return false;
    }
    const perms = tenantPermsMap[targetShopId];
    return Array.isArray(perms) && perms.some((perm) => CATALOG_READ_PERMISSIONS.has(perm));
  }

  return Boolean(userContext.shopId && userContext.shopId === targetShopId);
}

/**
 * SYNC-02 (CAT-15) & HARDEN-BE-03: Deterministic, delimiter-safe canonical cache key
 * covering all 13 filter fields across both public (`cat:*`) and owner-vendor (`vendor:*`) modes.
 */
export function buildCatalogCacheKey(
  filters: CatalogQueryFilters,
  isOwnerVendor: boolean,
  userShopId?: string,
): string {
  const normalizedSortBy = filters.sortBy?.trim();
  const canonicalField = normalizedSortBy ? SORT_BY_CANONICAL_MAP[normalizedSortBy] : undefined;
  const canonicalDir = filters.sortOrder?.trim().toLowerCase().startsWith('desc')
    ? 'desc'
    : 'asc';

  const effectiveSortKey = canonicalField
    ? `${canonicalField}_${canonicalDir}`
    : (filters.sort ?? '');

  const categoryKey = (
    filters.categoryId ||
    filters.category ||
    filters.categorySlug ||
    ''
  ).trim();

  const normalizedSearch = (filters.search || '').trim().toLowerCase();

  const sharedFilterSegment = JSON.stringify([
    filters.page || 1,
    filters.limit || 20,
    effectiveSortKey,
    filters.productType || '',
    categoryKey,
    normalizedSearch,
    filters.shopId || '',
    (filters.slug || '').trim(),
    filters.minPrice ?? null,
    filters.maxPrice ?? null,
    filters.minRating ?? null,
    filters.inStock ? 1 : 0,
    filters.hasDiscount === undefined ? null : filters.hasDiscount ? 1 : 0,
  ]);

  if (!isOwnerVendor) {
    return `cat:${sharedFilterSegment}`;
  }

  const normalizedStatus = (filters.status || '').trim().toUpperCase();
  const normalizedActive =
    filters.isActive === undefined ? null : filters.isActive ? 1 : 0;

  return `vendor:${JSON.stringify([
    filters.shopId || userShopId || '',
    normalizedStatus,
    normalizedActive,
  ])}:${sharedFilterSegment}`;
}

/**
 * SYNC-04: Clean 4-tier sort priority:
 * 1. Explicit `filters.sortBy` (+ `filters.sortOrder`)
 * 2. Explicit `filters.sort` (12 enum options including `discount_asc` & `discount_desc`)
 * 3. Natural collection order from `filters.productType`
 * 4. Global default `{ createdAt: 'desc' }`
 */
export function resolveCatalogOrderBy(filters: CatalogQueryFilters): CatalogOrderBy {
  // Priority 1: Explicit dynamic sortBy
  if (filters.sortBy) {
    const isDesc =
      filters.sortOrder?.toLowerCase().startsWith('desc') ||
      filters.sortOrder === 'descend';
    const dir: 'asc' | 'desc' = isDesc ? 'desc' : 'asc';

    switch (filters.sortBy) {
      case 'price':
        return { price: dir };
      case 'stock':
        return { stock: dir };
      case 'name':
        return { name: dir };
      case 'createdAt':
      case 'created':
        return { createdAt: dir };
      case 'sold':
      case 'totalSold':
        return { totalSold: dir };
      case 'rating':
      case 'ratingScore':
        return { ratingScore: dir };
      case 'discount':
      case 'discountPercent':
        return { discountPercent: dir };
      default:
        return { createdAt: 'desc' };
    }
  }

  // Priority 2: Explicit enum SortOption
  if (filters.sort) {
    switch (filters.sort) {
      case SortOption.PRICE_ASC:
        return { price: 'asc' };
      case SortOption.PRICE_DESC:
        return { price: 'desc' };
      case SortOption.NAME_ASC:
        return { name: 'asc' };
      case SortOption.NAME_DESC:
        return { name: 'desc' };
      case SortOption.STOCK_ASC:
        return { stock: 'asc' };
      case SortOption.STOCK_DESC:
        return { stock: 'desc' };
      case SortOption.OLDEST:
        return { createdAt: 'asc' };
      case SortOption.POPULAR:
        return { totalSold: 'desc' };
      case SortOption.RATING:
        return { ratingScore: 'desc' };
      case SortOption.DISCOUNT_DESC:
        return { discountPercent: 'desc' };
      case SortOption.DISCOUNT_ASC:
        return { discountPercent: 'asc' };
      case SortOption.LATEST:
      default:
        return { createdAt: 'desc' };
    }
  }

  // Priority 3: Natural collection fallback from productType
  switch (filters.productType) {
    case '_deals':
      return { discountPercent: 'desc' };
    case '_new_arrivals':
      return { createdAt: 'desc' };
    case '_featured_products':
      return { totalSold: 'desc' };
    case '_trending_products':
      return [{ ratingScore: 'desc' }, { totalSold: 'desc' }, { createdAt: 'desc' }];
    default:
      // Priority 4: Global default
      return { createdAt: 'desc' };
  }
}

/**
 * SYNC-06: Determines whether vendor listing can safely reuse `groupBy` / `promoCount`
 * aggregates for `meta.total` or must run an exact `prisma.product.count({ where })`.
 *
 * Guarantees exact totals for:
 * - `hasDiscount === false` ("Harga Normal" tab in VendorPromotionsPage)
 * - Combined filters such as `status=ACTIVE&hasDiscount=true`
 * - Any price/stock/rating/slug/non-deals productType filter
 */
export function resolveVendorTotalStrategy(
  filters: CatalogQueryFilters,
): VendorTotalStrategy {
  const hasRangeOrAttributeFilter =
    filters.minPrice !== undefined ||
    filters.maxPrice !== undefined ||
    Boolean(filters.inStock) ||
    filters.minRating !== undefined ||
    Boolean(filters.slug);

  if (hasRangeOrAttributeFilter) {
    return 'EXACT_COUNT';
  }

  const upperStatus = filters.status?.trim().toUpperCase();
  const hasActiveFilter =
    filters.isActive === true || (filters.isActive === undefined && upperStatus === 'ACTIVE');
  const hasInactiveFilter =
    filters.isActive === false || (filters.isActive === undefined && upperStatus === 'INACTIVE');
  const hasStatusFilter = hasActiveFilter || hasInactiveFilter;

  const hasDiscountTrue =
    filters.hasDiscount === true ||
    (filters.hasDiscount === undefined && filters.productType === '_deals');
  const hasDiscountFalse = filters.hasDiscount === false;

  // Non-discounted filter (`hasDiscount=false`) or combined status + promo filter needs exact count
  if (hasDiscountFalse || (hasStatusFilter && hasDiscountTrue)) {
    return 'EXACT_COUNT';
  }

  if (hasActiveFilter) return 'STATUS_ACTIVE';
  if (hasInactiveFilter) return 'STATUS_INACTIVE';
  if (hasDiscountTrue) return 'STATUS_PROMO';
  return 'STATUS_ALL';
}

/**
 * SYNC-05: Validates `minPrice <= maxPrice`.
 */
export function isInvalidPriceRange(
  minPrice: number | undefined,
  maxPrice: number | undefined,
): boolean {
  return (
    minPrice !== undefined &&
    maxPrice !== undefined &&
    Number.isFinite(minPrice) &&
    Number.isFinite(maxPrice) &&
    minPrice > maxPrice
  );
}

/**
 * SYNC-05: Parses query string integers safely, defending against `NaN`, `Infinity`,
 * zero/negative numbers, floats, and excessive values.
 */
export function parseSafePositiveInt(
  raw: string | number | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(parsed), max);
}

export interface MutationActorLike {
  userId?: string;
  shopId?: string;
  tenantPermissions?: Record<string, string[]>;
}

/**
 * Checks whether `tenantPermissions[shopId]` grants at least one of `requiredActions`
 * (or the corresponding `<domain>:manage` / `shop:manage` wildcard).
 */
export function isAuthorizedForShopAction(
  tenantPermissions: Record<string, string[]> | undefined,
  shopId: string | undefined,
  requiredActions: readonly string[],
): boolean {
  if (!tenantPermissions || !shopId) {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(tenantPermissions, shopId)) {
    return false;
  }
  const perms = tenantPermissions[shopId];
  if (!Array.isArray(perms) || perms.length === 0) {
    return false;
  }
  return requiredActions.some((action) => {
    if (perms.includes(action)) return true;
    const [domain] = action.split(':');
    return Boolean(domain && (perms.includes(`${domain}:manage`) || perms.includes('shop:manage')));
  });
}

/**
 * P0-4: Resolves and verifies the target `shopId` for a tenant-scoped product mutation.
 *
 * Security guarantees:
 * - Accepts explicit `requestedShopId` ONLY from `body.shopId` or `x-shop-id` header.
 * - NEVER trusts `req.query.shopId`, `x-tenant-id`, or `actor.userId` fallback.
 * - Verifies that `actor.tenantPermissions[resolvedShopId]` explicitly grants `requiredAction`.
 * - For multi-shop accounts without an explicit `requestedShopId` (and without JWT `actor.shopId`),
 *   returns `null` so the caller fails closed (`403 INSUFFICIENT_PERMISSION`).
 */
export function resolveVerifiedMutationShopId(
  actor: MutationActorLike | undefined,
  requestedShopId: string | undefined,
  requiredAction: string,
): string | null {
  if (!actor) {
    return null;
  }

  const normalizedRequested =
    typeof requestedShopId === 'string' && requestedShopId.trim().length > 0
      ? requestedShopId.trim()
      : undefined;

  const tenantMap = actor.tenantPermissions || {};
  const tenantIds = Object.keys(tenantMap);

  let candidateShopId: string | undefined;
  if (normalizedRequested) {
    candidateShopId = normalizedRequested;
  } else if (actor.shopId && actor.shopId.trim().length > 0) {
    candidateShopId = actor.shopId.trim();
  } else if (tenantIds.length === 1) {
    candidateShopId = tenantIds[0];
  }

  if (!candidateShopId) {
    return null;
  }

  // Verify against tenantPermissions whenever the map is populated
  if (tenantIds.length > 0) {
    return isAuthorizedForShopAction(tenantMap, candidateShopId, [requiredAction])
      ? candidateShopId
      : null;
  }

  // Fallback for legacy single-shop tokens where `shopId` is signed directly in JWT
  if (actor.shopId && actor.shopId === candidateShopId) {
    return candidateShopId;
  }

  return null;
}

export interface ExistingVariantSnapshot {
  id: string;
  sku?: string | null;
  name?: string | null;
}

export interface IncomingVariantPayload {
  id?: string;
  name?: string;
  color?: string;
  size?: string;
  attributes?: Record<string, any>;
  priceOffset?: number;
  stock?: number;
  sku?: string;
}

export interface NormalizedVariantData {
  name?: string;
  color?: string;
  size?: string;
  attributes?: Record<string, any>;
  priceOffset: number;
  stock: number;
  sku?: string;
}

export interface VariantUpdatePlan {
  toUpdate: Array<{ id: string; data: NormalizedVariantData }>;
  toCreate: NormalizedVariantData[];
  idsToDelete: string[];
}

/**
 * P1-5: Computes a non-destructive diff/upsert plan for product variants so existing
 * `ProductVariant.id` CUIDs referenced by carts and orders are preserved on product edit.
 *
 * Match order:
 * 1. Exact `incoming.id` (ONLY if that id belongs to `existingVariants` — prevents cross-product IDOR)
 * 2. Exact non-empty `sku` match among remaining unmatched existing variants
 * 3. Exact non-empty `name` match among remaining unmatched existing variants
 */
export function computeVariantUpdatePlan(
  existingVariants: readonly ExistingVariantSnapshot[],
  incomingVariants: readonly IncomingVariantPayload[],
): VariantUpdatePlan {
  const existingById = new Map<string, ExistingVariantSnapshot>();
  for (const existing of existingVariants) {
    existingById.set(existing.id, existing);
  }

  const matchedExistingIds = new Set<string>();
  const toUpdate: Array<{ id: string; data: NormalizedVariantData }> = [];
  const toCreate: NormalizedVariantData[] = [];

  for (const incoming of incomingVariants) {
    const normalizedData: NormalizedVariantData = {
      name: incoming.name,
      color: incoming.color,
      size: incoming.size,
      attributes: incoming.attributes,
      priceOffset: incoming.priceOffset ?? 0,
      stock: incoming.stock ?? 0,
      sku: incoming.sku,
    };

    let matchedId: string | undefined;

    if (incoming.id && existingById.has(incoming.id) && !matchedExistingIds.has(incoming.id)) {
      matchedId = incoming.id;
    } else if (incoming.sku && incoming.sku.trim().length > 0) {
      const normalizedSku = incoming.sku.trim();
      const bySku = existingVariants.find(
        (existing) =>
          !matchedExistingIds.has(existing.id) &&
          existing.sku &&
          existing.sku.trim() === normalizedSku,
      );
      if (bySku) matchedId = bySku.id;
    }

    if (!matchedId && incoming.name && incoming.name.trim().length > 0) {
      const normalizedName = incoming.name.trim();
      const byName = existingVariants.find(
        (existing) =>
          !matchedExistingIds.has(existing.id) &&
          existing.name &&
          existing.name.trim() === normalizedName,
      );
      if (byName) matchedId = byName.id;
    }

    if (matchedId) {
      matchedExistingIds.add(matchedId);
      toUpdate.push({ id: matchedId, data: normalizedData });
    } else {
      toCreate.push(normalizedData);
    }
  }

  const idsToDelete = existingVariants
    .filter((existing) => !matchedExistingIds.has(existing.id))
    .map((existing) => existing.id);

  return { toUpdate, toCreate, idsToDelete };
}
