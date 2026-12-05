import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractModuleNameFromSchemaPath,
  extractSchemaPathFromArgv,
  getCandidateDatabaseEnvKeys,
  parseDotEnvContent,
  resolvePrismaCliDatasource,
} from './prisma-config.resolver.js';

void describe('Prisma 7 Dynamic CLI Datasource Resolver', () => {
  void it('parses .env files with quotes, query strings, comments, CRLF, and export prefixes', () => {
    const parsed = parseDotEnvContent([
      '# Comment line',
      'PRODUCT_DATABASE_URL="postgresql://user:pass@localhost:5433/larisin_products?schema=public"',
      "export AFFILIATE_DATABASE_URL='postgresql://user:pass@localhost:5433/larisin_affiliates?schema=public'",
      'USER_DATABASE_URL=postgresql://user:pass@localhost:5433/larisin_users # inline note',
    ].join('\r\n'));

    assert.equal(
      parsed.PRODUCT_DATABASE_URL,
      'postgresql://user:pass@localhost:5433/larisin_products?schema=public',
    );
    assert.equal(
      parsed.AFFILIATE_DATABASE_URL,
      'postgresql://user:pass@localhost:5433/larisin_affiliates?schema=public',
    );
    assert.equal(
      parsed.USER_DATABASE_URL,
      'postgresql://user:pass@localhost:5433/larisin_users',
    );
  });

  void it('extracts schema path and module name on both Unix and Windows paths', () => {
    assert.equal(
      extractSchemaPathFromArgv(['node', 'prisma', 'db', 'push', '--schema=src/prisma/product-catalog/schema.prisma']),
      'src/prisma/product-catalog/schema.prisma',
    );
    assert.equal(
      extractSchemaPathFromArgv(['node', 'prisma', 'migrate', 'deploy', '--schema', 'src\\prisma\\affiliate\\schema.prisma']),
      'src\\prisma\\affiliate\\schema.prisma',
    );

    assert.equal(
      extractModuleNameFromSchemaPath('src/prisma/product-catalog/schema.prisma'),
      'product-catalog',
    );
    assert.equal(
      extractModuleNameFromSchemaPath('C:\\proj\\larisin\\src\\prisma\\affiliate\\schema.prisma'),
      'affiliate',
    );
  });

  void it('resolves alias and future-proof convention keys cleanly', () => {
    assert.deepEqual(getCandidateDatabaseEnvKeys('product-catalog'), [
      'PRODUCT_DATABASE_URL',
      'PRODUCT_CATALOG_DATABASE_URL',
    ]);
    assert.deepEqual(getCandidateDatabaseEnvKeys('affiliate'), ['AFFILIATE_DATABASE_URL']);
    assert.deepEqual(getCandidateDatabaseEnvKeys('flash-sale'), [
      'FLASH_SALE_DATABASE_URL',
      'FLASH_DATABASE_URL',
    ]);
  });

  void it('prefers explicit PRISMA_DB_URL > process.env module URL > .env file fallback', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'prisma-cfg-test-'));
    const dotEnvPath = join(tempDir, '.env');
    writeFileSync(
      dotEnvPath,
      [
        'PRODUCT_DATABASE_URL="postgresql://file@localhost:5433/larisin_products"',
        'AFFILIATE_DATABASE_URL="postgresql://file@localhost:5433/larisin_affiliates"',
      ].join('\n'),
      'utf8',
    );

    try {
      // 1. Explicit PRISMA_DB_URL always wins
      const explicitRes = resolvePrismaCliDatasource({
        argv: ['node', 'prisma', 'db', 'push', '--schema=src/prisma/product-catalog/schema.prisma'],
        env: {
          PRISMA_DB_URL: 'postgresql://override@prod:5432/custom',
          PRODUCT_DATABASE_URL: 'postgresql://proc@prod:5432/prod',
        },
        dotEnvPath,
      });
      assert.equal(explicitRes.url, 'postgresql://override@prod:5432/custom');
      assert.equal(explicitRes.sourceKey, 'PRISMA_DB_URL');

      // 2. process.env wins over .env file (12-Factor production standard)
      const procRes = resolvePrismaCliDatasource({
        argv: ['node', 'prisma', 'migrate', 'deploy', '--schema=src/prisma/product-catalog/schema.prisma'],
        env: {
          PRODUCT_DATABASE_URL: 'postgresql://proc@prod:5432/larisin_products',
        },
        dotEnvPath,
      });
      assert.equal(procRes.url, 'postgresql://proc@prod:5432/larisin_products');
      assert.equal(procRes.sourceKey, 'PRODUCT_DATABASE_URL');

      // 3. Auto-fallback to .env file in local dev (zero manual PRISMA_DB_URL needed)
      const fileProductRes = resolvePrismaCliDatasource({
        argv: ['node', 'prisma', 'db', 'push', '--schema=src/prisma/product-catalog/schema.prisma'],
        env: {},
        dotEnvPath,
      });
      assert.equal(fileProductRes.url, 'postgresql://file@localhost:5433/larisin_products');
      assert.equal(fileProductRes.sourceKey, 'PRODUCT_DATABASE_URL');

      // 4. Future module (affiliate) works automatically with zero config edits
      const fileAffiliateRes = resolvePrismaCliDatasource({
        argv: ['node', 'prisma', 'db', 'push', '--schema=src/prisma/affiliate/schema.prisma'],
        env: {},
        dotEnvPath,
      });
      assert.equal(fileAffiliateRes.url, 'postgresql://file@localhost:5433/larisin_affiliates');
      assert.equal(fileAffiliateRes.sourceKey, 'AFFILIATE_DATABASE_URL');

      // 5. Missing .env (e.g. Docker build stage running prisma generate) returns undefined cleanly
      const missingRes = resolvePrismaCliDatasource({
        argv: ['node', 'prisma', 'generate', '--schema=src/prisma/product-catalog/schema.prisma'],
        env: {},
        dotEnvPath: join(tempDir, 'non-existent.env'),
      });
      assert.equal(missingRes.url, undefined);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
