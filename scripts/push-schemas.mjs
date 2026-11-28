import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Parse .env manually
const envPath = resolve(import.meta.dirname, '../.env');
const envContent = readFileSync(envPath, 'utf8');
const env = {};
envContent.split('\n').forEach(line => {
  const match = line.match(/^([A-Z_]+)="?(.+?)"?$/);
  if (match) {
    env[match[1]] = match[2];
  }
});

const schemas = [
  { path: 'src/prisma/user/schema.prisma', envVar: 'USER_DATABASE_URL' },
  { path: 'src/prisma/vendor/schema.prisma', envVar: 'VENDOR_DATABASE_URL' },
  { path: 'src/prisma/product-catalog/schema.prisma', envVar: 'PRODUCT_DATABASE_URL' },
  { path: 'src/prisma/order/schema.prisma', envVar: 'ORDER_DATABASE_URL' },
  { path: 'src/prisma/payment/schema.prisma', envVar: 'PAYMENT_DATABASE_URL' },
  { path: 'src/prisma/notification/schema.prisma', envVar: 'NOTIFICATION_DATABASE_URL' },
  { path: 'src/prisma/blog/schema.prisma', envVar: 'BLOG_DATABASE_URL' },
  { path: 'src/prisma/review/schema.prisma', envVar: 'REVIEW_DATABASE_URL' },
  { path: 'src/prisma/chat/schema.prisma', envVar: 'CHAT_DATABASE_URL' },
];

for (const schema of schemas) {
  console.log(`Pushing schema: ${schema.path} using ${schema.envVar}`);
  const url = env[schema.envVar];
  if (!url) {
    console.warn(`URL for ${schema.envVar} not found in .env`);
    continue;
  }
  try {
    const monolithDir = resolve(import.meta.dirname, '..');
    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    execSync(`${cmd} prisma db push --schema=${schema.path} --accept-data-loss`, {
      cwd: monolithDir,
      env: { ...process.env, PRISMA_DB_URL: url },
      stdio: 'inherit'
    });
    console.log(`Successfully pushed ${schema.path}\n`);
  } catch (err) {
    console.error(`Failed to push ${schema.path}`);
  }
}
