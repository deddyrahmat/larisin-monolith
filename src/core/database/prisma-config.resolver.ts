import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Explicit env-var overrides for modules whose Prisma directory name
 * differs from the standard `<MODULE_UPPER_SNAKE>_DATABASE_URL` convention.
 *
 * New modules following standard naming (e.g. `src/prisma/affiliate/schema.prisma`
 * -> `AFFILIATE_DATABASE_URL`, `src/prisma/logistics/schema.prisma` -> `LOGISTICS_DATABASE_URL`)
 * are resolved automatically without editing this map.
 */
export const PRISMA_SCHEMA_ENV_ALIASES: Readonly<Record<string, string>> = {
  'product-catalog': 'PRODUCT_DATABASE_URL',
};

/**
 * Parses a `.env` file content into a key-value map.
 * Supports LF/CRLF, comments, optional `export ` prefix, quoted values, and `=` inside values.
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const line = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      // Strip inline comment only for unquoted values
      const commentIdx = value.indexOf(' #');
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    result[key] = value;
  }

  return result;
}

/**
 * Extracts the `--schema` argument from CLI `process.argv` (supports `--schema=path` and `--schema path`).
 */
export function extractSchemaPathFromArgv(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--schema=')) {
      const value = arg.slice('--schema='.length).trim();
      if (value) return value;
    } else if (arg === '--schema' && i + 1 < argv.length) {
      const value = argv[i + 1]?.trim();
      if (value) return value;
    }
  }
  return undefined;
}

/**
 * Extracts the domain module folder name from a Prisma schema path.
 * Examples:
 * - `src/prisma/product-catalog/schema.prisma` -> `product-catalog`
 * - `src\prisma\affiliate\schema.prisma` -> `affiliate`
 */
export function extractModuleNameFromSchemaPath(schemaPath: string): string | undefined {
  const normalized = schemaPath.replace(/\\/g, '/').replace(/^["']|["']$/g, '').trim();
  const prismaDirMatch = normalized.match(/(?:^|\/)src\/prisma\/([^/]+)\/[^/]+\.prisma$/i);
  if (prismaDirMatch?.[1]) {
    return prismaDirMatch[1].toLowerCase();
  }

  const genericParentMatch = normalized.match(/(?:^|\/)([^/]+)\/schema\.prisma$/i);
  if (genericParentMatch?.[1] && genericParentMatch[1].toLowerCase() !== 'prisma') {
    return genericParentMatch[1].toLowerCase();
  }

  return undefined;
}

/**
 * Returns candidate environment variable names in priority order for a Prisma module folder.
 */
export function getCandidateDatabaseEnvKeys(moduleName: string): string[] {
  const normalized = moduleName.trim().toLowerCase();
  if (!normalized) return [];

  const keys: string[] = [];

  const alias = PRISMA_SCHEMA_ENV_ALIASES[normalized];
  if (alias) {
    keys.push(alias);
  }

  const snakeUpper = normalized.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();
  if (snakeUpper) {
    const canonical = `${snakeUpper}_DATABASE_URL`;
    if (!keys.includes(canonical)) {
      keys.push(canonical);
    }
  }

  if (normalized.includes('-')) {
    const firstToken = normalized.split('-')[0]?.toUpperCase();
    if (firstToken) {
      const shortKey = `${firstToken}_DATABASE_URL`;
      if (!keys.includes(shortKey)) {
        keys.push(shortKey);
      }
    }
  }

  return keys;
}

export interface ResolvePrismaDatasourceOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  dotEnvPath?: string;
}

export interface ResolvedPrismaDatasource {
  url: string | undefined;
  sourceKey: string | undefined;
  moduleName: string | undefined;
}

/**
 * Dynamically resolves the database URL for Prisma 7 CLI commands across all monolith modules.
 *
 * Resolution priority (12-Factor / Production safe):
 * 1. Explicit `PRISMA_DB_URL` from `process.env` (CI/CD override & backward compatibility)
 * 2. Module env var derived from `--schema=...` read from `process.env` first, then `.env` fallback
 * 3. `PRISMA_DB_URL` from `.env` (if present)
 * 4. Generic `DATABASE_URL` from `process.env` or `.env`
 */
export function resolvePrismaCliDatasource(
  options: ResolvePrismaDatasourceOptions = {},
): ResolvedPrismaDatasource {
  const argv = options.argv ?? process.argv;
  const env = options.env ?? process.env;
  const dotEnvPath = options.dotEnvPath ?? resolve(process.cwd(), '.env');

  // Priority 1: Explicit runtime/CI override always wins
  const explicitProcessUrl = env.PRISMA_DB_URL?.trim();
  if (explicitProcessUrl) {
    return {
      url: explicitProcessUrl,
      sourceKey: 'PRISMA_DB_URL',
      moduleName: undefined,
    };
  }

  // Lazy load local .env only when needed (container/production may not have a .env file)
  let cachedDotEnv: Record<string, string> | null = null;
  const readEnvWithFallback = (key: string): string | undefined => {
    const fromProcess = env[key]?.trim();
    if (fromProcess) return fromProcess;

    if (cachedDotEnv === null) {
      cachedDotEnv = existsSync(dotEnvPath)
        ? parseDotEnvContent(readFileSync(dotEnvPath, 'utf8'))
        : {};
    }
    const fromFile = cachedDotEnv[key]?.trim();
    return fromFile || undefined;
  };

  // Priority 2: Auto-detect module from `--schema` CLI flag
  const schemaPath = extractSchemaPathFromArgv(argv);
  const moduleName = schemaPath ? extractModuleNameFromSchemaPath(schemaPath) : undefined;

  if (moduleName) {
    const candidateKeys = getCandidateDatabaseEnvKeys(moduleName);
    for (const key of candidateKeys) {
      const value = readEnvWithFallback(key);
      if (value) {
        return { url: value, sourceKey: key, moduleName };
      }
    }
  }

  // Priority 3: PRISMA_DB_URL in .env
  const fileExplicitUrl = readEnvWithFallback('PRISMA_DB_URL');
  if (fileExplicitUrl) {
    return { url: fileExplicitUrl, sourceKey: 'PRISMA_DB_URL', moduleName };
  }

  // Priority 4: Generic DATABASE_URL fallback
  const fallbackUrl = readEnvWithFallback('DATABASE_URL');
  if (fallbackUrl) {
    return { url: fallbackUrl, sourceKey: 'DATABASE_URL', moduleName };
  }

  return { url: undefined, sourceKey: undefined, moduleName };
}
