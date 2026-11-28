import { Injectable } from '@nestjs/common';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';

export interface WishlistRecord {
  id: string;
  userId: string;
  productId: string;
  createdAt: Date;
}

/**
 * Data-access layer Wishlist (user DB). Tidak ada aturan bisnis di sini —
 * hanya query yang selalu di-scope ke `userId` (ownership by construction).
 */
@Injectable()
export class WishlistRepository {
  constructor(private readonly prisma: UserPrismaService) {}

  findPageByUser(userId: string, skip: number, take: number): Promise<WishlistRecord[]> {
    return this.prisma.wishlistItem.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      skip,
      take,
    });
  }

  async findProductIdsByUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.wishlistItem.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { productId: true },
    });
    return rows.map((row) => row.productId);
  }

  countByUser(userId: string): Promise<number> {
    return this.prisma.wishlistItem.count({ where: { userId } });
  }

  findOne(userId: string, productId: string): Promise<WishlistRecord | null> {
    return this.prisma.wishlistItem.findUnique({
      where: { userId_productId: { userId, productId } },
    });
  }

  /** Idempotent insert — aman terhadap race condition double-click (unique constraint). */
  upsert(userId: string, productId: string): Promise<WishlistRecord> {
    return this.prisma.wishlistItem.upsert({
      where: { userId_productId: { userId, productId } },
      create: { userId, productId },
      update: {},
    });
  }

  /** Idempotent delete — tidak melempar error bila item memang sudah tidak ada. */
  async delete(userId: string, productId: string): Promise<number> {
    const result = await this.prisma.wishlistItem.deleteMany({
      where: { userId, productId },
    });
    return result.count;
  }
}
