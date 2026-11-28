import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';

@Injectable()
export class ShopOwnershipGuard implements CanActivate {
  constructor(private prisma: VendorPrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const shopId = request.params.shopId;

    if (!user || !shopId) {
      return false;
    }

    // Strict Portal Segregation: Platform Admin/Staff cannot access seller tenant endpoints
    if (isPlatformAdminOrStaff(user.primaryRole || user.role, user.global_permissions)) {
      throw new ForbiddenAppException(
        'Akses ditolak: Akun Admin/Staf Platform tidak diperbolehkan mengelola toko.',
        ErrorCode.SHOP_ACCESS_DENIED,
      );
    }

    // Direct ownership check
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { userId: true }
    });

    if (!shop) {
      return false; // Let controller handle 404
    }

    if (shop.userId === user.sub) {
      return true; // Owner
    }

    // Tenant permissions check (e.g. staff)
    const tenantPerms = user.tenant_permissions?.[shopId];
    if (tenantPerms && tenantPerms.length > 0) {
      return true;
    }

    throw new ForbiddenAppException('Akses ditolak: Anda bukan pemilik toko ini', ErrorCode.SHOP_ACCESS_DENIED);
  }
}
