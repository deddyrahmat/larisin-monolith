import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client-vendor';
import type pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createOptimizedPgPool,
  attachQueryPerformanceLogger,
  closePrismaAndPool,
} from '../../../core/database/index.js';

@Injectable()
export class VendorPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: pg.Pool;

  constructor() {
    const pool = createOptimizedPgPool({
      moduleName: 'vendor',
      connectionString: process.env.VENDOR_DATABASE_URL,
      defaultMax: 3,
    });
    const adapter = new PrismaPg(pool);
    super({
      adapter,
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ],
    });
    this.pool = pool;
    attachQueryPerformanceLogger(this, { moduleName: 'Vendor' });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await closePrismaAndPool(this, this.pool, 'Vendor');
  }
}
