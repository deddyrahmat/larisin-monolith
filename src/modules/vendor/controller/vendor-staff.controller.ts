import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { VendorStaffService } from '../service/vendor-staff.service.js';
import { AuthCookieService } from '../../auth/session/auth-cookie.service.js';
import { resolveTrustedClientIp } from '../../../core/http/client-ip.util.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  CreateStaffInvitationDto,
  AcceptStaffInvitationDto,
  ActivateStaffInvitationDto,
  UpdateStaffMemberDto,
  StaffQueryDto,
  ActivityLogQueryDto,
  CreateCustomRoleDto,
  UpdateCustomRoleDto,
} from '../dto/vendor-staff.dto.js';

@Controller('vendors')
export class VendorStaffController {
  constructor(
    private readonly staffService: VendorStaffService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  /**
   * Mengambil konteks aktif toko, daftar toko terasosiasi, dan role/izin pengguna
   */
  @UseGuards(JwtAuthGuard)
  @Get('me/context')
  async getShopContext(
    @CurrentUser() user: AuthUser,
    @Query('shopId') currentShopId?: string,
  ) {
    return this.staffService.getShopContext(user.sub, currentShopId);
  }

  /**
   * Verifikasi token undangan staf (Publik / Unauthenticated preview)
   */
  @Get('staff/invitations/verify')
  async verifyInvitation(@Query('token') token: string) {
    return this.staffService.verifyInvitationToken(token);
  }

  /**
   * Calon staf baru mengaktifkan akun dan membuat kata sandi (Publik / Unauthenticated)
   */
  @Post('staff/invitations/activate')
  @HttpCode(HttpStatus.OK)
  async activateInvitation(
    @Body() dto: ActivateStaffInvitationDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const isMobile = request.headers['x-client-type'] === 'mobile';
    const resolvedIp = resolveTrustedClientIp(request);
    const meta = {
      ipAddress: resolvedIp === 'unknown' ? undefined : resolvedIp,
      userAgent: request.headers['user-agent'],
      clientType: isMobile ? ('mobile' as const) : ('web' as const),
    };
    const result = await this.staffService.activateInvitationAndRegister(dto, meta);
    if (result.tokens && !isMobile) {
      this.authCookieService.write(response, 'b2b-portal', {
        accessToken: result.tokens.accessToken,
        refreshToken: result.tokens.refreshToken,
      });
      const { tokens: _tokens, ...safeResult } = result;
      return safeResult;
    }
    return result;
  }

  /**
   * Terima undangan bergabung sebagai staf toko (Memerlukan login calon pegawai)
   */
  @UseGuards(JwtAuthGuard)
  @Post('staff/invitations/accept')
  @HttpCode(HttpStatus.OK)
  async acceptInvitation(
    @Body() dto: AcceptStaffInvitationDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.acceptInvitation(dto, actor);
  }

  /**
   * Daftar peran yang tersedia untuk toko (Preset & Custom)
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'shop:read', isTenantSpecific: true })
  @Get(':shopId/roles')
  async getRoles(@Param('shopId') shopId: string) {
    return this.staffService.getAvailableRoles(shopId);
  }

  /**
   * Membuat peran kustom baru khusus toko ini
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Post(':shopId/roles')
  @HttpCode(HttpStatus.CREATED)
  async createCustomRole(
    @Param('shopId') shopId: string,
    @Body() dto: CreateCustomRoleDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.createCustomRole(shopId, dto, actor);
  }

  /**
   * Memperbarui peran kustom toko
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Patch(':shopId/roles/:roleId')
  @HttpCode(HttpStatus.OK)
  async updateCustomRole(
    @Param('shopId') shopId: string,
    @Param('roleId') roleId: string,
    @Body() dto: UpdateCustomRoleDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.updateCustomRole(shopId, roleId, dto, actor);
  }

  /**
   * Menghapus peran kustom toko
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Delete(':shopId/roles/:roleId')
  async deleteCustomRole(
    @Param('shopId') shopId: string,
    @Param('roleId') roleId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.deleteCustomRole(shopId, roleId, actor);
  }

  /**
   * Daftar anggota staf aktif toko
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Get(':shopId/staff')
  async getStaffMembers(
    @Param('shopId') shopId: string,
    @Query() query: StaffQueryDto,
  ) {
    return this.staffService.getStaffMembers(shopId, query);
  }

  /**
   * Daftar undangan staf toko yang masih berstatus PENDING
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Get(':shopId/staff/invitations')
  async getStaffInvitations(@Param('shopId') shopId: string) {
    return this.staffService.getStaffInvitations(shopId);
  }

  /**
   * Mengirim undangan staf baru
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Post(':shopId/staff/invitations')
  @HttpCode(HttpStatus.CREATED)
  async inviteStaff(
    @Param('shopId') shopId: string,
    @Body() dto: CreateStaffInvitationDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.inviteStaff(shopId, dto, actor);
  }

  /**
   * Mengirim ulang undangan staf (refresh token, reset kedaluwarsa 72 jam, dan kirim email)
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Post(':shopId/staff/invitations/:inviteId/resend')
  @HttpCode(HttpStatus.OK)
  async resendInvitation(
    @Param('shopId') shopId: string,
    @Param('inviteId') inviteId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.resendStaffInvitation(shopId, inviteId, actor);
  }

  /**
   * Membatalkan/mencabut undangan staf
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Delete(':shopId/staff/invitations/:inviteId')
  async revokeInvitation(
    @Param('shopId') shopId: string,
    @Param('inviteId') inviteId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.revokeInvitation(shopId, inviteId, actor);
  }

  /**
   * Mengubah role atau status anggota staf toko
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Patch(':shopId/staff/:memberId')
  async updateStaffMember(
    @Param('shopId') shopId: string,
    @Param('memberId') memberId: string,
    @Body() dto: UpdateStaffMemberDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.updateStaffMember(shopId, memberId, dto, actor);
  }

  /**
   * Memberhentikan anggota staf dari toko
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })
  @Delete(':shopId/staff/:memberId')
  async removeStaffMember(
    @Param('shopId') shopId: string,
    @Param('memberId') memberId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.staffService.removeStaffMember(shopId, memberId, actor);
  }

  /**
   * Riwayat Log Aktivitas Toko (Audit Trail)
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'shop:read', isTenantSpecific: true })
  @Get(':shopId/activity-logs')
  async getActivityLogs(
    @Param('shopId') shopId: string,
    @Query() query: ActivityLogQueryDto,
  ) {
    return this.staffService.getActivityLogs(shopId, query);
  }

  /**
   * Ekspor Log Aktivitas Toko ke Excel atau CSV
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'report:read', isTenantSpecific: true })
  @Get(':shopId/activity-logs/export')
  async exportActivityLogs(
    @Param('shopId') shopId: string,
    @Query() query: ActivityLogQueryDto,
    @Query('format') format: 'xlsx' | 'csv' = 'xlsx',
    @Res({ passthrough: true }) reply: any,
  ) {
    const result = await this.staffService.exportActivityLogs(shopId, query, format);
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
