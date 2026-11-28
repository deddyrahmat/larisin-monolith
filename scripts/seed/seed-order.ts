import { PrismaClient } from '@prisma/client-order';
import { Decimal } from 'decimal.js';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString =
  process.env.ORDER_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const OFFICIAL_VOUCHERS = [
  {
    code: 'GADGETON50K',
    description: 'Potongan Rp 50.000 untuk pembelian gadget & elektronik minimal Rp 1.000.000.',
    discountAmount: new Decimal(50000),
    minPurchase: new Decimal(1000000),
    quota: 1000,
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000), // 6 bulan ke depan
  },
  {
    code: 'PROMO100K',
    description: 'Diskon spesial Rp 100.000 untuk transaksi gadget minimal Rp 2.000.000.',
    discountAmount: new Decimal(100000),
    minPurchase: new Decimal(2000000),
    quota: 500,
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    code: 'ONGKIRFREE',
    description: 'Subsidi potongan belanja Rp 20.000 setara gratis ongkir seluruh Indonesia.',
    discountAmount: new Decimal(20000),
    minPurchase: new Decimal(150000),
    quota: 2000,
    isActive: true,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  },
  {
    code: 'SUPERDEAL2026',
    description: 'Promo Festival 2026! Potongan ekstra Rp 150.000 untuk pembelanjaan minimal Rp 3.000.000.',
    discountAmount: new Decimal(150000),
    minPurchase: new Decimal(3000000),
    quota: 300,
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
];

export async function seedOrderMasterData() {
  console.log('🚀 [Seed Order] Starting Order Module Master Configuration Seeding...');

  // 1. Seed Global Platform Settings (2026 Enterprise Multi-Vendor Commission Model)
  console.log('⚙️ [Seed Order] Seeding global Platform Settings...');
  await prisma.platformSettings.upsert({
    where: { id: 'global' },
    update: {
      platformName: 'Larisin B2B & B2C Marketplace',
      contactEmail: 'ops@larisin.com',
      commissionRate: 2.0, // 2% platform fee
      minWithdrawal: new Decimal(100000), // Rp 100.000 min withdrawal
      maintenanceMode: false,
      maxStaffPerShop: 15,
      maxCustomRolesPerShop: 5,
      staffInviteExpiryHours: 48,
      shopAuditRetentionDays: 180,
    },
    create: {
      id: 'global',
      platformName: 'Larisin B2B & B2C Marketplace',
      contactEmail: 'ops@larisin.com',
      commissionRate: 2.0,
      minWithdrawal: new Decimal(100000),
      maintenanceMode: false,
      maxStaffPerShop: 15,
      maxCustomRolesPerShop: 5,
      staffInviteExpiryHours: 48,
      shopAuditRetentionDays: 180,
    },
  });
  console.log('✅ [Seed Order] Global Platform Settings configured (2% commission, Rp 100k min withdrawal, 15 staff quota, 180d audit retention).');

  // 2. Seed Official Platform Vouchers
  console.log('🎟️ [Seed Order] Seeding official promo vouchers...');
  const seededVouchers = [];
  for (const v of OFFICIAL_VOUCHERS) {
    const voucher = await prisma.voucher.upsert({
      where: { code: v.code },
      update: {
        description: v.description,
        discountAmount: v.discountAmount,
        minPurchase: v.minPurchase,
        quota: v.quota,
        isActive: v.isActive,
        expiresAt: v.expiresAt,
      },
      create: v,
    });
    seededVouchers.push(voucher);
    console.log(`  Synced voucher: ${v.code} (-Rp ${Number(v.discountAmount).toLocaleString('id-ID')})`);
  }

  // 3. Seed Master User Vouchers for Demo Buyers
  console.log('👤 [Seed Order] Claiming master vouchers for demo buyers (usr_buyer_001, usr_buyer_002)...');
  const demoBuyers = ['usr_buyer_001', 'usr_buyer_002'];
  for (const buyerId of demoBuyers) {
    for (const voucher of seededVouchers) {
      await prisma.userVoucher.upsert({
        where: {
          userId_voucherId: {
            userId: buyerId,
            voucherId: voucher.id,
          },
        },
        update: {
          isUsed: false,
        },
        create: {
          userId: buyerId,
          voucherId: voucher.id,
          isUsed: false,
        },
      });
    }
  }
  console.log('✅ [Seed Order] Master vouchers claimed for demo buyers.');
  console.log('🔒 [Zero-Pollution] Order & Payment tables left completely clean for authentic Midtrans Sandbox testing.');
}

seedOrderMasterData()
  .catch((e) => {
    console.error('❌ [Seed Order] Error seeding order master data:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
