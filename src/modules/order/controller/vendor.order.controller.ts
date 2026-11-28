import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  Param,
  Query,
  Res,
  StreamableFile,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ParentOrderService } from '../service/parent-order.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  ShopOrdersQueryDto,
  ExportReportRequestDto,
} from '../dto/report-query.dto.js';
import { RespondSubOrderDisputeDto } from '../dto/dispute.dto.js';

@Controller('shops')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class VendorOrderController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @RequirePermissions({ action: 'order:read', isTenantSpecific: true })
  @Get(':shopId/orders')
  async getShopOrders(
    @Param('shopId') shopId: string,
    @Query() query: ShopOrdersQueryDto,
  ) {
    return this.parentOrderService.getShopOrders(shopId, query);
  }

  @RequirePermissions({ action: 'order:read', isTenantSpecific: true })
  @Get(':shopId/orders/summary')
  async getOrderSummary(@Param('shopId') shopId: string) {
    return this.parentOrderService.getOrderSummary(shopId);
  }

  @RequirePermissions({ action: 'order:read', isTenantSpecific: true })
  @Post(':shopId/orders/export')
  async exportShopOrders(
    @Param('shopId') shopId: string,
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.parentOrderService.exportVendorShopOrders(
      shopId,
      dto,
    );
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
}

@Controller('orders/suborder')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class VendorSubOrderController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @RequirePermissions({ action: 'order:read', isTenantSpecific: false })
  @Get(':id')
  async getSubOrderDetail(@Request() req: any, @Param('id') id: string) {
    return this.parentOrderService.getSubOrderById(id, req.user);
  }

  @RequirePermissions(
    { action: 'order:process', isTenantSpecific: false },
    { action: 'order:ship', isTenantSpecific: false },
  )
  @Put(':id/status')
  async updateSubOrderStatus(
    @Request() req: any,
    @Param('id') id: string,
    @Body('status') status: string,
    @Body('trackingNumber') trackingNumber?: string,
  ) {
    return this.parentOrderService.updateSubOrderStatus(
      id,
      status,
      trackingNumber,
      req.user,
    );
  }

  @RequirePermissions({ action: 'order:cancel', isTenantSpecific: false })
  @Post(':id/vendor-cancel')
  async vendorCancelSubOrder(
    @Request() req: any,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    return this.parentOrderService.vendorCancelSubOrder(
      id,
      reason || '',
      req.user,
    );
  }

  @RequirePermissions({ action: 'order:process', isTenantSpecific: false })
  @Post(':id/dispute/respond')
  async respondSubOrderDispute(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: RespondSubOrderDisputeDto,
  ) {
    return this.parentOrderService.respondSubOrderDispute(req.user, id, dto);
  }

  @RequirePermissions({ action: 'order:process', isTenantSpecific: false })
  @Post(':id/dispute/confirm-receipt')
  async confirmSubOrderReturnReceived(
    @Request() req: any,
    @Param('id') id: string,
  ) {
    return this.parentOrderService.confirmSubOrderReturnReceived(req.user, id);
  }
}
