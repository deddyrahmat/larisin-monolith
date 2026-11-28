/**
 * Single source of truth for Portal Segregation & Anti-Conflict-of-Interest Policy.
 *
 * Shopee 2026 Compliance Standard:
 * - Platform Administrators & Internal Staff (SUPER_ADMIN, ADMIN, CS, MARKETING, STAFF_PROMO, etc.)
 *   operate exclusively inside the Admin Panel and CANNOT own shops, join shops as vendor staff,
 *   or access Seller Center routes.
 * - Vendors & Customers CANNOT access Admin Panel routes or global administrative actions.
 */

const NON_PLATFORM_ROLES = new Set([
  'CUSTOMER',
  'VENDOR',
  'VENDOR_OWNER',
  'VENDOR_STAFF',
  'USER',
  'GUEST',
  '',
]);

export function normalizeRoleName(role?: string | null): string {
  return String(role ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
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
