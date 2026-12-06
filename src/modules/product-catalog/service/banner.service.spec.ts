import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BannerQueryDto } from '../dto/banner.dto.js';
import { BannersService } from './banner.service.js';

function createService(rows: unknown[] = []) {
  const calls: { findMany: Record<string, unknown>[]; count: Record<string, unknown>[] } = {
    findMany: [],
    count: [],
  };
  const prisma = {
    banner: {
      findMany: async (args: Record<string, unknown>) => {
        calls.findMany.push(args);
        return rows;
      },
      count: async (args: Record<string, unknown>) => {
        calls.count.push(args);
        return rows.length;
      },
    },
  };
  return { service: new BannersService(prisma as never), calls };
}

const activeBanner = { id: 'active', status: 'ACTIVE' };

function getVisibilityOr(where: unknown) {
  return (where as {
    OR: Array<{
      status: string;
      startDate?: { lte: Date };
      endDate?: { gte: Date };
    }>;
  }).OR;
}

void describe('BannersService public visibility', () => {
  void it('uses the public visibility filter for default and all status queries', async () => {
    const { service, calls } = createService([activeBanner]);

    await service.getActiveBanners();
    const defaultVisibility = getVisibilityOr(calls.findMany[0].where);
    assert.equal(defaultVisibility[0].status, 'ACTIVE');
    assert.equal(defaultVisibility[1].status, 'SCHEDULED');
    assert.ok(defaultVisibility[1].startDate?.lte instanceof Date);
    assert.ok(defaultVisibility[1].endDate?.gte instanceof Date);

    const paginated = createService([activeBanner]);
    await paginated.service.getActiveBanners({ status: 'all', page: 1, limit: 10 });
    const visibility = getVisibilityOr(paginated.calls.findMany[0].where);
    assert.equal(visibility[0].status, 'ACTIVE');
    assert.equal(visibility[1].status, 'SCHEDULED');
    assert.ok(visibility[1].startDate?.lte instanceof Date);
    assert.ok(visibility[1].endDate?.gte instanceof Date);
  });

  void it('restricts explicit ACTIVE and SCHEDULED filters and fails closed on INACTIVE', async () => {
    const active = createService([activeBanner]);
    await active.service.getActiveBanners({ status: 'ACTIVE', page: 1 });
    assert.deepEqual(active.calls.findMany[0].where, { status: 'ACTIVE' });
    assert.deepEqual(active.calls.findMany[0].orderBy, [
      { sequence: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);

    const scheduled = createService([]);
    await scheduled.service.getActiveBanners({ status: 'SCHEDULED', page: 1 });
    const scheduledWhere = scheduled.calls.findMany[0].where as {
      status: string;
      startDate: { lte: Date };
      endDate: { gte: Date };
    };
    assert.equal(scheduledWhere.status, 'SCHEDULED');
    assert.ok(scheduledWhere.startDate.lte instanceof Date);
    assert.ok(scheduledWhere.endDate.gte instanceof Date);

    const invalid = createService([]);
    await invalid.service.getActiveBanners({ status: 'INACTIVE' as never, page: 1 });
    const invalidWhere = invalid.calls.findMany[0].where as Record<string, unknown>;
    const visibility = getVisibilityOr(invalidWhere);
    assert.equal(visibility[0].status, 'ACTIVE');
    assert.equal(visibility[1].status, 'SCHEDULED');
    assert.equal(invalidWhere.status, undefined);
  });

  void it('rechecks scheduled visibility when serving warm cache', async () => {
    const originalNow = Date.now;
    let nowMs = 1_000_000;
    Date.now = () => nowMs;
    const scheduledBanner = {
      id: 'scheduled',
      status: 'SCHEDULED',
      startDate: new Date(nowMs - 1000),
      endDate: new Date(nowMs + 5),
    };
    const { service, calls } = createService([activeBanner, scheduledBanner]);

    try {
      const initialResponse = await service.getActiveBanners();
      assert.ok(Array.isArray(initialResponse));
      assert.equal(initialResponse.length, 2);
      nowMs += 10;
      const cachedResponse = await service.getActiveBanners();
      assert.ok(Array.isArray(cachedResponse));
      assert.deepEqual(cachedResponse, [activeBanner]);
      assert.equal(calls.findMany.length, 1);
    } finally {
      Date.now = originalNow;
    }
  });

  void it('validates public status filters and rejects INACTIVE and unknown values', async () => {
    for (const status of ['all', 'ACTIVE', 'SCHEDULED']) {
      const errors = await validate(plainToInstance(BannerQueryDto, { status }));
      assert.equal(errors.length, 0, `${status} should be accepted`);
    }
    for (const status of ['INACTIVE', 'DRAFT']) {
      const errors = await validate(plainToInstance(BannerQueryDto, { status }));
      assert.ok(errors.length > 0, `${status} should be rejected`);
    }
  });
});
