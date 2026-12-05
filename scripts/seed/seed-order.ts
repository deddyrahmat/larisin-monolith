import {
  PrismaClient,
  VoucherDiscountType,
  VoucherScopeType,
  VoucherVisibility,
} from '@prisma/client-order';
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
    name: 'Promo Gadget Hemat Rp 50rb',
    code: 'GADGETON50K',
    description: 'Potongan Rp 50.000 khusus kategori Elektronik & Gadget minimal belanja Rp 1.000.000.',
    discountType: VoucherDiscountType.FIXED_AMOUNT,
    discountAmount: new Decimal(50000),
    discountPercent: null,
    maxDiscountAmount: null,
    minPurchase: new Decimal(1000000),
    quota: 1000,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.CATEGORY,
    targetCategoryIds: ['cat_electronics'],
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Spesial Elektronik Rp 100rb',
    code: 'PROMO100K',
    description: 'Diskon spesial Rp 100.000 khusus kategori Elektronik & Gadget minimal belanja Rp 2.000.000.',
    discountType: VoucherDiscountType.FIXED_AMOUNT,
    discountAmount: new Decimal(100000),
    discountPercent: null,
    maxDiscountAmount: null,
    minPurchase: new Decimal(2000000),
    quota: 500,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.CATEGORY,
    targetCategoryIds: ['cat_electronics'],
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Subsidi Belanja Setara Ongkir',
    code: 'ONGKIRFREE',
    description: 'Subsidi potongan belanja Rp 20.000 berlaku untuk semua produk minimal belanja Rp 150.000.',
    discountType: VoucherDiscountType.FIXED_AMOUNT,
    discountAmount: new Decimal(20000),
    discountPercent: null,
    maxDiscountAmount: null,
    minPurchase: new Decimal(150000),
    quota: 2000,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.ALL_PRODUCTS,
    targetCategoryIds: [] as string[],
    isActive: true,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Festival Super Deal 2026',
    code: 'SUPERDEAL2026',
    description: 'Promo Festival 2026! Potongan ekstra Rp 150.000 untuk semua produk minimal belanja Rp 3.000.000.',
    discountType: VoucherDiscountType.FIXED_AMOUNT,
    discountAmount: new Decimal(150000),
    discountPercent: null,
    maxDiscountAmount: null,
    minPurchase: new Decimal(3000000),
    quota: 300,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.ALL_PRODUCTS,
    targetCategoryIds: [] as string[],
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Flash Diskon 15% Semua Produk',
    code: 'FLASH15PCT',
    description: 'Diskon 15% hingga Rp 75.000 berlaku untuk semua produk minimal belanja Rp 250.000.',
    discountType: VoucherDiscountType.PERCENTAGE,
    discountAmount: new Decimal(0),
    discountPercent: 15,
    maxDiscountAmount: new Decimal(75000),
    minPurchase: new Decimal(250000),
    quota: 500,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.ALL_PRODUCTS,
    targetCategoryIds: [] as string[],
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Diskon 20% Khusus Audio',
    code: 'AUDIO20PCT',
    description: 'Diskon 20% hingga Rp 100.000 khusus kategori Audio & Earphone minimal belanja Rp 300.000.',
    discountType: VoucherDiscountType.PERCENTAGE,
    discountAmount: new Decimal(0),
    discountPercent: 20,
    maxDiscountAmount: new Decimal(100000),
    minPurchase: new Decimal(300000),
    quota: 300,
    visibility: VoucherVisibility.PUBLIC,
    scopeType: VoucherScopeType.CATEGORY,
    targetCategoryIds: ['cat_sub_audio'],
    isActive: true,
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
  {
    name: 'Kode Eksklusif Member VIP',
    code: 'VIPEXTRA50K',
    description: 'Voucher kode rahasia VIP! Potongan Rp 50.000 untuk semua produk minimal belanja Rp 500.000.',
    discountType: VoucherDiscountType.FIXED_AMOUNT,
    discountAmount: new Decimal(50000),
    discountPercent: null,
    maxDiscountAmount: null,
    minPurchase: new Decimal(500000),
    quota: 100,
    visibility: VoucherVisibility.PRIVATE,
    scopeType: VoucherScopeType.ALL_PRODUCTS,
    targetCategoryIds: [] as string[],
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
      commissionRate: 2.0,
      minWithdrawal: new Decimal(100000),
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
  console.log('✅ [Seed Order] Global Platform Settings configured.');

  // 2. Seed Official Platform Vouchers (Fixed, Percentage, Category-Scoped & Private)
  console.log('🎟️ [Seed Order] Seeding official promo vouchers...');
  const seededVouchers = [];
  for (const v of OFFICIAL_VOUCHERS) {
    const voucher = await prisma.voucher.upsert({
      where: { code: v.code },
      update: {
        name: v.name,
        description: v.description,
        discountType: v.discountType,
        discountAmount: v.discountAmount,
        discountPercent: v.discountPercent,
        maxDiscountAmount: v.maxDiscountAmount,
        minPurchase: v.minPurchase,
        quota: v.quota,
        visibility: v.visibility,
        scopeType: v.scopeType,
        targetCategoryIds: v.targetCategoryIds,
        isActive: v.isActive,
        expiresAt: v.expiresAt,
        endedAt: null,
        deletedAt: null,
      },
      create: {
        ...v,
        createdByName: 'System Seed',
        updatedByName: 'System Seed',
      },
    });
    seededVouchers.push(voucher);
    const label =
      v.discountType === VoucherDiscountType.PERCENTAGE
        ? `${v.discountPercent}% (maks Rp ${Number(v.maxDiscountAmount || 0).toLocaleString('id-ID')})`
        : `-Rp ${Number(v.discountAmount).toLocaleString('id-ID')}`;
    console.log(`  Synced voucher: ${v.code} [${v.visibility}/${v.scopeType}] (${label})`);
  }

  // 3. Seed Master User Vouchers for Demo Buyers (PUBLIC vouchers only; VIPEXTRA50K left unclaimed for manual claim-by-code QA!)
  console.log('👤 [Seed Order] Claiming PUBLIC master vouchers for demo buyers (usr_buyer_001, usr_buyer_002)...');
  const demoBuyers = ['usr_buyer_001', 'usr_buyer_002'];
  const publicSeededVouchers = seededVouchers.filter(
    (v) => v.visibility === VoucherVisibility.PUBLIC,
  );
  for (const buyerId of demoBuyers) {
    for (const voucher of publicSeededVouchers) {
      await prisma.userVoucher.upsert({
        where: {
          userId_voucherId: {
            userId: buyerId,
            voucherId: voucher.id,
          },
        },
        update: {
          isUsed: false,
          usedAt: null,
        },
        create: {
          userId: buyerId,
          voucherId: voucher.id,
          isUsed: false,
        },
      });
    }
  }

  // 4. Sync authoritative claimedCount & usedCount for every seeded voucher
  for (const voucher of seededVouchers) {
    const [claimedCount, usedCount] = await Promise.all([
      prisma.userVoucher.count({ where: { voucherId: voucher.id } }),
      prisma.userVoucher.count({ where: { voucherId: voucher.id, isUsed: true } }),
    ]);
    await prisma.voucher.update({
      where: { id: voucher.id },
      data: { claimedCount, usedCount },
    });
  }

  console.log('✅ [Seed Order] Master vouchers claimed & counters synchronized.');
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
