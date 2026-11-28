import { execSync } from 'child_process';
import { resolve } from 'path';

const seeds = [
  'seed-user.ts',
  'seed-user-regions.ts',
  'seed-vendor.ts',
  'seed-product.ts',
  'seed-order.ts',
  'seed-review.ts',
  'seed-blog.ts'
];

// Support CLI argument filtering, e.g.:
// npm run seed -- regions
// npx tsx scripts/seed/run-all.ts vendor product
// npx tsx scripts/seed/run-all.ts --only=user,regions
const rawArgs = process.argv.slice(2);
const filters: string[] = [];

for (const arg of rawArgs) {
  if (arg.startsWith('--only=')) {
    filters.push(...arg.replace('--only=', '').split(',').map(s => s.trim().toLowerCase()));
  } else if (!arg.startsWith('--')) {
    filters.push(arg.toLowerCase());
  }
}

const activeSeeds = filters.length > 0
  ? seeds.filter(s => filters.some(f => s.toLowerCase().includes(f)))
  : seeds;

if (activeSeeds.length === 0) {
  console.error(`⚠️ No seed scripts matched filters: ${filters.join(', ')}`);
  console.log(`Available options: ${seeds.map(s => s.replace('.ts', '').replace('seed-', '')).join(', ')}`);
  process.exit(1);
}

console.log(`🏛️ Starting Larisin Seeding Process (${activeSeeds.length}/${seeds.length} modules selected)...`);
if (filters.length > 0) {
  console.log(`🎯 Target Filters: ${filters.join(', ')}`);
}

const monolithRoot = resolve(import.meta.dirname, '../..');
const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

for (const seed of activeSeeds) {
  const scriptPath = resolve(import.meta.dirname, seed);
  console.log(`\n============================================================`);
  console.log(`>>> Running ${seed} ...`);
  console.log(`============================================================`);
  try {
    execSync(`${cmd} tsx ${scriptPath}`, {
      cwd: monolithRoot,
      stdio: 'inherit',
      env: { ...process.env },
    });
    console.log(`<<< [SUCCESS] Finished ${seed}`);
  } catch (err) {
    console.error(`!!! [FAILED] to run ${seed}`);
    process.exit(1);
  }
}

console.log('\n============================================================');
console.log(`🎉 Seeding process completed successfully (${activeSeeds.length} modules)!`);
console.log('🔒 Master Data Baseline is ready for authentic Midtrans Sandbox testing.');
console.log('============================================================');
