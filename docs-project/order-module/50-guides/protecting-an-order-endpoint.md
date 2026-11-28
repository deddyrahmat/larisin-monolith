---
title: Panduan Memproteksi Endpoint Order (RBAC, Hybrid Guard & DTO)
module: order-module
doc_type: guide
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/exceptions/app.exception.ts
---

# Panduan Memproteksi Endpoint Order (RBAC, Hybrid Guard & DTO)

Panduan praktis *copy-paste* untuk developer yang menambahkan atau memodifikasi endpoint di `OrderModule`. Seluruh resep mengikuti standar arsitektur **Larisin Monolith 2026**:

- **Tanpa `any`** pada `@Req()`, `@Body()`, maupun payload user.
- **Tanpa bungkus manual `{ success: true, data }`** di controller — kembalikan *plain object* atau DTO agar `ResponseInterceptor` otomatis menambahkan envelope standar (`success`, `statusCode`, `message`, `data`, `error`, `meta`).
- **Gunakan `AppException` (`ForbiddenAppException`, `BadRequestAppException`, `NotFoundAppException`)** bersama `ErrorCode` terstruktur.

## 1. Resep 1: Endpoint Milik Pembeli (Buyer-Owned Resource Check)

Digunakan untuk rute B2C seperti melihat detail `ParentOrder`, membatalkan pesanan, menyelesaikan pesanan, atau mengajukan komplain. **Aturan emas**: jangan pernah mempercayai `userId` dari `@Query()` atau `@Body()` — selalu ambil dari `actor.userId` (yang diekstrak dari JWT terverifikasi oleh `JwtAuthGuard` dan `@CurrentActor()`).

```ts
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import {
  CurrentActor,
  type ActorContext,
} from '../../../core/decorators/current-actor.decorator.js';
import {
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class BuyerOrderExampleController {
  constructor(private readonly prisma: OrderPrismaService) {}

  @Get('parent/:parentOrderId/invoice')
  async getBuyerInvoice(
    @Param('parentOrderId') parentOrderId: string,
    @CurrentActor() actor: ActorContext,
  ) {
    const parentOrder = await this.prisma.parentOrder.findUnique({
      where: { id: parentOrderId },
      include: { subOrders: { include: { items: true } } },
    });

    if (!parentOrder) {
      throw new NotFoundAppException(
        'Pesanan tidak ditemukan',
        ErrorCode.ORDER_NOT_FOUND,
        { parentOrderId },
      );
    }

    // Verifikasi kepemilikan ketat (anti-IDOR)
    if (parentOrder.userId !== actor.userId) {
      throw new ForbiddenAppException(
        'Akses ditolak: Anda hanya dapat mengakses pesanan milik Anda sendiri',
        ErrorCode.FORBIDDEN,
        { parentOrderId },
      );
    }

    // Kembalikan data langsung; ResponseInterceptor membungkus JSON envelope secara otomatis
    return {
      parentOrderId: parentOrder.id,
      status: parentOrder.status,
      totalAmount: Number(parentOrder.totalAmount),
      subOrdersCount: parentOrder.subOrders.length,
    };
  }
}
```

---

## 2. Resep 2: Endpoint Pesanan Tenant Toko (`isTenantSpecific: true`)

Digunakan pada rute yang memiliki `:shopId` di URL (`/api/v1/shops/:shopId/*`). Dengan `isTenantSpecific: true`, `PermissionsGuard` otomatis:

1. Memblokir seluruh Admin/Staf Platform (**Strict Portal Segregation**).
2. Mengekstrak `shopId` dari `req.params.shopId` dan memverifikasi klaim `tenant_permissions[shopId]`.

```ts
import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { ParentOrderService } from '../service/parent-order.service.js';
import { ShopOrdersQueryDto } from '../dto/report-query.dto.js';

@Controller('shops')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class TenantOrderExampleController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  @Get(':shopId/orders')
  @RequirePermissions({ action: 'order:read', isTenantSpecific: true })
  async listShopOrders(
    @Param('shopId') shopId: string,
    @Query() query: ShopOrdersQueryDto,
  ) {
    return this.parentOrderService.getShopOrders(shopId, query);
  }
}
```

---

## 3. Resep 3: Hybrid Guard pada Rute `SubOrder` Tanpa `:shopId` di URL

Saat URL hanya memuat `:id` (`subOrderId`), `PermissionsGuard` belum mengetahui toko pemilik *sub-order* tersebut. Terapkan pola **2 lapis** seperti pada `VendorSubOrderController` + `ParentOrderService`:

1. **Lapis 1 (Controller)**: Pasang `@RequirePermissions({ action: '...', isTenantSpecific: false })` sebagai *pre-filter*.
2. **Lapis 2 (Service)**: Muat `subOrder.shopId` dari database, periksa `actor.tenantPermissions?.[subOrder.shopId]`, dan lakukan *live fallback* ke `USER_CONTRACT.validateUserPermissions(...)` bila JWT tidak memuat klaim terbaru.

```ts
import {
  Body,
  Controller,
  Inject,
  Injectable,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  CurrentActor,
  type ActorContext,
} from '../../../core/decorators/current-actor.decorator.js';
import {
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  USER_CONTRACT,
  type IUserContract,
} from '../../user/contract/user.contract.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { UpdateSubOrderStatusDto } from './update-sub-order-status.dto.js';

@Injectable()
export class HybridSubOrderGuardService {
  constructor(
    private readonly prisma: OrderPrismaService,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
  ) {}

  async assertVendorSubOrderAccess(
    subOrderId: string,
    requiredPermission: 'order:read' | 'order:process' | 'order:ship' | 'order:cancel',
    actor: ActorContext,
  ) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
    });

    if (!subOrder) {
      throw new NotFoundAppException(
        'SubOrder tidak ditemukan',
        ErrorCode.ORDER_NOT_FOUND,
        { subOrderId },
      );
    }

    let hasShopPermission =
      actor.tenantPermissions?.[subOrder.shopId]?.includes(requiredPermission) ??
      false;

    // Fallback live ke UserModule apabila token JWT belum direfresh setelah perubahan role staf
    if (!hasShopPermission && actor.userId) {
      const validation = await this.userContract.validateUserPermissions(
        actor.userId,
        [requiredPermission],
        subOrder.shopId,
      );
      hasShopPermission = validation.is_authorized;
    }

    if (!hasShopPermission) {
      throw new ForbiddenAppException(
        `Akses ditolak: izin "${requiredPermission}" pada toko ${subOrder.shopId} diperlukan`,
        ErrorCode.INSUFFICIENT_PERMISSION,
        { subOrderId, shopId: subOrder.shopId, required: requiredPermission },
      );
    }

    return subOrder;
  }
}

@Controller('orders/suborder')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class HybridSubOrderExampleController {
  constructor(private readonly guardService: HybridSubOrderGuardService) {}

  @Put(':id/status')
  @RequirePermissions(
    { action: 'order:process', isTenantSpecific: false },
    { action: 'order:ship', isTenantSpecific: false },
  )
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateSubOrderStatusDto,
    @CurrentActor() actor: ActorContext,
  ) {
    const requiredPerm = dto.status === 'SHIPPED' ? 'order:ship' : 'order:process';
    const subOrder = await this.guardService.assertVendorSubOrderAccess(
      id,
      requiredPerm,
      actor,
    );

    return {
      subOrderId: subOrder.id,
      shopId: subOrder.shopId,
      nextStatus: dto.status,
    };
  }
}
```

> [!IMPORTANT] Jangan Cek `user?.shopId`!
> Selalu verifikasi kepemilikan terhadap `actor.tenantPermissions?.[subOrder.shopId]` (atau `userContract.validateUserPermissions`) — **jangan pernah** mengandalkan `subOrder.shopId === user?.shopId` karena pemilik/staf multi-toko menyimpan izin mereka di peta `tenant_permissions[shopId]`.

---

## 4. Resep 4: Endpoint Global Admin (`order:manage_all` / `setting:manage`)

Untuk endpoint panel Admin (`/api/v1/admin/*`), gunakan **hanya *Global Permissions*** yang spesifik dan **jangan** mencampurkan tenant permission seperti `report:read` di dalam dekorator `@RequirePermissions`:

```ts
import { Body, Controller, Post, Param, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  CurrentActor,
  type ActorContext,
} from '../../../core/decorators/current-actor.decorator.js';
import { MediateSubOrderDisputeDto } from '../dto/dispute.dto.js';
import { ParentOrderService } from '../service/parent-order.service.js';
import { SettingsService } from '../service/settings.service.js';
import { UpdatePlatformSettingsDto } from './update-platform-settings.dto.js';

@Controller('admin')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminOrderExampleController {
  constructor(
    private readonly parentOrderService: ParentOrderService,
    private readonly settingsService: SettingsService,
  ) {}

  @Post('orders/suborder/:id/dispute/mediate')
  @RequirePermissions({ action: 'order:manage_all' })
  async mediateDispute(
    @Param('id') id: string,
    @Body() dto: MediateSubOrderDisputeDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.parentOrderService.mediateSubOrderDispute(
      { id: actor.userId },
      id,
      dto,
    );
  }

  @Put('settings')
  @RequirePermissions({ action: 'setting:manage' })
  async updateSettings(@Body() dto: UpdatePlatformSettingsDto) {
    return this.settingsService.updateSettings(dto);
  }
}
```

---

## 5. Resep 5: Pola Revenue Masking (`VendorDashboardController`)

Apabila sebuah endpoint harus bisa diakses oleh staf gudang/CS (`order:read`) **sekaligus** melindungi angka keuangan toko untuk peran berizin `report:read`, lakukan masking secara eksplisit di controller menggunakan `CurrentActor`:

```ts
@RequirePermissions({ action: 'order:read', isTenantSpecific: true })
@Get(':shopId/dashboard/stats')
async getVendorDashboardStats(
  @Param('shopId') shopId: string,
  @CurrentActor() actor: ActorContext,
) {
  const stats = await this.parentOrderService.getVendorDashboardStats(shopId);
  const hasReportPerm =
    Boolean(actor.isOwner) ||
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
```

---

## 6. Resep 6: Validasi Input Ketat dengan DTO `class-validator`

Hindari anti-pattern `@Body() data: any` (seperti yang masih ada di `SettingsController` dan `VoucherController.validateVoucher`). Buat kelas DTO dengan dekorator `class-validator` sehingga global `ValidationPipe` otomatis menolak input rusak atau properti asing dengan HTTP `400 Bad Request`:

```ts
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class UpdateSubOrderStatusDto {
  @IsString()
  @IsIn(['PROCESSING', 'PACKED', 'SHIPPED'], {
    message: 'Status vendor hanya boleh PROCESSING, PACKED, atau SHIPPED',
  })
  status!: 'PROCESSING' | 'PACKED' | 'SHIPPED';

  @ValidateIf((dto: UpdateSubOrderStatusDto) => dto.status === 'SHIPPED')
  @IsString()
  @IsNotEmpty({ message: 'Nomor resi wajib diisi saat status SHIPPED' })
  @MaxLength(64)
  trackingNumber?: string;
}

export class UpdatePlatformSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  platformName?: string;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  commissionRate?: number;

  @IsOptional()
  @IsNumber()
  @Min(10000)
  minWithdrawal?: number;

  @IsOptional()
  @IsBoolean()
  maintenanceMode?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  maxStaffPerShop?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxCustomRolesPerShop?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  staffInviteExpiryHours?: number;

  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(3650)
  shopAuditRetentionDays?: number;
}
```

## Referensi Terkait

- [40-security/permission-catalog.md](../40-security/permission-catalog.md) — Daftar otoritatif seluruh Global & Tenant Permissions.
- [40-security/security-controls.md](../40-security/security-controls.md) — Daftar celah keamanan aktual (P0–P3) untuk dihindari.
- [50-guides/common-pitfalls.md](./common-pitfalls.md) — Ringkasan `SALAH` vs `BENAR` pola pemrograman `OrderModule`.
