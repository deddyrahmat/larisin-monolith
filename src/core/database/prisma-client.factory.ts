import type pg from 'pg';

export interface PrismaLoggingOptions {
  moduleName: string;
  slowQueryThresholdMs?: number;
}

/**
 * Attaches a performance listener to Prisma query events.
 * Identifies and logs slow queries (> threshold, default 150ms) to assist
 * local debugging and pinpoint missing indices or N+1 query patterns.
 */
export function attachQueryPerformanceLogger(
  prismaClient: any,
  options: PrismaLoggingOptions,
): void {
  const isDebug = process.env.DEBUG_QUERIES === 'true';
  const isDev = process.env.NODE_ENV !== 'production';
  const threshold = Number(
    process.env.DB_SLOW_QUERY_THRESHOLD_MS ||
      options.slowQueryThresholdMs ||
      200,
  );

  if (typeof prismaClient.$on === 'function') {
    prismaClient.$on('query' as never, (e: any) => {
      const duration = Number(e.duration ?? 0);

      if (duration >= threshold) {
        console.warn(
          `\x1b[33m[SLOW QUERY - ${options.moduleName}]\x1b[0m \x1b[31m${duration}ms\x1b[0m ` +
            `Target: ${e.target || 'postgres'}\n` +
            `Query: ${e.query}\n` +
            `Params: ${e.params || '[]'}`,
        );
      } else if (isDebug && isDev) {
        console.log(
          `\x1b[36m[QUERY - ${options.moduleName}]\x1b[0m \x1b[32m${duration}ms\x1b[0m: ${e.query}`,
        );
      }
    });
  }
}

/**
 * Safely terminates both the Prisma engine and the underlying PostgreSQL pool.
 * Prevents dangling TCP sockets and connection leaks during container shutdown or reload.
 */
export async function closePrismaAndPool(
  prismaClient: any,
  pool?: pg.Pool,
  moduleName = 'Unknown',
): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (prismaClient && typeof prismaClient.$disconnect === 'function') {
    tasks.push(
      prismaClient.$disconnect().catch((err: any) => {
        console.error(
          `[Prisma:${moduleName}] Error disconnecting Prisma client: ${err?.message || err}`,
        );
      }),
    );
  }

  if (pool && typeof pool.end === 'function') {
    tasks.push(
      pool.end().catch((err: any) => {
        console.error(
          `[DatabasePool:${moduleName}] Error closing pg pool: ${err?.message || err}`,
        );
      }),
    );
  }

  await Promise.allSettled(tasks);
}
