export interface PresetRoleDefinition {
  name: string;
  category: 'OWNER' | 'ADMIN' | 'WAREHOUSE' | 'CS' | 'FINANCE' | 'CUSTOM';
  description: string;
  isSystem: boolean;
  permissions: string[];
}

export const VENDOR_PRESET_ROLES: Record<string, PresetRoleDefinition> = {
  'Vendor Owner': {
    name: 'Vendor Owner',
    category: 'OWNER',
    description: 'Pemilik Toko dengan akses penuh ke seluruh fitur, rekening bank, dan staf.',
    isSystem: true,
    permissions: [
      'shop:read',
      'shop:update',
      'shop:courier:manage',
      'product:read',
      'product:create',
      'product:update',
      'product:delete',
      'order:read',
      'order:process',
      'order:ship',
      'order:cancel',
      'wallet:read',
      'wallet:bank:manage',
      'wallet:withdrawal:request',
      'promotion:manage',
      'chat:read',
      'chat:reply',
      'report:read',
      'staff:manage',
    ],
  },
  'Admin Toko': {
    name: 'Admin Toko',
    category: 'ADMIN',
    description: 'Mengelola produk, promosi, operasional order, chat, dan laporan operasional toko.',
    isSystem: true,
    permissions: [
      'shop:read',
      'shop:update',
      'shop:courier:manage',
      'product:read',
      'product:create',
      'product:update',
      'product:delete',
      'order:read',
      'order:process',
      'order:ship',
      'order:cancel',
      'promotion:manage',
      'chat:read',
      'chat:reply',
      'report:read',
    ],
  },
  'Operasional Gudang': {
    name: 'Operasional Gudang',
    category: 'WAREHOUSE',
    description: 'Memperbarui stok produk dan memproses pengiriman pesanan toko.',
    isSystem: true,
    permissions: [
      'shop:read',
      'product:read',
      'product:update',
      'order:read',
      'order:process',
      'order:ship',
    ],
  },
  'Layanan Pelanggan': {
    name: 'Layanan Pelanggan',
    category: 'CS',
    description: 'Membaca dan membalas obrolan pelanggan (chat) serta melihat katalog produk dan pesanan.',
    isSystem: true,
    permissions: [
      'shop:read',
      'product:read',
      'order:read',
      'chat:read',
      'chat:reply',
    ],
  },
  'Keuangan Toko': {
    name: 'Keuangan Toko',
    category: 'FINANCE',
    description: 'Melihat laporan penjualan, mutasi wallet, dan mengajukan penarikan dana.',
    isSystem: true,
    permissions: [
      'shop:read',
      'order:read',
      'wallet:read',
      'wallet:withdrawal:request',
      'report:read',
    ],
  },
};

export function resolvePermissionsForRole(roleName: string, customPermissions?: string[]): string[] {
  if (customPermissions && customPermissions.length > 0) {
    return customPermissions;
  }
  const preset = VENDOR_PRESET_ROLES[roleName];
  if (preset) {
    return preset.permissions;
  }
  return ['shop:read', 'product:read', 'order:read'];
}
