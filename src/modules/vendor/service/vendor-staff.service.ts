import {
  Injectable,
  Inject,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { randomBytes, createHash } from 'crypto';
import * as bcryptjs from 'bcryptjs';
import {
  ShopMemberStatus,
  StaffInvitationStatus,
} from '@prisma/client-vendor';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { ShopAuditPublisher } from '../../../core/audit/shop-audit.publisher.js';
import {
  PLATFORM_SETTINGS_CONTRACT,
} from '../../order/contract/platform-settings.contract.js';
import type { IPlatformSettingsContract } from '../../order/contract/platform-settings.contract.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { TokenService } from '../../auth/service/token.service.js';
import { AuthClaimsService } from '../../auth/session/auth-claims.service.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
  ConflictAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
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
import {
  VENDOR_PRESET_ROLES,
  resolvePermissionsForRole,
} from '../domain/vendor-preset-roles.js';
import { ReportExporterService } from '../../../core/services/report-exporter.service.js';

@Injectable()
export class VendorStaffService {
  private readonly logger = new Logger(VendorStaffService.name);

  constructor(
    private readonly prisma: VendorPrismaService,
    private readonly shopAuditPublisher: ShopAuditPublisher,
    @Inject(PLATFORM_SETTINGS_CONTRACT)
    private readonly platformSettingsContract: IPlatformSettingsContract,
    @Inject(USER_CONTRACT)
    private readonly userContract: IUserContract,
    private readonly reportExporter: ReportExporterService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    private readonly tokenService: TokenService,
    private readonly authClaimsService: AuthClaimsService,
  ) {}

  private async assertNotPlatformAdminOrStaff(userId: string): Promise<void> {
    if (await this.userContract.isPlatformAdminOrStaff(userId)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center atau menjadi staf toko. Gunakan akun terpisah.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }
  }

  /**
   * Helper untuk memastikan shop valid dan mengambil batas kuota efektif
   */
  private async getShopAndLimits(shopId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: {
        id: true,
        name: true,
        userId: true,
        status: true,
        maxStaffQuota: true,
        maxCustomRolesQuota: true,
      },
    });

    if (!shop) {
      throw new NotFoundAppException('Shop tidak ditemukan', ErrorCode.SHOP_NOT_FOUND, { shopId });
    }

    const limits = await this.platformSettingsContract.getEffectiveShopLimits({
      maxStaffQuota: shop.maxStaffQuota,
      maxCustomRolesQuota: shop.maxCustomRolesQuota,
    });

    return { shop, limits };
  }

  /**
   * Mengambil daftar staf aktif toko
   */
  async getStaffMembers(shopId: string, query: StaffQueryDto) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { shopId };
    if (query.status) {
      where.status = query.status;
    }

    const [members, total] = await Promise.all([
      this.prisma.shopMember.findMany({
        where,
        skip,
        take: limit,
        orderBy: { joinedAt: 'desc' },
      }),
      this.prisma.shopMember.count({ where }),
    ]);

    // Enrich dengan profil user dari user module
    const users = await Promise.all(
      members.map(async (m) => {
        try {
          return await this.userContract.getUserById(m.userId);
        } catch {
          return null;
        }
      }),
    );
    const userMap = new Map(users.filter(Boolean).map((u: any) => [u.id, u]));

    // Fetch custom roles for this shop to resolve custom role permissions
    let customRoleMap = new Map<string, string[]>();
    try {
      const customRoles = await this.userContract.getTenantCustomRoles(shopId);
      customRoleMap = new Map(customRoles.map((r) => [r.name, r.permissions]));
    } catch {
      // Fallback
    }

    const items = members.map((member) => {
      const user = userMap.get(member.userId);
      const customPerms = customRoleMap.get(member.roleNameSnapshot);
      const permissions = resolvePermissionsForRole(member.roleNameSnapshot, customPerms);
      return {
        id: member.id,
        shopId: member.shopId,
        userId: member.userId,
        name: user?.name || 'Staf Toko',
        email: user?.email || '',
        phoneNumber: user?.profile?.phoneNumber || '',
        roleName: member.roleNameSnapshot,
        jobTitle: member.jobTitle,
        isOwner: member.isOwner,
        permissionsList: permissions,
        status: member.status,
        joinedAt: member.joinedAt,
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Mengambil daftar undangan staf yang masih aktif/tertunda
   */
  async getStaffInvitations(shopId: string) {
    const invitations = await this.prisma.shopStaffInvitation.findMany({
      where: {
        shopId,
        status: StaffInvitationStatus.PENDING,
      },
      orderBy: { createdAt: 'desc' },
    });

    return invitations.map((inv) => ({
      id: inv.id,
      shopId: inv.shopId,
      email: inv.email,
      name: inv.name,
      roleName: inv.roleId,
      jobTitle: inv.jobTitle,
      status: inv.status,
      expiresAt: inv.expiresAt,
      createdAt: inv.createdAt,
    }));
  }

  /**
   * Mengirim undangan staf baru
   */
  async inviteStaff(
    shopId: string,
    dto: CreateStaffInvitationDto,
    actor: ActorContext,
  ) {
    const { shop, limits } = await this.getShopAndLimits(shopId);

    // 1. Validasi kuota staf aktif + pending
    const [activeStaffCount, pendingInviteCount] = await Promise.all([
      this.prisma.shopMember.count({
        where: { shopId, status: ShopMemberStatus.ACTIVE },
      }),
      this.prisma.shopStaffInvitation.count({
        where: { shopId, status: StaffInvitationStatus.PENDING },
      }),
    ]);

    if (activeStaffCount + pendingInviteCount >= limits.maxStaff) {
      throw new BadRequestAppException(
        `Kuota staf toko telah mencapai batas maksimal (${limits.maxStaff} orang). Hubungi Admin Platform untuk menambah kuota.`,
        ErrorCode.BAD_REQUEST,
        { currentStaff: activeStaffCount, pendingInvites: pendingInviteCount, maxQuota: limits.maxStaff },
      );
    }

    // 1b. Multi-tenant security isolation: Validasi peran harus merupakan preset vendor ATAU peran kustom milik toko ini
    const availableRoles = await this.getAvailableRoles(shopId);
    const matchedRole = availableRoles.find((r) => r.name === dto.roleName);
    if (!matchedRole) {
      throw new BadRequestAppException(
        `Peran "${dto.roleName}" tidak valid atau tidak tersedia untuk toko Anda. Peran kustom toko lain tidak dapat digunakan.`,
        ErrorCode.BAD_REQUEST,
      );
    }

    // 2. Cek apakah email sudah terdaftar sebagai pemilik atau staf aktif toko ini
    let existingUser = null;
    try {
      existingUser = await this.userContract.getUserByEmail(dto.email.toLowerCase().trim());
    } catch {
      // User might not exist yet in platform; invitation can still be sent
    }

    if (existingUser) {
      if (await this.userContract.isPlatformAdminOrStaff(existingUser.id)) {
        throw new ForbiddenAppException(
          'Akun Admin/Staf Platform tidak diperbolehkan diundang atau bekerja sebagai staf toko.',
          ErrorCode.FORBIDDEN,
        );
      }

      if (existingUser.id === shop.userId) {
        throw new BadRequestAppException(
          'Email ini adalah pemilik toko dan tidak dapat diundang sebagai staf.',
          ErrorCode.BAD_REQUEST,
        );
      }

      const existingMember = await this.prisma.shopMember.findUnique({
        where: {
          shopId_userId: {
            shopId,
            userId: existingUser.id,
          },
        },
      });

      if (existingMember && existingMember.status === ShopMemberStatus.ACTIVE) {
        throw new ConflictAppException(
          'Pengguna dengan email ini sudah menjadi anggota staf aktif toko.',
          ErrorCode.CONFLICT,
        );
      }
    }

    // 3. Batalkan undangan PENDING sebelumnya untuk email ini jika ada
    await this.prisma.shopStaffInvitation.updateMany({
      where: {
        shopId,
        email: dto.email.toLowerCase().trim(),
        status: StaffInvitationStatus.PENDING,
      },
      data: { status: StaffInvitationStatus.CANCELLED },
    });

    // 4. Generate token undangan kriptografis, hash SHA-256 untuk DB, dan hitung expiresAt
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + limits.inviteExpiryHours * 60 * 60 * 1000);

    const invitation = await this.prisma.shopStaffInvitation.create({
      data: {
        shopId,
        email: dto.email.toLowerCase().trim(),
        name: dto.name || dto.email.split('@')[0],
        roleId: dto.roleName,
        jobTitle: dto.jobTitle || null,
        tokenHash,
        expiresAt,
        status: StaffInvitationStatus.PENDING,
        invitedBy: actor.userId,
      },
    });

    // 5. Emit audit trail
    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'STAFF_INVITED',
      targetType: 'STAFF_INVITATION',
      targetId: invitation.id,
      targetLabel: dto.email,
      summary: `Mengirim undangan staf ke ${dto.email} dengan peran "${dto.roleName}"`,
      diff: {
        email: { before: null, after: dto.email },
        roleName: { before: null, after: dto.roleName },
        expiresAt: { before: null, after: expiresAt.toISOString() },
      },
    });

    // 6. Pancarkan event user.staff_invited untuk pengiriman email resmi ke Mailtrap
    const b2bUrl =
      this.configService.get<string>('B2B_FRONTEND_URL') ||
      'http://localhost:4000';
    const inviteUrl = `${b2bUrl}/accept-invite?token=${rawToken}`;

    this.eventEmitter.emit('user.staff_invited', {
      userId: existingUser?.id || 'pending',
      email: dto.email.toLowerCase().trim(),
      shopId,
      shopName: shop.name,
      roleName: dto.roleName,
      firstName: dto.name || dto.email.split('@')[0],
      inviteUrl,
      expiresAt: expiresAt.toISOString(),
      inviterName: actor.name || 'Pemilik Toko',
      inviteId: invitation.id,
      timestamp: new Date().toISOString(),
    });

    return {
      message: 'Undangan staf berhasil dibuat',
      invitation: {
        id: invitation.id,
        email: invitation.email,
        name: invitation.name,
        roleName: invitation.roleId,
        expiresAt: invitation.expiresAt,
        token: rawToken,
        inviteUrl,
      },
    };
  }

  /**
   * Membatalkan/mencabut undangan staf
   */
  async revokeInvitation(shopId: string, inviteId: string, actor: ActorContext) {
    const invitation = await this.prisma.shopStaffInvitation.findFirst({
      where: { id: inviteId, shopId },
    });

    if (!invitation) {
      throw new NotFoundAppException('Undangan tidak ditemukan', ErrorCode.NOT_FOUND);
    }

    if (invitation.status !== StaffInvitationStatus.PENDING) {
      throw new BadRequestAppException(
        'Hanya undangan berstatus PENDING yang dapat dibatalkan',
        ErrorCode.BAD_REQUEST,
      );
    }

    await this.prisma.shopStaffInvitation.update({
      where: { id: inviteId },
      data: { status: StaffInvitationStatus.CANCELLED },
    });

    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'STAFF_INVITATION_REVOKED',
      targetType: 'STAFF_INVITATION',
      targetId: inviteId,
      targetLabel: invitation.email,
      summary: `Membatalkan undangan staf untuk ${invitation.email}`,
      diff: {
        status: { before: StaffInvitationStatus.PENDING, after: StaffInvitationStatus.CANCELLED },
      },
    });

    return { message: 'Undangan berhasil dibatalkan' };
  }

  /**
   * Verifikasi token undangan (publik/preview sebelum terima)
   */
  async verifyInvitationToken(token: string) {
    const tokenHash = createHash('sha256').update(token).digest('hex');

    const invitation = await this.prisma.shopStaffInvitation.findUnique({
      where: { tokenHash },
      include: {
        shop: {
          select: { id: true, name: true, logoUrl: true, city: true },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundAppException('Token undangan tidak valid', ErrorCode.NOT_FOUND);
    }

    if (invitation.status !== StaffInvitationStatus.PENDING) {
      throw new BadRequestAppException(
        `Undangan ini sudah tidak berlaku (Status: ${invitation.status})`,
        ErrorCode.BAD_REQUEST,
      );
    }

    if (new Date() > invitation.expiresAt) {
      await this.prisma.shopStaffInvitation.update({
        where: { id: invitation.id },
        data: { status: StaffInvitationStatus.EXPIRED },
      });
      throw new BadRequestAppException(
        'Tautan undangan telah kedaluwarsa. Silakan minta pemilik toko mengirim ulang.',
        ErrorCode.BAD_REQUEST,
      );
    }

    let existingUser = null;
    try {
      existingUser = await this.userContract.getUserByEmail(
        invitation.email.toLowerCase().trim(),
      );
    } catch {
      // User does not exist yet
    }

    return {
      isValid: true,
      shop: invitation.shop,
      email: invitation.email,
      name: invitation.name,
      roleName: invitation.roleId,
      expiresAt: invitation.expiresAt,
      userExists: !!existingUser,
    };
  }

  /**
   * Calon staf menerima undangan
   */
  async acceptInvitation(dto: AcceptStaffInvitationDto, actor: ActorContext) {
    await this.assertNotPlatformAdminOrStaff(actor.userId);

    const tokenHash = createHash('sha256').update(dto.token).digest('hex');

    const invitation = await this.prisma.shopStaffInvitation.findUnique({
      where: { tokenHash },
    });

    if (!invitation) {
      throw new NotFoundAppException('Undangan tidak ditemukan', ErrorCode.NOT_FOUND);
    }

    if (invitation.status !== StaffInvitationStatus.PENDING) {
      throw new BadRequestAppException(
        `Undangan ini sudah tidak berlaku (Status: ${invitation.status})`,
        ErrorCode.BAD_REQUEST,
      );
    }

    if (new Date() > invitation.expiresAt) {
      await this.prisma.shopStaffInvitation.update({
        where: { id: invitation.id },
        data: { status: StaffInvitationStatus.EXPIRED },
      });
      throw new BadRequestAppException(
        'Tautan undangan telah kedaluwarsa. Silakan minta pemilik toko mengirim ulang.',
        ErrorCode.BAD_REQUEST,
      );
    }

    if (actor.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw new ForbiddenAppException(
        `Undangan ini ditujukan untuk ${invitation.email}, bukan akun ${actor.email}.`,
        ErrorCode.FORBIDDEN,
      );
    }

    const { shopId } = invitation;

    // Simpan ke database dalam transaksi
    const member = await this.prisma.$transaction(async (tx) => {
      await tx.shopStaffInvitation.update({
        where: { id: invitation.id },
        data: {
          status: StaffInvitationStatus.ACCEPTED,
          acceptedAt: new Date(),
        },
      });

      const shopMember = await tx.shopMember.upsert({
        where: {
          shopId_userId: {
            shopId,
            userId: actor.userId,
          },
        },
        create: {
          shopId,
          userId: actor.userId,
          roleId: invitation.roleId,
          roleNameSnapshot: invitation.roleId,
          jobTitle: invitation.jobTitle,
          status: ShopMemberStatus.ACTIVE,
          invitedBy: invitation.invitedBy,
        },
        update: {
          roleId: invitation.roleId,
          roleNameSnapshot: invitation.roleId,
          jobTitle: invitation.jobTitle,
          status: ShopMemberStatus.ACTIVE,
          updatedAt: new Date(),
        },
      });

      return shopMember;
    });

    // Sinkronkan peran tenant ke User module jika metode tersedia
    try {
      if (this.userContract.assignTenantRole) {
        await this.userContract.assignTenantRole({
          userId: actor.userId,
          roleName: invitation.roleId,
          tenantId: shopId,
        });
      }
    } catch (err: any) {
      this.logger.warn(`Could not sync tenant role to user module: ${err?.message}`);
    }

    // Audit log
    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'STAFF_INVITATION_ACCEPTED',
      targetType: 'SHOP_MEMBER',
      targetId: member.id,
      targetLabel: actor.email,
      summary: `${actor.name} (${actor.email}) menerima undangan dan resmi bergabung sebagai staf toko`,
      diff: {
        status: { before: null, after: ShopMemberStatus.ACTIVE },
        roleName: { before: null, after: invitation.roleId },
      },
    });

    return {
      message: 'Selamat! Anda telah resmi bergabung sebagai staf toko.',
      shopId,
      roleName: member.roleNameSnapshot,
    };
  }

  /**
   * Calon staf baru mengaktifkan akun dan membuat kata sandi secara mandiri
   */
  async activateInvitationAndRegister(
    dto: ActivateStaffInvitationDto,
    meta?: any,
  ) {
    const tokenHash = createHash('sha256').update(dto.token).digest('hex');

    const invitation = await this.prisma.shopStaffInvitation.findUnique({
      where: { tokenHash },
      include: {
        shop: {
          select: { id: true, name: true },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundAppException('Token undangan tidak valid', ErrorCode.NOT_FOUND);
    }

    if (invitation.status !== StaffInvitationStatus.PENDING) {
      throw new BadRequestAppException(
        `Undangan ini sudah tidak berlaku (Status: ${invitation.status})`,
        ErrorCode.BAD_REQUEST,
      );
    }

    if (new Date() > invitation.expiresAt) {
      await this.prisma.shopStaffInvitation.update({
        where: { id: invitation.id },
        data: { status: StaffInvitationStatus.EXPIRED },
      });
      throw new BadRequestAppException(
        'Tautan undangan telah kedaluwarsa. Silakan minta pemilik toko mengirim ulang.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const normalizedEmail = invitation.email.toLowerCase().trim();
    let existingUser = null;
    try {
      existingUser = await this.userContract.getUserByEmail(normalizedEmail);
    } catch {
      // ignore
    }

    if (existingUser) {
      throw new ConflictAppException(
        'Email ini sudah terdaftar di platform Larisin. Silakan masuk menggunakan akun Anda untuk menerima undangan.',
      );
    }

    // 1. Buat akun baru via UserContract
    const hashedPassword = await bcryptjs.hash(dto.password, 10);
    const staffName = (dto.name || invitation.name || normalizedEmail.split('@')[0]).trim();

    const newUser = await this.userContract.createStaffUser({
      email: normalizedEmail,
      name: staffName,
      passwordHash: hashedPassword,
      phoneNumber: dto.phoneNumber?.trim(),
    });

    const { shopId } = invitation;

    // 2. Tandai undangan ACCEPTED dan buat ShopMember dalam transaksi
    const member = await this.prisma.$transaction(async (tx) => {
      await tx.shopStaffInvitation.update({
        where: { id: invitation.id },
        data: {
          status: StaffInvitationStatus.ACCEPTED,
          acceptedAt: new Date(),
        },
      });

      return tx.shopMember.create({
        data: {
          shopId,
          userId: newUser.id,
          roleId: invitation.roleId,
          roleNameSnapshot: invitation.roleId,
          jobTitle: invitation.jobTitle,
          status: ShopMemberStatus.ACTIVE,
          invitedBy: invitation.invitedBy,
        },
      });
    });

    // 3. Tautkan peran tenant
    try {
      if (this.userContract.assignTenantRole) {
        await this.userContract.assignTenantRole({
          userId: newUser.id,
          roleName: invitation.roleId,
          tenantId: shopId,
        });
      }
    } catch (err: any) {
      this.logger.warn(`Could not sync tenant role: ${err?.message}`);
    }

    // 4. Audit Log
    const actorSnapshot: ActorContext = {
      userId: newUser.id,
      email: newUser.email,
      name: newUser.name,
      roleName: invitation.roleId,
      shopId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    };

    this.shopAuditPublisher.emit({
      shopId,
      actor: actorSnapshot,
      category: 'STAFF',
      action: 'STAFF_INVITATION_ACCEPTED',
      targetType: 'SHOP_MEMBER',
      targetId: member.id,
      targetLabel: newUser.email,
      summary: `${newUser.name} (${newUser.email}) mengaktifkan akun dan resmi bergabung sebagai staf toko`,
      diff: {
        status: { before: null, after: ShopMemberStatus.ACTIVE },
        roleName: { before: null, after: invitation.roleId },
      },
    });

    // 5. Issue session tokens for instant auto-login
    const claims = await this.authClaimsService.build(newUser.id);
    const tokens = await this.tokenService.issueTokens(claims, 'b2b-portal');

    return {
      message: 'Selamat! Akun staf Anda berhasil diaktifkan.',
      user: {
        id: newUser.id,
        email: newUser.email,
        name: newUser.name,
        role: newUser.role,
        primaryRole: claims.primaryRole,
        shopId,
        shopName: invitation.shop.name,
      },
      tokens,
    };
  }

  /**
   * Mengirim ulang undangan staf, menghasilkan token baru, dan mereset kedaluwarsa 72 jam
   */
  async resendStaffInvitation(
    shopId: string,
    inviteId: string,
    actor: ActorContext,
  ) {
    const { shop, limits } = await this.getShopAndLimits(shopId);

    const invitation = await this.prisma.shopStaffInvitation.findFirst({
      where: { id: inviteId, shopId },
    });

    if (!invitation) {
      throw new NotFoundAppException('Undangan staf tidak ditemukan', ErrorCode.NOT_FOUND);
    }

    if (invitation.status === StaffInvitationStatus.ACCEPTED) {
      throw new BadRequestAppException(
        'Undangan ini sudah diterima oleh staf dan tidak dapat dikirim ulang',
        ErrorCode.BAD_REQUEST,
      );
    }

    // Generate token baru dan tanggal kedaluwarsa baru
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + limits.inviteExpiryHours * 60 * 60 * 1000);

    const updated = await this.prisma.shopStaffInvitation.update({
      where: { id: inviteId },
      data: {
        tokenHash,
        expiresAt,
        status: StaffInvitationStatus.PENDING,
      },
    });

    const b2bUrl =
      this.configService.get<string>('B2B_FRONTEND_URL') ||
      'http://localhost:4000';
    const inviteUrl = `${b2bUrl}/accept-invite?token=${rawToken}`;

    // Emit event email ke Mailtrap
    this.eventEmitter.emit('user.staff_invited', {
      userId: 'pending',
      email: invitation.email,
      shopId,
      shopName: shop.name,
      roleName: invitation.roleId,
      firstName: invitation.name || invitation.email.split('@')[0],
      inviteUrl,
      expiresAt: expiresAt.toISOString(),
      inviterName: actor.name || 'Pemilik Toko',
      inviteId: updated.id,
      timestamp: new Date().toISOString(),
    });

    // Emit audit log
    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'STAFF_INVITATION_RESENT',
      targetType: 'STAFF_INVITATION',
      targetId: updated.id,
      targetLabel: updated.email,
      summary: `Mengirim ulang undangan staf ke ${updated.email} dengan batas waktu baru`,
      diff: {
        expiresAt: { before: invitation.expiresAt.toISOString(), after: expiresAt.toISOString() },
      },
    });

    return {
      message: 'Undangan staf berhasil diperbarui dan dikirim ulang',
      invitation: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        roleName: updated.roleId,
        expiresAt: updated.expiresAt,
        token: rawToken,
        inviteUrl,
      },
    };
  }

  /**
   * Mengubah status (misal SUSPENDED/ACTIVE) atau peran staf
   */
  async updateStaffMember(
    shopId: string,
    memberId: string,
    dto: UpdateStaffMemberDto,
    actor: ActorContext,
  ) {
    const member = await this.prisma.shopMember.findFirst({
      where: { id: memberId, shopId },
    });

    if (!member) {
      throw new NotFoundAppException('Anggota staf tidak ditemukan', ErrorCode.NOT_FOUND);
    }

    // Multi-tenant security isolation: Validasi peran baru harus valid untuk toko ini
    if (dto.roleName && dto.roleName !== member.roleNameSnapshot) {
      const availableRoles = await this.getAvailableRoles(shopId);
      const matchedRole = availableRoles.find((r) => r.name === dto.roleName);
      if (!matchedRole) {
        throw new BadRequestAppException(
          `Peran "${dto.roleName}" tidak valid atau tidak tersedia untuk toko Anda. Peran kustom toko lain tidak dapat digunakan.`,
          ErrorCode.BAD_REQUEST,
        );
      }
    }

    const updated = await this.prisma.shopMember.update({
      where: { id: memberId },
      data: {
        ...(dto.roleName
          ? {
              roleId: dto.roleName,
              roleNameSnapshot: dto.roleName,
            }
          : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });

    // Jika role berubah, sinkronkan tenant role di user module
    if (dto.roleName && dto.roleName !== member.roleNameSnapshot && this.userContract.assignTenantRole) {
      try {
        await this.userContract.revokeTenantRole?.(member.userId, member.roleNameSnapshot, shopId);
        await this.userContract.assignTenantRole({
          userId: member.userId,
          roleName: dto.roleName,
          tenantId: shopId,
        });
      } catch (err: any) {
        this.logger.warn(`Could not update tenant role in user module: ${err?.message}`);
      }
    }

    const diff = this.shopAuditPublisher.computeDiff(
      {
        roleName: member.roleNameSnapshot,
        status: member.status,
      },
      {
        roleName: updated.roleNameSnapshot,
        status: updated.status,
      },
    );

    if (diff && Object.keys(diff).length > 0) {
      this.shopAuditPublisher.emit({
        shopId,
        actor,
        category: 'STAFF',
        action: 'STAFF_UPDATED',
        targetType: 'SHOP_MEMBER',
        targetId: member.id,
        targetLabel: member.userId,
        summary: `Memperbarui data staf (${member.userId})`,
        diff,
      });
    }

    return updated;
  }

  /**
   * Menghapus staf dari toko
   */
  async removeStaffMember(shopId: string, memberId: string, actor: ActorContext) {
    const member = await this.prisma.shopMember.findFirst({
      where: { id: memberId, shopId },
    });

    if (!member) {
      throw new NotFoundAppException('Anggota staf tidak ditemukan', ErrorCode.NOT_FOUND);
    }

    await this.prisma.shopMember.delete({
      where: { id: memberId },
    });

    try {
      if (this.userContract.revokeTenantRole) {
        await this.userContract.revokeTenantRole(member.userId, member.roleNameSnapshot, shopId);
      }
    } catch (err: any) {
      this.logger.warn(`Could not revoke tenant role from user module: ${err?.message}`);
    }

    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'STAFF_REMOVED',
      targetType: 'SHOP_MEMBER',
      targetId: memberId,
      targetLabel: member.userId,
      summary: `Memberhentikan staf (${member.userId}) dari toko`,
      diff: {
        status: { before: member.status, after: 'DELETED' },
      },
    });

    return { message: 'Anggota staf berhasil diberhentikan dari toko' };
  }

  /**
   * Log Aktivitas Toko dengan filter dan pagination
   */
  async getActivityLogs(shopId: string, query: ActivityLogQueryDto) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { shopId };

    if (query.category) {
      where.category = query.category;
    }

    if (query.actorUserId) {
      where.actorUserId = query.actorUserId;
    }

    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) where.createdAt.gte = new Date(query.startDate);
      if (query.endDate) {
        const end = new Date(query.endDate);
        if (query.endDate.length <= 10) {
          end.setHours(23, 59, 59, 999);
        }
        where.createdAt.lte = end;
      }
    } else {
      // Default: 30 hari terakhir agar query terarah dan tidak membebani database
      const defaultStart = new Date();
      defaultStart.setDate(defaultStart.getDate() - 30);
      defaultStart.setHours(0, 0, 0, 0);
      where.createdAt = { gte: defaultStart };
    }

    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.OR = [
        { action: { contains: term, mode: 'insensitive' } },
        { targetLabel: { contains: term, mode: 'insensitive' } },
        { actorNameSnapshot: { contains: term, mode: 'insensitive' } },
        { actorEmailSnapshot: { contains: term, mode: 'insensitive' } },
      ];
    }

    const [logs, total] = await Promise.all([
      this.prisma.shopActivityLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.shopActivityLog.count({ where }),
    ]);

    return {
      items: logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Ekspor Log Aktivitas ke CSV / Excel (Buffer in-memory, zero file in MinIO)
   */
  async exportActivityLogs(shopId: string, query: ActivityLogQueryDto, format: 'xlsx' | 'csv') {
    const { shop } = await this.getShopAndLimits(shopId);

    const where: any = { shopId };
    if (query.category) where.category = query.category;
    if (query.actorUserId) where.actorUserId = query.actorUserId;
    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) where.createdAt.gte = new Date(query.startDate);
      if (query.endDate) {
        const end = new Date(query.endDate);
        if (query.endDate.length <= 10) {
          end.setHours(23, 59, 59, 999);
        }
        where.createdAt.lte = end;
      }
    } else {
      // Default: 30 hari terakhir agar query terarah dan tidak membebani database
      const defaultStart = new Date();
      defaultStart.setDate(defaultStart.getDate() - 30);
      defaultStart.setHours(0, 0, 0, 0);
      where.createdAt = { gte: defaultStart };
    }

    const logs = await this.prisma.shopActivityLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });

    const columns = [
      { key: 'createdAt', header: 'Waktu (WIB)', width: 22 },
      { key: 'actorNameSnapshot', header: 'Nama Pelaku', width: 24 },
      { key: 'actorEmailSnapshot', header: 'Email Pelaku', width: 26 },
      { key: 'actorRoleSnapshot', header: 'Peran', width: 18 },
      { key: 'category', header: 'Kategori', width: 15 },
      { key: 'action', header: 'Aksi', width: 25 },
      { key: 'targetLabel', header: 'Keterangan Target', width: 35 },
      { key: 'ipAddress', header: 'Alamat IP', width: 18 },
    ];

    const data = logs.map((log) => ({
      ...log,
      createdAt: new Date(log.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
    }));

    return this.reportExporter.buildReportBuffer({
      title: `Log Aktivitas Toko - ${shop.name}`,
      subtitle: `Periode: ${query.startDate || 'Semua'} s/d ${query.endDate || 'Sekarang'}`,
      columns,
      data,
      format,
      filenamePrefix: `AuditLog_${shop.name.replace(/\s+/g, '_')}`,
    });
  }

  /**
   * Mengambil Konteks Sesi Toko & Staf (untuk Seller Centre Frontend)
   */
  async getShopContext(userId: string, currentShopId?: string) {
    await this.assertNotPlatformAdminOrStaff(userId);

    // 1. Cek apakah user adalah owner sebuah toko
    const ownedShop = await this.prisma.shop.findUnique({
      where: { userId },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        status: true,
        maxStaffQuota: true,
        maxCustomRolesQuota: true,
      },
    });

    // 2. Ambil semua keanggotaan staf yang aktif untuk user ini
    const staffMemberships = await this.prisma.shopMember.findMany({
      where: {
        userId,
        status: ShopMemberStatus.ACTIVE,
      },
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            status: true,
            maxStaffQuota: true,
            maxCustomRolesQuota: true,
          },
        },
      },
    });

    // Kumpulkan daftar toko yang dapat diakses pengguna
    const accessibleShops: Array<{
      shopId: string;
      shopName: string;
      shopSlug: string;
      logoUrl: string | null;
      status: string;
      isOwner: boolean;
      roleName: string;
      permissions: string[];
    }> = [];

    if (ownedShop) {
      accessibleShops.push({
        shopId: ownedShop.id,
        shopName: ownedShop.name,
        shopSlug: ownedShop.slug,
        logoUrl: ownedShop.logoUrl,
        status: ownedShop.status,
        isOwner: true,
        roleName: 'Vendor Owner',
        permissions: VENDOR_PRESET_ROLES['Vendor Owner'].permissions,
      });
    }

    for (const membership of staffMemberships) {
      accessibleShops.push({
        shopId: membership.shop.id,
        shopName: membership.shop.name,
        shopSlug: membership.shop.slug,
        logoUrl: membership.shop.logoUrl,
        status: membership.shop.status,
        isOwner: false,
        roleName: membership.roleNameSnapshot,
        permissions: resolvePermissionsForRole(membership.roleNameSnapshot),
      });
    }

    if (accessibleShops.length === 0) {
      return {
        hasShop: false,
        activeShop: null,
        accessibleShops: [],
      };
    }

    // Tentukan active shop
    let activeShop = accessibleShops[0];
    if (currentShopId) {
      const matched = accessibleShops.find((s) => s.shopId === currentShopId);
      if (matched) activeShop = matched;
    }

    const limits = await this.platformSettingsContract.getEffectiveShopLimits();

    return {
      hasShop: true,
      activeShop: {
        ...activeShop,
        limits,
      },
      accessibleShops,
    };
  }

  /**
   * Mengambil daftar peran yang tersedia untuk toko ini.
   * Multi-tenant security isolation: Mengembalikan 4 preset sistem + peran kustom yang HANYA milik shopId ini.
   */
  async getAvailableRoles(shopId: string) {
    const presets = Object.values(VENDOR_PRESET_ROLES).map((p) => ({
      ...p,
      isCustom: false,
      tenantId: null,
      id: p.name,
    }));

    // Fetch custom roles strictly scoped to this shopId
    let customRoles: any[] = [];
    try {
      const fetched = await this.userContract.getTenantCustomRoles(shopId);
      customRoles = fetched.map((cr) => ({
        name: cr.name,
        category: 'CUSTOM' as const,
        description: cr.description || 'Peran khusus toko Anda',
        isSystem: false,
        isCustom: true,
        tenantId: shopId,
        id: cr.id,
        permissions: cr.permissions,
      }));
    } catch (err: any) {
      this.logger.warn(`Could not load custom roles for shop ${shopId}: ${err?.message}`);
    }

    return [...presets, ...customRoles];
  }

  /**
   * Membuat peran kustom baru khusus untuk toko yang bersangkutan.
   * Multi-tenant security isolation: Peran ini hanya ada dan hanya berlaku pada shopId ini.
   */
  async createCustomRole(
    shopId: string,
    dto: CreateCustomRoleDto,
    actor: ActorContext,
  ) {
    const { shop, limits } = await this.getShopAndLimits(shopId);

    // 1. Cek kuota peran kustom toko
    const maxQuota = shop.maxCustomRolesQuota ?? limits.maxCustomRoles;
    const existingCustomRoles = await this.userContract.getTenantCustomRoles(shopId);
    if (existingCustomRoles.length >= maxQuota) {
      throw new BadRequestAppException(
        `Batas kuota peran kustom toko Anda (${maxQuota} peran) telah tercapai. Hapus peran lama atau hubungi Admin Platform untuk menambah kuota.`,
        ErrorCode.BAD_REQUEST,
        { currentCount: existingCustomRoles.length, maxQuota },
      );
    }

    // 2. Cegah penggunaan nama peran sistem
    const reservedNames = [
      'Vendor Owner',
      'Admin Toko',
      'Operasional Gudang',
      'Layanan Pelanggan',
      'Keuangan Toko',
      'Super Admin',
      'Admin',
      'Customer',
    ];
    if (reservedNames.some((r) => r.toLowerCase() === dto.name.toLowerCase().trim())) {
      throw new BadRequestAppException(
        `Nama peran "${dto.name}" adalah nama peran sistem yang dilindungi dan tidak dapat digunakan.`,
        ErrorCode.BAD_REQUEST,
      );
    }

    // 3. Validasi whitelist hak akses yang diizinkan untuk peran vendor
    const ALLOWED_VENDOR_PERMISSIONS = [
      'shop:read',
      'shop:update',
      'shop:courier:manage',
      'product:read',
      'product:create',
      'product:update',
      'product:delete',
      'order:read',
      'order:process',
      'order:ship',
      'order:cancel',
      'promotion:manage',
      'chat:read',
      'chat:reply',
      'wallet:read',
      'wallet:withdrawal:request',
      'report:read',
    ];

    const forbidden = dto.permissions.filter((p) => !ALLOWED_VENDOR_PERMISSIONS.includes(p));
    if (forbidden.length > 0) {
      throw new BadRequestAppException(
        `Izin berikut tidak diizinkan untuk peran toko: ${forbidden.join(', ')}`,
        ErrorCode.BAD_REQUEST,
      );
    }

    // 4. Buat role pada user module dengan tenantId = shopId
    const newRole = await this.userContract.createTenantCustomRole({
      tenantId: shopId,
      name: dto.name,
      description: dto.description,
      permissions: dto.permissions,
    });

    // 5. Audit log
    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'CUSTOM_ROLE_CREATED',
      targetType: 'CUSTOM_ROLE',
      targetId: newRole.id,
      targetLabel: newRole.name,
      summary: `Membuat peran khusus baru "${newRole.name}" dengan ${newRole.permissions.length} hak akses`,
      diff: {
        name: { before: null, after: newRole.name },
        permissions: { before: null, after: newRole.permissions },
      },
    });

    return {
      message: 'Peran kustom berhasil dibuat untuk toko Anda',
      role: {
        ...newRole,
        category: 'CUSTOM',
        isCustom: true,
      },
    };
  }

  /**
   * Memperbarui peran kustom toko.
   * Multi-tenant security isolation: Hanya dapat mengedit peran kustom milik toko sendiri.
   */
  async updateCustomRole(
    shopId: string,
    roleId: string,
    dto: UpdateCustomRoleDto,
    actor: ActorContext,
  ) {
    const { shop } = await this.getShopAndLimits(shopId);

    // Reserved names check
    if (dto.name) {
      const reservedNames = [
        'Vendor Owner',
        'Admin Toko',
        'Operasional Gudang',
        'Layanan Pelanggan',
        'Keuangan Toko',
        'Super Admin',
        'Admin',
        'Customer',
      ];
      if (reservedNames.some((r) => r.toLowerCase() === dto.name!.toLowerCase().trim())) {
        throw new BadRequestAppException(
          `Nama peran "${dto.name}" adalah nama peran sistem yang dilindungi dan tidak dapat digunakan.`,
          ErrorCode.BAD_REQUEST,
        );
      }
    }

    // Whitelist check
    if (dto.permissions && dto.permissions.length > 0) {
      const ALLOWED_VENDOR_PERMISSIONS = [
        'shop:read',
        'shop:update',
        'shop:courier:manage',
        'product:read',
        'product:create',
        'product:update',
        'product:delete',
        'order:read',
        'order:process',
        'order:ship',
        'order:cancel',
        'promotion:manage',
        'chat:read',
        'chat:reply',
        'wallet:read',
        'wallet:withdrawal:request',
        'report:read',
      ];
      const forbidden = dto.permissions.filter((p) => !ALLOWED_VENDOR_PERMISSIONS.includes(p));
      if (forbidden.length > 0) {
        throw new BadRequestAppException(
          `Izin berikut tidak diizinkan untuk peran toko: ${forbidden.join(', ')}`,
          ErrorCode.BAD_REQUEST,
        );
      }
    }

    const updated = await this.userContract.updateTenantCustomRole(shopId, roleId, dto);

    // Sinkronisasi cascade nama peran jika nama peran diubah
    if (updated.previousName && updated.previousName !== updated.name) {
      await this.prisma.shopMember.updateMany({
        where: { shopId, roleNameSnapshot: updated.previousName },
        data: { roleNameSnapshot: updated.name },
      });

      await this.prisma.shopStaffInvitation.updateMany({
        where: { shopId, roleId: updated.previousName, status: StaffInvitationStatus.PENDING },
        data: { roleId: updated.name },
      });
    }

    // Audit log
    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'CUSTOM_ROLE_UPDATED',
      targetType: 'CUSTOM_ROLE',
      targetId: updated.id,
      targetLabel: updated.name,
      summary: `Memperbarui peran khusus "${updated.name}"`,
      diff: {
        name: { before: null, after: updated.name },
        permissions: { before: null, after: updated.permissions },
      },
    });

    return {
      message: `Peran kustom "${updated.name}" berhasil diperbarui`,
      role: {
        ...updated,
        category: 'CUSTOM',
        isCustom: true,
      },
    };
  }

  /**
   * Menghapus peran kustom toko.
   * Multi-tenant security isolation: Hanya dapat menghapus peran kustom milik toko sendiri.
   */
  async deleteCustomRole(
    shopId: string,
    roleId: string,
    actor: ActorContext,
  ) {
    const customRoles = await this.userContract.getTenantCustomRoles(shopId);
    const targetRole = customRoles.find((r) => r.id === roleId || r.name === roleId);
    if (!targetRole) {
      throw new NotFoundAppException(
        'Peran kustom tidak ditemukan pada toko Anda atau bukan milik toko ini.',
        ErrorCode.NOT_FOUND,
      );
    }

    // Cek apakah ada pegawai aktif yang sedang memakai role ini
    const activeCount = await this.prisma.shopMember.count({
      where: { shopId, roleNameSnapshot: targetRole.name, status: ShopMemberStatus.ACTIVE },
    });
    if (activeCount > 0) {
      throw new BadRequestAppException(
        `Peran "${targetRole.name}" tidak dapat dihapus karena masih digunakan oleh ${activeCount} pegawai aktif. Ubah peran pegawai terlebih dahulu.`,
        ErrorCode.BAD_REQUEST,
      );
    }

    // Cek apakah ada undangan pending yang memakai role ini
    const pendingCount = await this.prisma.shopStaffInvitation.count({
      where: { shopId, roleId: targetRole.name, status: StaffInvitationStatus.PENDING },
    });
    if (pendingCount > 0) {
      throw new BadRequestAppException(
        `Peran "${targetRole.name}" masih ditugaskan pada ${pendingCount} undangan tertunda. Batalkan undangan terlebih dahulu.`,
        ErrorCode.BAD_REQUEST,
      );
    }

    await this.userContract.deleteTenantCustomRole(shopId, targetRole.id);

    this.shopAuditPublisher.emit({
      shopId,
      actor,
      category: 'STAFF',
      action: 'CUSTOM_ROLE_DELETED',
      targetType: 'CUSTOM_ROLE',
      targetId: targetRole.id,
      targetLabel: targetRole.name,
      summary: `Menghapus peran kustom "${targetRole.name}" dari toko`,
      diff: {
        name: { before: targetRole.name, after: null },
      },
    });

    return {
      message: `Peran kustom "${targetRole.name}" berhasil dihapus dari toko Anda`,
    };
  }
}
