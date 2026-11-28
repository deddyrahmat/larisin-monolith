import { PrismaClient } from '@prisma/client-user';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const connectionString =
  process.env.USER_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_users?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

export async function seedRegions() {
  console.log('🚀 [Seed Regions] Starting offline deterministic Indonesian regions seeding...');

  const fixturePath = resolve(import.meta.dirname, 'fixtures/indonesia-regions.json');
  const rawData = readFileSync(fixturePath, 'utf8');
  const data = JSON.parse(rawData);

  // 1. Provinces
  console.log(`📍 Seeding ${data.provinces.length} provinces...`);
  for (const p of data.provinces) {
    await prisma.regionProvince.upsert({
      where: { code: p.code },
      update: { name: p.name },
      create: { code: p.code, name: p.name },
    });
  }

  // 2. Regencies
  console.log(`🏙️ Seeding ${data.regencies.length} regencies / cities...`);
  for (const r of data.regencies) {
    await prisma.regionRegency.upsert({
      where: { code: r.code },
      update: {
        name: r.name,
        provinceCode: r.provinceCode,
        shippingGatewayCityId: r.shippingGatewayCityId || null,
      },
      create: {
        code: r.code,
        name: r.name,
        provinceCode: r.provinceCode,
        shippingGatewayCityId: r.shippingGatewayCityId || null,
      },
    });
  }

  // 3. Districts
  console.log(`🏘️ Seeding ${data.districts.length} districts...`);
  for (const d of data.districts) {
    await prisma.regionDistrict.upsert({
      where: { code: d.code },
      update: { name: d.name, regencyCode: d.regencyCode },
      create: { code: d.code, name: d.name, regencyCode: d.regencyCode },
    });
  }

  // 4. Villages
  console.log(`🏡 Seeding ${data.villages.length} villages...`);
  for (const v of data.villages) {
    await prisma.regionVillage.upsert({
      where: { code: v.code },
      update: {
        name: v.name,
        districtCode: v.districtCode,
        postalCode: v.postalCode || null,
      },
      create: {
        code: v.code,
        name: v.name,
        districtCode: v.districtCode,
        postalCode: v.postalCode || null,
      },
    });
  }

  console.log('✅ [Seed Regions] All Indonesian regions seeded successfully (100% offline & fast)!');
}

seedRegions()
  .catch((error) => {
    console.error('❌ [Seed Regions] Error seeding regions:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
