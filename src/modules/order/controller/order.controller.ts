import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { OrderService } from '../service/order.service.js';
import { ParentOrderService } from '../service/parent-order.service.js';
import {
  CreateOrderDto,
  UpdateOrderStatusDto,
  CreateParentOrderDto,
  ParentOrderResponseDto,
  CancelSubOrderDto,
} from '../dto/order.dto.js';
import {
  CreateSubOrderDisputeDto,
  ShipSubOrderReturnDto,
} from '../dto/dispute.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { LedgerReportQueryDto, UserOrdersQueryDto } from '../dto/report-query.dto.js';

@Controller('orders')
export class OrderController {
  constructor(
    private readonly orderService: OrderService,
    private readonly parentOrderService: ParentOrderService,
  ) {}

  // ========== MULTI-VENDOR ORDER ENDPOINTS ==========

  /**
   * POST /api/orders/parent
   * Create ParentOrder (multi-vendor checkout)
   */
  @Post('parent')
  @UseGuards(JwtAuthGuard)
  async createParentOrder(
    @Request() req: any,
    @Body() createParentOrderDto: CreateParentOrderDto,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ParentOrderResponseDto> {
    return this.parentOrderService.createParentOrder(
      {
        ...createParentOrderDto,
        userId: req.user.id,
      },
      xIdempotencyKey || idempotencyKey,
    );
  }

  /**
   * GET /api/orders/parent/:parentOrderId
   * Get ParentOrder by ID
   */
  @Get('parent/:parentOrderId')
  @UseGuards(JwtAuthGuard)
  async getParentOrder(
    @Request() req: any,
    @Param('parentOrderId') parentOrderId: string,
  ): Promise<ParentOrderResponseDto> {
    return this.parentOrderService.getParentOrderById(parentOrderId, req.user);
  }

  /**
   * GET /api/orders/reports/ledger
   * Ambil data buku besar (ledger) dengan filter parameter
   */
  @Get('reports/ledger')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'report:read_all' },
    { action: 'wallet:read_all' },
    { action: 'report:read' },
  )
  async getLedgerReports(@Query() query: LedgerReportQueryDto) {
    return this.parentOrderService.getLedgerReports(query);
  }

  /**
   * GET /api/orders/parent/user/:userId
   * Get all ParentOrders for user with pagination, filtering, search, and sorting (Standar Industri 2026)
   */
  @Get('parent/user/:userId')
  @UseGuards(JwtAuthGuard)
  async getUserParentOrders(
    @Request() req: any,
    @Param('userId') userId: string,
    @Query() query: UserOrdersQueryDto,
  ) {
    const isOwner = req.user?.id === userId || req.user?.userId === userId;
    const isAdmin =
      req.user?.roles?.includes('admin') ||
      req.user?.roles?.includes('superadmin') ||
      req.user?.global_permissions?.includes('order:read_all') ||
      req.user?.global_permissions?.includes('order:manage_all');
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Akses ditolak: Anda hanya dapat melihat pesanan Anda sendiri',
      );
    }
    return this.parentOrderService.getUserOrders(userId, query);
  }

  /**
   * GET /api/orders/user/summary
   * Ringkasan status pesanan dan active badge count untuk user yang sedang login
   */
  @Get('user/summary')
  @UseGuards(JwtAuthGuard)
  async getUserOrderSummary(@Request() req: any) {
    const userId = req.user?.id || req.user?.userId;
    return this.parentOrderService.getUserOrderSummary(userId);
  }

  /**
   * POST /api/orders/parent/:parentOrderId/mark-paid
   * Mark ParentOrder as PAID (called by Payment Service)
   */
  @Post('parent/:parentOrderId/mark-paid')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'order:mark_paid' })
  async markParentOrderAsPaid(
    @Param('parentOrderId') parentOrderId: string,
  ): Promise<ParentOrderResponseDto> {
    return this.parentOrderService.markParentOrderAsPaid(parentOrderId);
  }

  /**
   * POST /api/orders/suborder/:subOrderId/complete
   * Mark SubOrder as COMPLETED
   */
  @Post('suborder/:subOrderId/complete')
  @UseGuards(JwtAuthGuard)
  async markSubOrderAsCompleted(
    @Request() req: any,
    @Param('subOrderId') subOrderId: string,
  ) {
    return this.parentOrderService.markSubOrderAsCompleted(
      subOrderId,
      req.user?.id,
      req.user,
    );
  }

  /**
   * POST /api/orders/suborder/:subOrderId/cancel
   * Cancel SubOrder (Customer)
   */
  @Post('suborder/:subOrderId/cancel')
  @UseGuards(JwtAuthGuard)
  async cancelSubOrder(
    @Request() req: any,
    @Param('subOrderId') subOrderId: string,
    @Body() cancelDto: CancelSubOrderDto,
  ) {
    return this.parentOrderService.cancelSubOrder(
      req.user.id,
      subOrderId,
      cancelDto,
    );
  }

  /**
   * POST /api/orders/suborder/:subOrderId/dispute
   * POST /api/orders/suborder/:subOrderId/return (Alias)
   * Ajukan komplain / retur barang & refund (Standar E-Commerce 2026)
   */
  @Post(['suborder/:subOrderId/dispute', 'suborder/:subOrderId/return'])
  @UseGuards(JwtAuthGuard)
  async requestSubOrderDispute(
    @Request() req: any,
    @Param('subOrderId') subOrderId: string,
    @Body() disputeDto: CreateSubOrderDisputeDto,
  ) {
    return this.parentOrderService.requestSubOrderDispute(
      req.user.id,
      subOrderId,
      disputeDto,
    );
  }

  /**
   * GET /api/orders/suborder/:subOrderId/dispute
   * Detail komplain / sengketa retur
   */
  @Get('suborder/:subOrderId/dispute')
  @UseGuards(JwtAuthGuard)
  async getSubOrderDispute(
    @Request() req: any,
    @Param('subOrderId') subOrderId: string,
  ) {
    return this.parentOrderService.getSubOrderDispute(subOrderId, req.user);
  }

  /**
   * POST /api/orders/suborder/:subOrderId/dispute/ship-return
   * Pembeli mengirimkan barang retur dan menginput nomor resi
   */
  @Post('suborder/:subOrderId/dispute/ship-return')
  @UseGuards(JwtAuthGuard)
  async shipSubOrderReturn(
    @Request() req: any,
    @Param('subOrderId') subOrderId: string,
    @Body() shipDto: ShipSubOrderReturnDto,
  ) {
    return this.parentOrderService.shipSubOrderReturn(
      req.user.id,
      subOrderId,
      shipDto,
    );
  }

  // ========== LEGACY ORDER ENDPOINTS (For Backward Compatibility) ==========

  @Post('checkout')
  @UseGuards(JwtAuthGuard)
  async createOrderFromCart(
    @Request() req: any,
    @Body() createOrderDto: CreateOrderDto,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return await this.orderService.createOrderFromCart(
      req.user.id,
      createOrderDto,
      xIdempotencyKey || idempotencyKey,
    );
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  async getUserOrders(
    @Request() req: any,
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '10',
  ) {
    const pageNum = Math.max(1, +page);
    const limitNum = Math.min(+limit, 50);
    const offsetNum = (pageNum - 1) * limitNum;
    return await this.orderService.getUserOrders(
      req.user.id,
      limitNum,
      offsetNum,
    );
  }

  @Get(':orderId')
  @UseGuards(JwtAuthGuard)
  async getOrderById(@Request() req: any, @Param('orderId') orderId: string) {
    return await this.orderService.getOrderById(req.user.id, orderId);
  }

  @Patch(':orderId/status')
  @UseGuards(JwtAuthGuard)
  async updateOrderStatus(
    @Request() req: any,
    @Param('orderId') orderId: string,
    @Body() updateOrderStatusDto: UpdateOrderStatusDto,
  ) {
    return await this.orderService.updateOrderStatus(
      req.user.id,
      orderId,
      updateOrderStatusDto,
    );
  }

  @Delete(':orderId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelOrder(@Request() req: any, @Param('orderId') orderId: string) {
    return await this.orderService.cancelOrder(req.user.id, orderId);
  }
}
