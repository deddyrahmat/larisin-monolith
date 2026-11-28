import { Controller, Get, Post, Param, Query, Body, UseGuards, Request } from '@nestjs/common';
import { ParentOrderService } from '../service/parent-order.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { AdminOrdersQueryDto } from '../dto/report-query.dto.js';
import { MediateSubOrderDisputeDto } from '../dto/dispute.dto.js';

@Controller('admin/orders')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminOrderController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @RequirePermissions({ action: 'order:manage_all' })
  @Get()
  async getAllOrders(
    @Query() query: AdminOrdersQueryDto,
  ) {
    return this.parentOrderService.getAllParentOrders(query);
  }

  @RequirePermissions({ action: 'order:manage_all' })
  @Get(':id')
  async getOrderById(@Param('id') id: string) {
    return this.parentOrderService.getParentOrderById(id);
  }

  /**
   * Putusan Mediasi / Arbitrase Admin Sengketa Retur
   */
  @RequirePermissions({ action: 'order:manage_all' })
  @Post('suborder/:id/dispute/mediate')
  async mediateSubOrderDispute(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: MediateSubOrderDisputeDto,
  ) {
    return this.parentOrderService.mediateSubOrderDispute(req.user, id, dto);
  }
}

@Controller('admin/dashboard')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminDashboardController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @RequirePermissions({ action: 'dashboard:read' })
  @Get('stats')
  async getPlatformDashboardStats() {
    return this.parentOrderService.getPlatformDashboardStats();
  }

  @RequirePermissions({ action: 'dashboard:read' })
  @Get('sales-chart')
  async getPlatformSalesChart(@Query('period') period: string = '14d') {
    return this.parentOrderService.getPlatformSalesChart(period);
  }

  @RequirePermissions({ action: 'dashboard:read' })
  @Get('status-distribution')
  async getPlatformOrderStatusDistribution() {
    return this.parentOrderService.getPlatformOrderStatusDistribution();
  }
}
