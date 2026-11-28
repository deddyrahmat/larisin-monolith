import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client-review';
import type pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  createOptimizedPgPool,
  attachQueryPerformanceLogger,
  closePrismaAndPool,
} from '../../../core/database/index.js';

@Injectable()
export class ReviewPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: pg.Pool;

  constructor() {
    const pool = createOptimizedPgPool({
      moduleName: 'review',
      connectionString: process.env.REVIEW_DATABASE_URL,
      defaultMax: 5,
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
    attachQueryPerformanceLogger(this, { moduleName: 'Review' });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await closePrismaAndPool(this, this.pool, 'Review');
  }
}
