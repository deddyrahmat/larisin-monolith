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

const ORDER_PERMISSIONS = [
  {
    name: 'order:process',
    description: 'Process pending shop orders',
  },
  {
    name: 'order:ship',
    description: 'Ship shop orders with tracking information',
  },
  {
    name: 'order:cancel',
    description: 'Cancel eligible shop orders',
  },
];

async function main() {
  await prisma.$transaction(async (transaction) => {
    const permissions = await Promise.all(
      ORDER_PERMISSIONS.map((permission) =>
        transaction.permission.upsert({
          where: { name: permission.name },
          update: { description: permission.description },
          create: permission,
        }),
      ),
    );

    const vendorOwnerRole = await transaction.role.findFirst({
      where: { name: 'Vendor Owner' },
    });

    if (!vendorOwnerRole) {
      throw new Error(
        'Role "Vendor Owner" was not found. Run the user seed before this migration.',
      );
    }

    await Promise.all(
      permissions.map((permission) =>
        transaction.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId: vendorOwnerRole.id,
              permissionId: permission.id,
            },
          },
          update: {},
          create: {
            roleId: vendorOwnerRole.id,
            permissionId: permission.id,
          },
        }),
      ),
    );
  });

  console.log('Order process, ship, and cancel permissions are ready.');
}

main()
  .catch((error: unknown) => {
    console.error('Order permission migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });