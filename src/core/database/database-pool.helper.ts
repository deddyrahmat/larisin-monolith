import pg from 'pg';

export interface PoolConfigOptions {
  moduleName: string;
  connectionString?: string;
  defaultMax?: number;
  defaultMin?: number;
}

export interface PoolConfigResult {
  pool: pg.Pool;
  max: number;
}

/**
 * Creates an optimized PostgreSQL connection pool with intelligent defaults
 * suitable for both resource-constrained environments (GCP Free Tier / Local)
 * and high-traffic production deployments with asymmetric pooling.
 */
export function createOptimizedPgPool(options: PoolConfigOptions): pg.Pool {
  const { moduleName, connectionString, defaultMax, defaultMin } = options;

  // Environment-driven asymmetric pooling:
  // 1. DB_POOL_MAX_<MODULE> (e.g. DB_POOL_MAX_PRODUCT_CATALOG)
  // 2. DB_POOL_MAX_DEFAULT
  // 3. defaultMax passed per module
  // 4. Default: 2 for safe multi-database modular monolith
  const normalizedKey = moduleName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_');

  const envModuleMax = process.env[`DB_POOL_MAX_${normalizedKey}`];
  const envDefaultMax = process.env.DB_POOL_MAX_DEFAULT;

  const max = Number(
    envModuleMax || envDefaultMax || defaultMax || 2,
  );

  // Pool Warm Standby Connections (Eliminates ~200ms cold-start TCP/TLS handshake latency):
  const envModuleMin = process.env[`DB_POOL_MIN_${normalizedKey}`];
  const envDefaultMin = process.env.DB_POOL_MIN_DEFAULT;
  const min = Math.min(
    max,
    Number(envModuleMin ?? envDefaultMin ?? defaultMin ?? 1),
  );

  const idleTimeoutMillis = Number(
    process.env.DB_POOL_IDLE_TIMEOUT_MS || 30000,
  );
  const connectionTimeoutMillis = Number(
    process.env.DB_POOL_CONNECTION_TIMEOUT_MS || 5000,
  );

  const pool = new pg.Pool({
    connectionString,
    max,
    min,
    idleTimeoutMillis,
    connectionTimeoutMillis,
  });

  pool.on('error', (err) => {
    // Prevent unhandled errors from crashing the Node.js process
    console.error(
      `[DatabasePool:${moduleName}] Unexpected error on idle client: ${err.message}`,
    );
  });

  return pool;
}
