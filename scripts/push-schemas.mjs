import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Dynamic multi-schema Prisma push helper for LOCAL DEVELOPMENT.
 *
 * Improvements (2026 Enterprise Standard):
 * - Auto-discovers every `src/prisma/<module>/schema.prisma` (zero hardcoding for new modules).
 * - Blocks accidental execution when `NODE_ENV === 'production'`.
 * - Relies on `prisma.config.ts` dynamic `<MODULE>_DATABASE_URL` auto-resolution.
 * - Supports `--only=<module>` (e.g. `node scripts/push-schemas.mjs --only=product-catalog`)
 *   and opt-in `--accept-data-loss` (never forces destructive data loss silently).
 * - Exits with non-zero code (1) if any schema push fails so CI/scripts never get a false green.
 */
if ((process.env.NODE_ENV || '').toLowerCase() === 'production') {
  console.error(
    '[push-schemas] Refusing to run `prisma db push` in production. Use versioned migrations (`prisma migrate deploy`) instead.',
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const acceptDataLoss = args.includes('--accept-data-loss');
const onlyArg = args.find((arg) => arg.startsWith('--only='));
const onlyModules = onlyArg
  ? new Set(
      onlyArg
        .slice('--only='.length)
        .split(',')
        .map((m) => m.trim().toLowerCase())
        .filter(Boolean),
    )
  : null;

const monolithDir = resolve(import.meta.dirname, '..');
const prismaRootDir = resolve(monolithDir, 'src/prisma');

const discoveredModules = readdirSync(prismaRootDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((moduleName) => existsSync(resolve(prismaRootDir, moduleName, 'schema.prisma')))
  .filter((moduleName) => !onlyModules || onlyModules.has(moduleName.toLowerCase()))
  .sort();

if (discoveredModules.length === 0) {
  console.error('[push-schemas] No matching Prisma schemas found under src/prisma/.');
  process.exit(1);
}

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const failedModules = [];

for (const moduleName of discoveredModules) {
  const relativeSchemaPath = `src/prisma/${moduleName}/schema.prisma`;
  const prismaArgs = ['prisma', 'db', 'push', `--schema=${relativeSchemaPath}`];
  if (acceptDataLoss) {
    prismaArgs.push('--accept-data-loss');
  }

  console.log(`\n==> Pushing schema: ${relativeSchemaPath}`);
  try {
    execFileSync(npxCmd, prismaArgs, {
      cwd: monolithDir,
      env: process.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    console.log(`✔ Successfully pushed ${relativeSchemaPath}`);
  } catch {
    console.error(`✖ Failed to push ${relativeSchemaPath}`);
    failedModules.push(moduleName);
  }
}

if (failedModules.length > 0) {
  console.error(
    `\n[push-schemas] Completed with ${failedModules.length} failure(s): ${failedModules.join(', ')}`,
  );
  process.exit(1);
}

console.log(`\n✔ All ${discoveredModules.length} Prisma schema(s) synchronized successfully.`);
