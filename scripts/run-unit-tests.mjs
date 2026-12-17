import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * Modular unit test runner for larisin-monolith (Node.js native `node:test` via `tsx`).
 *
 * Usage:
 * - `npm run test:unit`                         -> auto-discovers all `*.spec.ts` under `src/`
 * - `npm run test:unit -- --domain`             -> runs only pure domain policy specs (`domain/*.policy.spec.ts`)
 * - `npm run test:unit -- --only=order,auth`    -> runs specs in matching module(s)
 * - `npm run test:unit -- path/to/file.spec.ts` -> runs explicit spec file(s)
 */
const monolithDir = resolve(import.meta.dirname, '..');
const srcDir = resolve(monolithDir, 'src');
const tsxCli = resolve(monolithDir, 'node_modules/tsx/dist/cli.mjs');

if (!existsSync(tsxCli)) {
  console.error('[test:unit] tsx is not installed. Run `npm install --legacy-peer-deps` first.');
  process.exit(1);
}

const args = process.argv.slice(2);
const domainOnly = args.includes('--domain');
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

const explicitFiles = args.filter((arg) => !arg.startsWith('--'));

function collectSpecs(dir, suffix, results = []) {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      collectSpecs(fullPath, suffix, results);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      results.push(relative(monolithDir, fullPath).replace(/\\/g, '/'));
    }
  }
  return results;
}

let targetFiles;

if (explicitFiles.length > 0) {
  targetFiles = explicitFiles.map((f) => f.replace(/\\/g, '/'));
} else {
  const suffix = domainOnly ? '.policy.spec.ts' : '.spec.ts';
  targetFiles = collectSpecs(srcDir, suffix)
    .filter((relPath) => !domainOnly || relPath.includes('/domain/'))
    .filter((relPath) => {
      if (!onlyModules) return true;
      const segments = relPath.toLowerCase().split('/');
      return segments.some((seg) => onlyModules.has(seg));
    })
    .sort();
}

if (targetFiles.length === 0) {
  console.error('[test:unit] No matching test files found.');
  process.exit(1);
}

console.log(`[test:unit] Running ${targetFiles.length} test file(s):`);
for (const file of targetFiles) {
  console.log(`  - ${file}`);
}

const result = spawnSync(process.execPath, [tsxCli, '--test', ...targetFiles], {
  cwd: monolithDir,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
