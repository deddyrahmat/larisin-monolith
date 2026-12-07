/**
 * Single source of truth for Portal Segregation & Anti-Conflict-of-Interest Policy.
 *
 * Shopee 2026 Compliance Standard:
 * - Platform Administrators & Internal Staff (SUPER_ADMIN, ADMIN, CS, MARKETING, STAFF_PROMO, etc.)
 *   operate exclusively inside the Admin Panel and CANNOT own shops, join shops as vendor staff,
 *   or access Seller Center routes.
 * - Vendors & Customers CANNOT access Admin Panel routes or global administrative actions.
 */

const VENDOR_ROLES = new Set([
  'VENDOR',
  'VENDOR_OWNER',
  'VENDOR_STAFF',
  'ADMIN_TOKO',
  'OPERASIONAL_GUDANG',
  'LAYANAN_PELANGGAN',
  'KEUANGAN_TOKO',
]);

const NON_PLATFORM_ROLES = new Set([
  'CUSTOMER',
  'USER',
  'GUEST',
  '',
  ...VENDOR_ROLES,
]);

export function normalizeRoleName(role?: string | null): string {
  return String(role ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

export function isVendorRoleName(role?: string | null): boolean {
  return VENDOR_ROLES.has(normalizeRoleName(role));
}

export function isPlatformAdminOrStaff(
  primaryRole?: string | null,
  globalPermissions?: string[] | null,
): boolean {
  const normalized = normalizeRoleName(primaryRole);
  if (normalized && !NON_PLATFORM_ROLES.has(normalized)) {
    return true;
  }
  return Array.isArray(globalPermissions) && globalPermissions.length > 0;
}

export function isSuperAdminRole(primaryRole?: string | null): boolean {
  const normalized = normalizeRoleName(primaryRole);
  return normalized === 'SUPER_ADMIN' || normalized === 'ADMIN';
}

export function isVendorAccount(
  primaryRole?: string | null,
  globalPermissions?: string[] | null,
  tenantPermissions?: Record<string, string[]> | null,
): boolean {
  if (isPlatformAdminOrStaff(primaryRole, globalPermissions)) return false;
  const normalized = normalizeRoleName(primaryRole);
  return (
    VENDOR_ROLES.has(normalized) ||
    Boolean(tenantPermissions && Object.keys(tenantPermissions).length > 0)
  );
}

export function isPrivilegedAccount(
  primaryRole?: string | null,
  globalPermissions?: string[] | null,
  tenantPermissions?: Record<string, string[]> | null,
): boolean {
  return (
    isPlatformAdminOrStaff(primaryRole, globalPermissions) ||
    isVendorAccount(primaryRole, globalPermissions, tenantPermissions)
  );
}
