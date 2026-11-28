import { PrismaClient } from '@prisma/client-user';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const pool = new Pool({
  connectionString:
    process.env.USER_DATABASE_URL ||
    'postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public',
});
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const GLOBAL_PERMISSIONS = [
  'user:read', 'user:create', 'user:update', 'user:delete', 'user:manage',
  'role:read', 'role:create', 'role:update', 'role:delete', 'role:manage',
  'vendor:read', 'vendor:approve', 'vendor:verify', 'vendor:suspend', 'vendor:delete',
  'order:read_all', 'order:manage_all', 'order:dispute_resolve', 'order:mark_paid',
  'payment:read', 'payment:refund',
  'product:read_all', 'product:manage_all',
  'category:read', 'category:manage',
  'promotion:read', 'promotion:manage',
  'wallet:read_all', 'wallet:withdrawal:approve',
  'setting:manage', 'dashboard:read', 'report:read', 'report:read_all', 'report:export_all',
  'blog:read_all', 'blog:create', 'blog:update', 'blog:delete', 'blog:manage',
];

const TENANT_PERMISSIONS = [
  'shop:read', 'shop:update', 'shop:courier:manage',
  'product:read', 'product:create', 'product:update', 'product:delete',
  'order:read', 'order:process', 'order:ship', 'order:cancel',
  'wallet:read', 'wallet:bank:manage', 'wallet:withdrawal:request',
  'promotion:manage', 'chat:read', 'chat:reply',
  'report:read', 'staff:manage',
];

const ROLE_PERMISSIONS: Record<string, string[]> = {
  'Super Admin': [...GLOBAL_PERMISSIONS],
  Customer: [],
  'Vendor Owner': [...TENANT_PERMISSIONS],
  'Vendor Staff': [
    'shop:read',
    'product:read',
    'product:create',
    'product:update',
    'order:read',
    'order:process',
    'order:ship',
  ],
};

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  'order:process': 'Process pending shop orders',
  'order:ship': 'Ship shop orders with tracking information',
  'order:cancel': 'Cancel eligible shop orders',
  'wallet:bank:manage': 'Manage shop bank accounts with OTP verification',
  'promotion:manage': 'Manage shop promotions and product discounts',
  'chat:read': 'Read customer chat messages and conversations',
  'chat:reply': 'Reply to customer chat messages',
};

async function main() {
  await prisma.$transaction(async (transaction) => {
    const permissionNames = [...new Set([...GLOBAL_PERMISSIONS, ...TENANT_PERMISSIONS])];
    const permissions = new Map<string, { id: string }>();

    for (const name of permissionNames) {
      const permission = await transaction.permission.upsert({
        where: { name },
        update: {},
        create: {
          name,
          description: PERMISSION_DESCRIPTIONS[name] || name,
        },
      });
      permissions.set(name, permission);
    }

    for (const [roleName, permissionNamesForRole] of Object.entries(ROLE_PERMISSIONS)) {
      const role = await transaction.role.findFirst({
        where: { name: roleName },
      });

      if (!role) {
        throw new Error(`Role "${roleName}" was not found. Run the user seed first.`);
      }

      for (const permissionName of permissionNamesForRole) {
        const permission = permissions.get(permissionName);
        if (!permission) {
          throw new Error(`Permission "${permissionName}" was not created.`);
        }

        await transaction.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId: role.id,
              permissionId: permission.id,
            },
          },
          update: {},
          create: {
            roleId: role.id,
            permissionId: permission.id,
          },
        });
      }
    }
  });

  console.log('Full permission taxonomy migration completed.');
}

main()
  .catch((error: unknown) => {
    console.error('Full permission taxonomy migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });