import { Injectable } from '@nestjs/common';
import { IVendorContract } from './vendor.contract.js';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';

@Injectable()
export class VendorContractImpl implements IVendorContract {
  constructor(private readonly prisma: VendorPrismaService) {}

  async getShopById(shopId: string): Promise<any | null> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      include: { wallet: true },
    });
    if (!shop) return null;
    return {
      ...shop,
      wallet: shop.wallet
        ? {
            id: shop.wallet.id,
            balance: Number(shop.wallet.balance),
            frozenBalance: Number(shop.wallet.frozenBalance),
            totalEarnings: Number(shop.wallet.totalEarnings),
            totalWithdrawn: Number(shop.wallet.totalWithdrawn),
            withdrawableBalance: Math.max(
              0,
              Number(shop.wallet.balance) - Number(shop.wallet.frozenBalance),
            ),
          }
        : null,
    };
  }

  async getShopDetails(shopId: string): Promise<any | null> {
    return this.getShopById(shopId);
  }

  async getShopsDetailsBatch(shopIds: string[]): Promise<Map<string, any>> {
    const uniqueShopIds = Array.from(new Set(shopIds ?? []));
    if (uniqueShopIds.length === 0) return new Map();
    const shops = await this.prisma.shop.findMany({
      where: { id: { in: uniqueShopIds } },
      include: { wallet: true },
    });
    return new Map(
      shops.map((shop) => [
        shop.id,
        {
          ...shop,
          wallet: shop.wallet
            ? {
                id: shop.wallet.id,
                balance: Number(shop.wallet.balance),
                frozenBalance: Number(shop.wallet.frozenBalance),
                totalEarnings: Number(shop.wallet.totalEarnings),
                totalWithdrawn: Number(shop.wallet.totalWithdrawn),
                withdrawableBalance: Math.max(
                  0,
                  Number(shop.wallet.balance) - Number(shop.wallet.frozenBalance),
                ),
              }
            : null,
        },
      ]),
    );
  }

  async searchShops(
    search?: string,
    limit: number = 100,
  ): Promise<
    Array<{
      id: string;
      name: string;
      slug: string;
      logoUrl?: string | null;
      status: string;
      verificationStatus: string;
    }>
  > {
    const where: any = {};
    if (search && search.trim()) {
      where.name = { contains: search.trim(), mode: 'insensitive' };
    }
    return this.prisma.shop.findMany({
      where,
      take: limit,
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        status: true,
        verificationStatus: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  async countShops(): Promise<number> {
    return this.prisma.shop.count({
      where: { status: { in: ['ACTIVE_BASIC', 'ACTIVE_VERIFIED'] } },
    });
  }
}
