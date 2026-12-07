import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ParentOrderService } from '../service/parent-order.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  AdminVendorsSummaryQueryDto,
  AdminTopProductsQueryDto,
  LedgerReportQueryDto,
  ExportReportRequestDto,
} from '../dto/report-query.dto.js';

@Controller('admin/reports')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminReportController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  /**
   * Tab 1: Rekapitulasi Keuangan Per Vendor
   */
  @RequirePermissions(
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'wallet:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Get('vendors-summary')
  async getVendorsSummary(@Query() query: AdminVendorsSummaryQueryDto) {
    return this.parentOrderService.getAdminVendorsSummary(query);
  }

  @RequirePermissions(
    { action: 'report:export_all', isGlobalOnly: true },
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Post('vendors-summary/export')
  async exportVendorsSummary(
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.parentOrderService.exportAdminVendorsSummary(dto);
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

  /**
   * Tab 2: Buku Besar Transaksi (Ledger)
   */
  @RequirePermissions(
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'wallet:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Get('ledger')
  async getLedger(@Query() query: LedgerReportQueryDto) {
    return this.parentOrderService.getLedgerReports(query);
  }

  @RequirePermissions(
    { action: 'report:export_all', isGlobalOnly: true },
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Post('ledger/export')
  async exportLedger(
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.parentOrderService.exportAdminLedgerReports(dto);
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

  /**
   * Tab 3: Produk Terlaris (Top Products)
   */
  @RequirePermissions(
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'wallet:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Get('top-products')
  async getTopProducts(@Query() query: AdminTopProductsQueryDto) {
    return this.parentOrderService.getAdminTopProducts(query);
  }

  @RequirePermissions(
    { action: 'report:export_all', isGlobalOnly: true },
    { action: 'report:read_all', isGlobalOnly: true },
    { action: 'report:read', isGlobalOnly: true },
  )
  @Post('top-products/export')
  async exportTopProducts(
    @Body() dto: ExportReportRequestDto,
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.parentOrderService.exportAdminTopProducts(dto);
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
