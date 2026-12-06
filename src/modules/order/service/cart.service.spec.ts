import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { CartService } from './cart.service.js';

void describe('CartService stock errors', () => {
  void it('does not expose a product CUID and includes structured stock details', async () => {
    const stockChecks: unknown[][] = [];
    const service = new CartService(
      {
        cart: {
          findFirst: async () => null,
          create: async () => assert.fail(),
        },
      } as any,
      {
        checkStockAvailability: async (...args: unknown[]) => {
          stockChecks.push(args);
          return false;
        },
      } as any,
    );

    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'cm123456789internal',
        shopId: 'shop-1',
        quantity: 2,
        price: 100,
      } as any),
      (error) => {
        assert.ok(error instanceof BadRequestAppException);
        const response = error.getResponse() as {
          message: string;
          details: Record<string, unknown>;
        };
        assert.equal(
          response.message,
          'Produk tidak tersedia atau stok tidak mencukupi',
        );
        assert.equal(response.message.includes('cm123456789internal'), false);
        assert.deepEqual(response.details, {
          productId: 'cm123456789internal',
          requestedQuantity: 2,
          existingQuantity: 0,
        });
        return true;
      },
    );

    assert.deepEqual(stockChecks, [['cm123456789internal', 2]]);
  });

  void it('checks accumulated quantity for an existing item without leaking the product ID', async () => {
    const stockChecks: unknown[][] = [];
    const service = new CartService(
      {
        cart: { findFirst: async () => ({ id: 'cart-1' }) },
        cartItem: { findFirst: async () => ({ id: 'item-1', quantity: 4 }) },
      } as any,
      {
        checkStockAvailability: async (...args: unknown[]) => {
          stockChecks.push(args);
          return false;
        },
      } as any,
    );

    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'cm123456789internal',
        shopId: 'shop-1',
        quantity: 3,
        price: 100,
      } as any),
      (error) => {
        const response = (error as BadRequestAppException).getResponse() as {
          message: string;
          details: Record<string, unknown>;
        };
        assert.equal(
          response.message,
          'Jumlah produk melebihi stok tersedia (termasuk yang sudah ada di keranjang)',
        );
        assert.equal(response.message.includes('cm123456789internal'), false);
        assert.deepEqual(response.details, {
          productId: 'cm123456789internal',
          requestedQuantity: 7,
          existingQuantity: 4,
        });
        return true;
      },
    );

    assert.deepEqual(stockChecks, [['cm123456789internal', 7]]);
  });
});
