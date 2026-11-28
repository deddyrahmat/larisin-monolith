import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ParentOrderService } from '../service/parent-order.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  SalesChartQueryDto,
  VendorTopProductsQueryDto,
  ExportReportRequestDto,
} from '../dto/report-query.dto.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

@Controller('shops')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class VendorDashboardController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @RequirePermissions({ action: 'order:read', isTenantSpecific: true })
  @Get(':shopId/dashboard/stats')
  async getVendorDashboardStats(
    @Param('shopId') shopId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    const stats = await this.parentOrderService.getVendorDashboardStats(shopId);
    const hasReportPerm =
      actor.isOwner ||
      (actor.tenantPermissions?.[shopId]?.includes('report:read') ?? false);

    if (!hasReportPerm) {
      return {
        ...stats,
        todayRevenue: 0,
        todayGrossRevenue: 0,
        totalRevenue: 0,
        grossRevenue: 0,
        totalAdminFee: 0,
        escrowRevenue: 0,
      };
    }

    return stats;
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Get(':shopId/dashboard/sales-chart')
  async getVendorSalesChart(
    @Param('shopId') shopId: string,
    @Query() query: SalesChartQueryDto,
  ) {
    return this.parentOrderService.getVendorSalesChart(
      shopId,
      query.period,
      query.startDate,
      query.endDate,
    );
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Get(':shopId/reports/top-products')
  async getVendorTopProducts(
    @Param('shopId') shopId: string,
    @Query() query: VendorTopProductsQueryDto,
  ) {
    return this.parentOrderService.getVendorTopProducts(shopId, query);
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Get(':shopId/dashboard/top-products')
  async getVendorDashboardTopProducts(
    @Param('shopId') shopId: string,
    @Query() query: VendorTopProductsQueryDto,
  ) {
    return this.parentOrderService.getVendorTopProducts(shopId, query);
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Get(':shopId/reports/categories')
  async getVendorReportCategories(@Param('shopId') shopId: string) {
    return this.parentOrderService.getVendorCategories(shopId);
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Post(':shopId/reports/top-products/export')
  async exportVendorTopProducts(
    @Param('shopId') shopId: string,
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.parentOrderService.exportVendorTopProducts(shopId, dto);
    if (reply?.header) {
      reply.header('Content-Type', result.contentType);
      reply.header(
        'Content-Disposition',
        `attachment; filename="${result.filename}"`,
      );
      reply.header('Content-Length', result.buffer.length);
    }
    return new StreamableFile(result.buffer, {
      type: result.contentType,
      disposition: `attachment; filename="${result.filename}"`,
    });
  }

  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Post(':shopId/dashboard/top-products/export')
  async exportVendorDashboardTopProducts(
    @Param('shopId') shopId: string,
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    return this.exportVendorTopProducts(shopId, dto, reply);
  }
}
