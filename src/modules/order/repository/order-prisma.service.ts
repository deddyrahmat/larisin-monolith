import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client-order';
import type pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createOptimizedPgPool,
  attachQueryPerformanceLogger,
  closePrismaAndPool,
} from '../../../core/database/index.js';

@Injectable()
export class OrderPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: pg.Pool;

  constructor() {
    const pool = createOptimizedPgPool({
      moduleName: 'order',
      connectionString: process.env.ORDER_DATABASE_URL,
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
    attachQueryPerformanceLogger(this, { moduleName: 'Order' });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await closePrismaAndPool(this, this.pool, 'Order');
  }
}
