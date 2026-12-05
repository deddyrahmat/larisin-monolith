import {
  Injectable,
  Inject,
  OnModuleInit,
  Logger,
} from '@nestjs/common';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import {
  CreateShopDto,
  UpdateShopDto,
  ApproveShopDto,
  SetupCourierDto,
} from '../dto/vendor.dto.js';
import { ShopStatus, VerificationStatus, ShopMemberStatus } from '@prisma/client-vendor';

import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
  ConflictAppException,
  ServiceUnavailableAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import { RegisterShopDto } from '../dto/register-shop.dto.js';
import { resolveOnboarding } from '../domain/vendor-onboarding.policy.js';
import { toOwnerShopSummary, toPublicShop } from '../presenter/shop.presenter.js';
import { VendorRoleReconciler } from './vendor-role.reconciler.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { isValidSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

function pickSafeStorageUrl(...candidates: Array<unknown>): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    // Reject raw UUID fileId strings from being persisted into public URL columns.
    if (isValidSafeStorageUrl(trimmed, { allowUuid: false })) {
      return trimmed;
    }
  }
  return undefined;
}
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { AdminShopQueryDto } from '../dto/admin-vendor-query.dto.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { ShopAuditPublisher } from '../../../core/audit/shop-audit.publisher.js';


@Injectable()
export class VendorService implements OnModuleInit {
  private readonly logger = new Logger(VendorService.name);

  constructor(
    private prisma: VendorPrismaService,
    @Inject(USER_CONTRACT) private readonly userContract: any,
    private eventEmitter: EventEmitter2,
    private roleReconciler: VendorRoleReconciler,
    private redis: RedisService,
    private shopAuditPublisher: ShopAuditPublisher,
  ) {}

  onModuleInit() {}

  private async assertNotPlatformAdminOrStaff(userId: string): Promise<void> {
    if (await this.userContract.isPlatformAdminOrStaff(userId)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan membuka, memiliki, atau mengelola toko. Gunakan akun terpisah untuk berjualan.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }
  }

  /**
   * Register a new shop
   */
  async registerShop(ownerId: string, dto: RegisterShopDto, idempotencyKey?: string) {
    await this.assertNotPlatformAdminOrStaff(ownerId);

    if (idempotencyKey) {
      const cached = await this.redis.get(`idem:vendor-register:${ownerId}:${idempotencyKey}`);
      if (cached) return JSON.parse(cached);
    }

    // Check if user already has a shop
    const existingShop = await this.prisma.shop.findUnique({
      where: { userId: ownerId },
    });

    if (existingShop) {
      throw new ConflictAppException(
        'Akun ini sudah memiliki toko',
        ErrorCode.VENDOR_ALREADY_REGISTERED,
        { onboarding: resolveOnboarding(existingShop) },
      );
    }

    // Generate slug from shop name
    const baseSlug = dto.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const suffix = Math.random().toString(36).substring(2, 6);
    const slug = `${baseSlug}-${suffix}`;

    // Resolve uploaded media URLs (canonical *Url takes priority; legacy *FileId only accepted if it is a valid storage URL, never a raw UUID)
    const ktpUrl = pickSafeStorageUrl(
      dto.ktpUrl,
      dto.documentKtpUrl,
      dto.documentUrl,
      dto.ktpFileId,
    );
    if (!ktpUrl) {
      throw new BadRequestAppException(
        'Dokumen KTP wajib diunggah terlebih dahulu (harus berupa URL penyimpanan yang sah)',
        ErrorCode.KYC_DOCUMENT_REQUIRED,
      );
    }
    const resolvedLogoUrl = pickSafeStorageUrl(dto.logoUrl, dto.logoFileId);
    const resolvedBannerUrl = pickSafeStorageUrl(
      dto.bannerUrl,
      (dto as any).showcaseUrl,
      dto.bannerFileId,
    );

    const shop = await this.prisma.shop.create({
      data: {
        userId: ownerId,
        name: dto.name,
        slug,
        description: dto.description,
        category: dto.category,
        documentKtpUrl: ktpUrl,
        address: dto.addressStreet || '',
        city: dto.addressCity || '',
        province: dto.addressProvince || '',
        postalCode: dto.addressPostalCode || '',
        logoUrl: resolvedLogoUrl,
        bannerUrl: resolvedBannerUrl,
        bankCode: dto.bankCode,
        bankAccountNumber: dto.bankAccountNumber,
        bankAccountName: dto.bankAccountName,
        status: ShopStatus.ACTIVE_BASIC,
        verificationStatus: VerificationStatus.PENDING_REVIEW, // always pending since KTP is required
        wallet: {
          create: {
            tier: 'BASIC',
            balance: 0,
            monthlyWithdrawalLimit: 5000000,
          },
        },
      },
      include: {
        wallet: true,
      },
    });

    // Ensure role assignment is successful, otherwise compensate
    try {
      await this.roleReconciler.ensureOwnerRole(ownerId, shop.id);
    } catch (error) {
      // Compensate
      await this.prisma.sellerWallet.delete({ where: { shopId: shop.id } });
      await this.prisma.shop.delete({ where: { id: shop.id } });
      throw new ServiceUnavailableAppException('Gagal mengaktifkan akses penjual, silakan coba lagi', ErrorCode.VENDOR_ROLE_SYNC_FAILED);
    }

    // Emit event vendor.created
    const userInfo = await this.getUserInfo(shop.userId);
    this.eventEmitter.emit('vendor.created', {
      shopId: shop.id,
      userId: shop.userId,
      userEmail: userInfo.email,
      userName: userInfo.name,
      shopName: shop.name,
      tier: 'BASIC',
      timestamp: new Date().toISOString(),
    });

    this.eventEmitter.emit('vendor.verification_requested', {
      shopId: shop.id,
      userId: shop.userId,
      userEmail: userInfo.email,
      userName: userInfo.name,
      shopName: shop.name,
      timestamp: new Date().toISOString(),
    });

    const result = { shop: toOwnerShopSummary(shop), onboarding: resolveOnboarding(shop) };
    
    if (idempotencyKey) {
      await this.redis.set(`idem:vendor-register:${ownerId}:${idempotencyKey}`, JSON.stringify(result), 24 * 60 * 60);
    }

    return result;
  }

  /**
   * Get onboarding status
   */
  async getMyOnboarding(ownerId: string) {
    await this.assertNotPlatformAdminOrStaff(ownerId);

    let shop = await this.prisma.shop.findUnique({
      where: { userId: ownerId },
      include: { wallet: true },
    });
    
    if (shop) {
      // Self-healing role
      await this.roleReconciler.ensureOwnerRole(ownerId, shop.id);
    } else {
      // Periksa apakah user adalah anggota staf aktif toko (pewarisan status verifikasi)
      const member = await this.prisma.shopMember.findFirst({
        where: { userId: ownerId, status: ShopMemberStatus.ACTIVE },
        include: { shop: { include: { wallet: true } } },
      });
      if (member?.shop) {
        shop = member.shop;
      }
    }

    return { 
      ...resolveOnboarding(shop), 
      shop: shop ? toOwnerShopSummary(shop) : null, 
      checklist: [] // Mock checklist
    };
  }

  /**
   * Get public shop info
   */
  async getPublicShop(id: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { id },
    });
    if (!shop) {
      throw new NotFoundAppException(`Shop dengan ID ${id} tidak ditemukan`, ErrorCode.SHOP_NOT_FOUND);
    }
    return toPublicShop(shop);
  }

  /**
   * Get shop by ID
   */
  async getShopById(id: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { id },
      include: {
        couriers: true,
        wallet: true,
      },
    });
    if (!shop) {
      throw new NotFoundAppException(
        `Shop dengan ID ${id} tidak ditemukan`,
        ErrorCode.SHOP_NOT_FOUND,
        { shopId: id },
      );
    }
    return shop;
  }

  /**
   * Get shop by userId
   */
  async getShopByUserId(userId: string) {
    await this.assertNotPlatformAdminOrStaff(userId);

    let shop = await this.prisma.shop.findUnique({
      where: { userId },
      include: {
        couriers: true,
        wallet: true,
      },
    });

    if (!shop) {
      // Periksa apakah user adalah anggota staf aktif toko
      const member = await this.prisma.shopMember.findFirst({
        where: { userId, status: ShopMemberStatus.ACTIVE },
        include: {
          shop: {
            include: {
              couriers: true,
              wallet: true,
            },
          },
        },
      });
      if (member?.shop) {
        shop = member.shop;
      }
    }

    if (!shop) {
      throw new NotFoundAppException(
        'Shop not found for user',
        ErrorCode.SHOP_NOT_FOUND,
        { userId },
      );
    }

    return shop;
  }

  /**
   * Get all shops with pagination, sorting, and filters (Status, VerificationStatus, Search)
   */
  async getAllShops(
    queryOrStatus?: AdminShopQueryDto | string,
    legacyVerificationStatus?: string,
    legacySearch?: string,
  ) {
    const isDto = typeof queryOrStatus === 'object' && queryOrStatus !== null;
    const page = isDto ? +(queryOrStatus.page || 1) : 1;
    const limit = isDto ? +(queryOrStatus.limit || 20) : 100;
    const statusParam = isDto ? queryOrStatus.status : queryOrStatus;
    const verificationStatusParam = isDto
      ? queryOrStatus.verificationStatus
      : legacyVerificationStatus;
    const searchParam = isDto ? queryOrStatus.search : legacySearch;
    const sortBy = isDto ? queryOrStatus.sortBy : 'createdAt';
    const sortOrder = isDto ? queryOrStatus.sortOrder : 'desc';

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (safePage - 1) * safeLimit;

    const whereClause: any = {};

    // 1. Filter Verification Status
    if (verificationStatusParam && verificationStatusParam !== 'ALL') {
      if (
        Object.values(VerificationStatus).includes(
          verificationStatusParam as VerificationStatus,
        )
      ) {
        whereClause.verificationStatus =
          verificationStatusParam as VerificationStatus;
      }
    }

    // 2. Filter Shop Status (with backward-compatibility mapping)
    if (statusParam && statusParam !== 'ALL') {
      if (
        statusParam === 'PENDING_APPROVAL' ||
        statusParam === 'PENDING_REVIEW'
      ) {
        whereClause.verificationStatus = VerificationStatus.PENDING_REVIEW;
      } else if (
        Object.values(ShopStatus).includes(statusParam as ShopStatus)
      ) {
        whereClause.status = statusParam as ShopStatus;
      }
    }

    // 3. Search by name, slug, category, city, or province
    if (searchParam && searchParam.trim().length > 0) {
      const term = searchParam.trim();
      whereClause.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { slug: { contains: term, mode: 'insensitive' } },
        { category: { contains: term, mode: 'insensitive' } },
        { city: { contains: term, mode: 'insensitive' } },
        { province: { contains: term, mode: 'insensitive' } },
      ];
    }

    // 4. Dynamic OrderBy
    const allowedSortFields = [
      'name',
      'category',
      'status',
      'verificationStatus',
      'createdAt',
      'updatedAt',
    ];
    const field = allowedSortFields.includes(sortBy || '') ? sortBy! : 'createdAt';
    const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy = { [field]: orderDirection };

    const [
      shops,
      total,
      pendingReviewCount,
      activeVerifiedCount,
      suspendedCount,
      totalAllCount,
    ] = await Promise.all([
      this.prisma.shop.findMany({
        where: Object.keys(whereClause).length > 0 ? whereClause : undefined,
        include: {
          couriers: true,
          wallet: true,
        },
        orderBy,
        skip,
        take: safeLimit,
      }),
      this.prisma.shop.count({
        where: Object.keys(whereClause).length > 0 ? whereClause : undefined,
      }),
      this.prisma.shop.count({
        where: {
          OR: [
            { verificationStatus: VerificationStatus.PENDING_REVIEW },
            { verificationStatus: VerificationStatus.UNVERIFIED },
          ],
        },
      }),
      this.prisma.shop.count({
        where: {
          status: ShopStatus.ACTIVE_VERIFIED,
          verificationStatus: VerificationStatus.VERIFIED,
        },
      }),
      this.prisma.shop.count({
        where: { status: ShopStatus.SUSPENDED },
      }),
      this.prisma.shop.count(),
    ]);

    return {
      data: shops,
      meta: createPaginationMeta(total, safePage, safeLimit),
      summary: {
        pendingReview: pendingReviewCount,
        activeVerified: activeVerifiedCount,
        suspended: suspendedCount,
        total: totalAllCount,
      },
    };
  }

  /**
   * Update shop (by seller)
   */
  async updateShop(shopId: string, updateShopDto: UpdateShopDto, actor?: ActorContext) {
    const shop = await this.getShopById(shopId);

    const {
      name,
      description,
      category,
      address,
      city,
      province,
      postalCode,
      logoUrl,
      bannerUrl,
      bankCode,
      bankAccountNumber,
      bankAccountName,
    } = updateShopDto as any;

    const finalBannerUrl = bannerUrl !== undefined ? bannerUrl : (updateShopDto as any).showcaseUrl;

    const updatedShop = await this.prisma.$transaction(async (tx: any) => {
      const updated = await tx.shop.update({
        where: { id: shopId },
        data: {
          name,
          description,
          category,
          address,
          city,
          province,
          postalCode,
          logoUrl,
          bannerUrl: finalBannerUrl,
          bankCode,
          bankAccountNumber,
          bankAccountName,
        },
      });

      return updated;
    });

    if (actor) {
      const diff = this.shopAuditPublisher.computeDiff(
        {
          name: shop.name,
          description: shop.description,
          category: shop.category,
          address: shop.address,
          city: shop.city,
          province: shop.province,
          postalCode: shop.postalCode,
        },
        {
          name: updatedShop.name,
          description: updatedShop.description,
          category: updatedShop.category,
          address: updatedShop.address,
          city: updatedShop.city,
          province: updatedShop.province,
          postalCode: updatedShop.postalCode,
        },
      );

      if (diff && Object.keys(diff).length > 0) {
        this.shopAuditPublisher.emit({
          shopId,
          actor,
          category: 'SHOP',
          action: 'SHOP_INFO_UPDATED',
          targetType: 'SHOP',
          targetId: shopId,
          targetLabel: updatedShop.name,
          summary: `Memperbarui profil toko "${updatedShop.name}"`,
          changes: diff,
        });
      }
    }

    // P2-7: Propagate updated shopName to ProductCatalogModule denormalized `products.shopName`
    if (updatedShop.name && updatedShop.name !== shop.name) {
      this.eventEmitter.emit('vendor.shop.updated', {
        shopId,
        shopName: updatedShop.name,
        previousShopName: shop.name,
        timestamp: new Date().toISOString(),
      });
    }

    return updatedShop;
  }

  /**
   * Approve or reject shop registration / verification documents (admin only)
   */
  async approveShop(shopId: string, approveShopDto: ApproveShopDto) {
    const existingShop = await this.getShopById(shopId);

    const { status, approvalNotes, adminId } = approveShopDto;

    const updatedShop = await this.prisma.$transaction(async (tx: any) => {
      await tx.shop.update({
        where: { id: shopId },
        data: {
          status,
          rejectionReason:
            status === ShopStatus.SUSPENDED ? approvalNotes : undefined,
          verifiedBy: adminId,
          verifiedAt:
            status === ShopStatus.ACTIVE_VERIFIED ? new Date() : undefined,
          verificationStatus:
            status === ShopStatus.ACTIVE_VERIFIED ? 'VERIFIED' : undefined,
        },
      });

      if (status === ShopStatus.ACTIVE_VERIFIED) {
        await tx.sellerWallet.update({
          where: { shopId },
          data: { tier: 'VERIFIED', monthlyWithdrawalLimit: null },
        });
      }

      return tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        include: { couriers: true, wallet: true },
      });
    });

    // BUG-5: Kafka events emit
    const userInfo = await this.getUserInfo(updatedShop.userId);
    if (status === ShopStatus.ACTIVE_VERIFIED) {
      this.eventEmitter.emit('vendor.approved', {
        shopId: updatedShop.id,
        userId: updatedShop.userId,
        userEmail: userInfo.email,
        userName: userInfo.name,
        shopName: updatedShop.name,
        timestamp: new Date().toISOString(),
      });

      // Assign user role to Vendor Owner in user-service via gRPC / HTTP fallback
      await this.syncVendorOwnerRole(updatedShop.userId, updatedShop.id);
    } else if (status === ShopStatus.SUSPENDED) {
      this.eventEmitter.emit('vendor.suspended', {
        shopId: updatedShop.id,
        userId: updatedShop.userId,
        userEmail: userInfo.email,
        shopName: updatedShop.name,
        reason: approvalNotes || 'Violation of terms',
        timestamp: new Date().toISOString(),
      });
    }

    return updatedShop;
  }

  /**
   * Verify shop documents (KTP/NPWP verification) - Part of Hybrid Model Flow 2B
   */
  async verifyShop(
    shopId: string,
    action: 'APPROVE' | 'REJECT',
    reason?: string,
    adminId?: string,
  ) {
    const shop = await this.getShopById(shopId);

    return this.prisma.$transaction(async (tx: any) => {
      const updatedShop = await tx.shop.update({
        where: { id: shopId },
        data: {
          verificationStatus: action === 'APPROVE' ? 'VERIFIED' : 'REJECTED',
          status:
            action === 'APPROVE'
              ? ShopStatus.ACTIVE_VERIFIED
              : ShopStatus.ACTIVE_BASIC,
          rejectionReason: action === 'REJECT' ? reason : null,
          verifiedAt: action === 'APPROVE' ? new Date() : null,
          verifiedBy: action === 'APPROVE' ? adminId : null,
        },
      });

      const userInfo = await this.getUserInfo(shop.userId);

      if (action === 'APPROVE') {
        // Upgrade wallet to verified (null monthly limit)
        await tx.sellerWallet.update({
          where: { shopId },
          data: {
            tier: 'VERIFIED',
            monthlyWithdrawalLimit: null,
          },
        });

        // Emit Kafka vendor.verified
        this.eventEmitter.emit('vendor.verified', {
          shopId: shop.id,
          userId: shop.userId,
          userEmail: userInfo.email,
          userName: userInfo.name,
          shopName: shop.name,
          verifiedAt: new Date().toISOString(),
          timestamp: new Date().toISOString(),
        });

        // Assign user role to Vendor Owner in user-service via gRPC / HTTP fallback
        await this.syncVendorOwnerRole(shop.userId, shop.id);
      } else {
        // Emit Kafka vendor.verification_rejected
        this.eventEmitter.emit('vendor.verification_rejected', {
          shopId: shop.id,
          userId: shop.userId,
          userEmail: userInfo.email,
          userName: userInfo.name,
          shopName: shop.name,
          reason,
          timestamp: new Date().toISOString(),
        });
      }

      return updatedShop;
    });
  }

  /**
   * Submit shop verification details (seller)
   */
  async submitVerification(
    shopId: string,
    ktpUrl?: string,
    npwpUrl?: string,
    userId?: string,
  ) {
    const shop = await this.getShopById(shopId);

    if (userId && shop.userId !== userId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki izin untuk memverifikasi toko ini',
        ErrorCode.FORBIDDEN,
        { shopId, userId },
      );
    }

    if (!ktpUrl) {
      throw new BadRequestAppException(
        'Dokumen KTP wajib diunggah',
        ErrorCode.BAD_REQUEST,
        { shopId },
      );
    }

    const updatedShop = await this.prisma.shop.update({
      where: { id: shopId },
      data: {
        documentKtpUrl: ktpUrl,
        documentNpwpUrl: npwpUrl,
        verificationStatus: 'PENDING_REVIEW',
      },
    });

    const userInfo = await this.getUserInfo(shop.userId);
    this.eventEmitter.emit('vendor.verification_requested', {
      shopId: shop.id,
      userId: shop.userId,
      userEmail: userInfo.email,
      userName: userInfo.name,
      shopName: shop.name,
      timestamp: new Date().toISOString(),
    });

    return updatedShop;
  }

  /**
   * Get available couriers for a shop
   */
  async getShopCouriers(shopId: string) {
    await this.getShopById(shopId);

    return this.prisma.shopCourier.findMany({
      where: { shopId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Setup courier for shop (seller)
   */
  async setupCourier(shopId: string, setupCourierDto: SetupCourierDto) {
    await this.getShopById(shopId);

    // Upsert courier
    const courier = await this.prisma.shopCourier.upsert({
      where: {
        shopId_courierName: {
          shopId,
          courierName: setupCourierDto.courierName,
        },
      },
      update: {
        isActive: setupCourierDto.isActive ?? true,
      },
      create: {
        shopId,
        courierName: setupCourierDto.courierName,
        isActive: setupCourierDto.isActive ?? true,
      },
    });

    return courier;
  }

  /**
   * Get all active couriers for a shop
   */
  async getActiveCouriers(shopId: string) {
    const couriers = await this.prisma.shopCourier.findMany({
      where: {
        shopId,
        isActive: true,
      },
      select: {
        courierName: true,
      },
    });

    return couriers.map((c) => c.courierName);
  }

  /**
   * Delete shop (admin only)
   */
  async deleteShop(shopId: string) {
    await this.getShopById(shopId);

    return this.prisma.shop.delete({
      where: { id: shopId },
    });
  }

  async syncVendorOwnerRole(userId: string, shopId: string) {
    try {
      const userInfo = await this.userContract.getUserById(userId);
      if (userInfo && userInfo.email) {
        await this.userContract.assignUserRoleToTenant(
          userInfo.email,
          'Vendor Owner',
          shopId
        );
      }
    } catch (err: any) {
      this.logger.error('Failed to sync Vendor Owner role: ' + err.message);
    }
  }

  async getUserIdByEmail(email: string): Promise<string> {
    try {
      const res = await this.userContract.checkEmailExists(email);
      if (res && res.exists && res.user_id) {
        return res.user_id;
      }
    } catch (err) {}
    throw new BadRequestAppException(
      'User dengan email ' + email + ' tidak ditemukan',
      ErrorCode.USER_NOT_FOUND,
      { email },
    );
  }

  async getUserInfo(userId: string): Promise<{ email?: string; name?: string }> {
    try {
      const userRes = await this.userContract.getUserById(userId);
      if (userRes && userRes.email) {
        return {
          email: userRes.email,
          name: [userRes.firstName, userRes.lastName].filter(Boolean).join(' ') || userRes.name || userRes.email,
        };
      }
    } catch (err) {}
    return {};
  }
}
