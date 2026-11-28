import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { resolve, join } from 'path';

const monolithPath = resolve(process.cwd());
const microservicePath = resolve(monolithPath, '../microservice-larisin');

const modules = [
  { name: 'user', service: 'user-service', urlVar: 'USER_DATABASE_URL', seedFile: 'seed-dev.ts' },
  { name: 'user-regions', service: 'user-service', urlVar: 'USER_DATABASE_URL', seedFile: 'seed-regions.ts', srcPath: 'scripts/seed-regions.ts' },
  { name: 'vendor', service: 'vendor-service', urlVar: 'VENDOR_DATABASE_URL', seedFile: 'seed-dev.ts' },
  { name: 'product', service: 'product-catalog-service', urlVar: 'PRODUCT_DATABASE_URL', seedFile: 'seed-dev.ts' },
  { name: 'order', service: 'order-service', urlVar: 'ORDER_DATABASE_URL', seedFile: 'seed-vouchers.ts' },
  { name: 'blog', service: 'blog-service', urlVar: 'BLOG_DATABASE_URL', seedFile: 'seed-dev.ts' },
  { name: 'review', service: 'review-service', urlVar: 'REVIEW_DATABASE_URL', seedFile: 'seed-dev.ts' },
];

for (const mod of modules) {
  const src = mod.srcPath 
    ? join(microservicePath, mod.service, mod.srcPath) 
    : join(microservicePath, mod.service, 'prisma', mod.seedFile);
    
  if (existsSync(src)) {
    console.log(`Processing ${src}...`);
    let content = readFileSync(src, 'utf8');
    
    // Replace imports
    content = content.replace(/'@prisma\/client'/g, `'@prisma/client-${mod.name === 'product' ? 'product-catalog' : mod.name}'`);
    
    // Replace DB URL Env var
    content = content.replace(/process\.env\.DATABASE_URL/g, `process.env.${mod.urlVar}`);
    
    const destName = `seed-${mod.name}.ts`;
    const dest = join(monolithPath, 'scripts', 'seed', destName);
    
    writeFileSync(dest, content);
    console.log(`Saved to ${dest}`);
  } else {
    console.warn(`File not found: ${src}`);
  }
}

const runnerContent = `
import { execSync } from 'child_process';
import { resolve } from 'path';

const seeds = [
  'seed-user.ts',
  'seed-user-regions.ts',
  'seed-vendor.ts',
  'seed-product.ts',
  'seed-order.ts',
  'seed-blog.ts',
  'seed-review.ts'
];

console.log('Starting Larisin Monolith Seeding Process...');

for (const seed of seeds) {
  const scriptPath = resolve(__dirname, seed);
  console.log(\`\\n\\n>>> Running \${seed} ...\`);
  try {
    execSync(\`npx tsx \${scriptPath}\`, { stdio: 'inherit' });
    console.log(\`<<< Finished \${seed}\`);
  } catch (err) {
    console.error(\`!!! Failed to run \${seed}\`);
    process.exit(1);
  }
}
console.log('\\nAll modules seeded successfully.');
`;

writeFileSync(join(monolithPath, 'scripts', 'seed', 'run-all.ts'), runnerContent);
console.log('Generated runner script.');
