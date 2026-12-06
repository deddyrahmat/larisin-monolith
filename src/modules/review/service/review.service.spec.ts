import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReviewService } from './review.service.js';

void describe('ReviewService.getProductReviews', () => {
  void it('filters top-level comments with parentId: null, orders ascending, and clamps pagination', async () => {
    const findManyCalls: any[] = [];
    const prismaMock = {
      review: {
        findMany: async (args: any) => {
          findManyCalls.push(args);
          return [];
        },
        count: async () => 0,
      },
      productRatingAggregate: {
        findUnique: async () => null,
      },
    };

    const service = new ReviewService(
      prismaMock as any,
      { emit: () => true } as any,
      { getUser: async () => null } as any,
    );

    await service.getProductReviews('prod-1', {}, -2, 0);
    await service.getProductReviews('prod-1', {}, 2, 999);

    assert.equal(findManyCalls.length, 2);

    const firstCall = findManyCalls[0];
    assert.equal(firstCall.skip, 0);
    assert.equal(firstCall.take, 10);
    assert.deepEqual(firstCall.include.comments.where, {
      isDeleted: false,
      parentId: null,
    });
    assert.deepEqual(firstCall.include.comments.orderBy, { createdAt: 'asc' });
    assert.deepEqual(firstCall.include.comments.include.replies.orderBy, {
      createdAt: 'asc',
    });

    const secondCall = findManyCalls[1];
    assert.equal(secondCall.skip, 50);
    assert.equal(secondCall.take, 50);
  });
});
