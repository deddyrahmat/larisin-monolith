---
title: Panduan Mengamankan Endpoint (Guard, Decorator & Rate Limit)
module: user-module
doc_type: how-to
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/optional-jwt-auth.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/common/decorators/current-user.decorator.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/auth/auth.module.ts
  - src/modules/auth/auth.service.ts
  - src/modules/user/controller/user-media.controller.ts
---

# Panduan Mengamankan Endpoint (Guard, Decorator & Rate Limit)

Panduan resep (*cookbook*) siap pakai bagi engineer saat membangun controller NestJS baru di Larisin Monolith. Seluruh contoh mematuhi 3 aturan emas:

1. **Jangan membungkus `{ success: true }` secara manual** di controller — kembalikan langsung objek domain/entity (atau `{ data, meta }` untuk paginasi) agar `ResponseInterceptor` membungkusnya secara konsisten.
2. **Gunakan `@CurrentUser()` atau `@CurrentActor()`** yang *type-safe* — hindari `@Req() req: any`.
3. **Gunakan DTO bertipe dengan `class-validator`** — `ValidationPipe({ whitelist: true, transform: true })` di `src/main.ts` otomatis membuang field liar hanya jika DTO memiliki decorator validasi.

## 1. Resep 1 — Auth-Only (`JwtAuthGuard`)

Gunakan saat endpoint membutuhkan pengguna login (pembeli, penjual, atau admin) tanpa syarat permission RBAC khusus. `JwtAuthGuard` membaca token dari `Authorization: Bearer <token>` atau cookie `HttpOnly` (`lrs_b2c_at` / `lrs_b2b_at` sesuai header `X-Client-App`) sekaligus memvalidasi `typ === 'access'` dan kecocokan `aud`.

```ts
import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';

@Controller('my-account')
@UseGuards(JwtAuthGuard)
export class MyAccountController {
  @Get('summary')
  getSummary(@CurrentUser() user: AuthUser) {
    // Kembalikan data domain murni; ResponseInterceptor otomatis membungkus ke ApiResponse<T>
    return {
      userId: user.sub,
      email: user.email,
      primaryRole: user.primaryRole,
    };
  }
}
```

## 2. Resep 2 — Optional Auth / Guest + Authenticated (`OptionalJwtAuthGuard`)

Gunakan untuk endpoint publik yang perilakunya diperkaya saat pengguna sedang login (contoh: halaman produk yang menampilkan flag `isWishlisted`, atau silent probe `GET /api/v1/auth/session`). Guard ini **tidak pernah** melempar `401` ketika cookie/token kosong atau kedaluwarsa; `user` akan bernilai `undefined`.

```ts
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';

@Controller('catalog')
export class CatalogController {
  @Get('products/:slug')
  @UseGuards(OptionalJwtAuthGuard)
  async getProductDetail(
    @Param('slug') slug: string,
    @CurrentUser() user?: AuthUser,
  ) {
    const viewerId = user?.sub ?? null;
    return {
      slug,
      viewerId,
      isAuthenticated: Boolean(viewerId),
    };
  }
}
```

## 3. Resep 3 — Global RBAC (Endpoint Admin Panel)

Selalu pasang `JwtAuthGuard` **sebelum** `PermissionsGuard` karena `PermissionsGuard` membaca `request.user` yang diisi oleh `JwtAuthGuard`.

```ts
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../core/guards/require-permissions.decorator.js';

export class AdminReportQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

@Controller('admin/reports')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminReportController {
  // Beberapa argumen pada @RequirePermissions menggunakan logika OR (salah satu terpenuhi)
  @Get('financials')
  @RequirePermissions(
    { action: 'report:read_all' },
    { action: 'report:export_all' },
  )
  async getFinancialReports(@Query() query: AdminReportQueryDto) {
    return {
      data: [],
      meta: { page: query.page, limit: query.limit, total: 0 },
    };
  }
}
```

## 4. Resep 4 — Tenant RBAC (Endpoint Seller Center)

Untuk seluruh endpoint operasional toko, **wajib** menyertakan `isTenantSpecific: true` pada `@RequirePermissions()`. `PermissionsGuard.extractShopId()` (`src/core/guards/permissions.guard.ts:113-121`) **hanya** mengekstrak `shopId` dengan prioritas:

1. `request.params.shopId`
2. `request.body.shopId`
3. Header `x-shop-id`

> **Perhatian Penting untuk Junior Developer**: `extractShopId()` **TIDAK** membaca `request.query.shopId` maupun header `x-tenant-id`. Jika rute `isTenantSpecific: true` dipanggil **tanpa** `shopId` di 3 sumber di atas, `PermissionsGuard` (`permissions.guard.ts:80-90`) **TIDAK fail-closed** melainkan jatuh ke **Langkah 5 Any-Tenant Fallback** (`Object.values(tenantPermissions)`), yang meloloskan pengguna jika ia memiliki izin tersebut di *salah satu* tokonya. Oleh karena itu, selalu letakkan `:shopId` di path parameter atau validasi kepemilikan `shopId` secara eksplisit di controller/service!

Gunakan `@CurrentActor()` (`ActorContext`) jika Anda juga membutuhkan metadata audit siap pakai (`userId`, `email`, `name`, `roleName`, `shopId`, `isOwner`, `ipAddress` anti-spoofing, `userAgent`, `traceId`).

```ts
import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsString, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../core/decorators/current-actor.decorator.js';

export class CreateShopProductDto {
  @IsString()
  @MaxLength(150)
  name!: string;

  @IsInt()
  @Min(100)
  price!: number;
}

@Controller('shops/:shopId/products')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ShopProductsController {
  @Post()
  @RequirePermissions({ action: 'product:create', isTenantSpecific: true })
  async createProduct(
    @Param('shopId') shopId: string,
    @Body() dto: CreateShopProductDto,
    @CurrentActor() actor: ActorContext,
  ) {
    // PermissionsGuard sudah memverifikasi tenant_permissions[shopId] memuat
    // 'product:create', 'product:manage', atau 'shop:manage'.
    return {
      shopId,
      name: dto.name,
      price: dto.price,
      createdByUserId: actor.userId,
      traceId: actor.traceId,
    };
  }
}
```

> [!WARNING] Strict Portal Segregation & P0 Caveat Langkah 5 `PermissionsGuard`
> 1. **Admin Platform Diblokir Total di Rute Tenant**: Pada rute dengan `isTenantSpecific: true`, `PermissionsGuard` memeriksa `isPlatformAdminOrStaff(effectiveRole, user.global_permissions)` **pada langkah pertama**. Akun Admin/Staf Platform — **termasuk `SUPER_ADMIN`** — akan selalu ditolak dengan `403 INSUFFICIENT_PERMISSION`. Jangan pernah membuat bypass untuk `SUPER_ADMIN` di rute Seller Center; buat rute terpisah di bawah `/admin/*` dengan Global Permission (misal `product:manage_all`).
> 2. **Waspadai Permission Overlap pada Rute Global Admin (P0 Gap)**: Karena Langkah 5 (`permissions.guard.ts:108-110`) menelusuri `Object.values(tenantPermissions)` juga pada rute non-tenant, permission overlap (`promotion:manage`, `report:read`) saat ini memungkinkan `Vendor Owner` / `Admin Toko` lolos guard pada rute admin global (`/api/v1/admin/banners*`, `/api/v1/vouchers*`, `/api/v1/admin/reports/*`). Untuk rute admin global baru, **utamakan izin eksklusif platform berakhiran `_all`** (seperti `report:read_all`, `order:read_all`) dan pantau perbaikan P0 di [Kontrol Keamanan](../40-security/security-controls.md).

## 5. Resep 5 — Anti-IDOR Ownership Check (Resource Milik Sendiri)

Untuk endpoint self-service yang menerima `:id` atau `:userId` di URL, autentikasi saja tidak cukup — Anda **wajib** memastikan resource tersebut memang milik `currentUser.sub` agar User A tidak dapat membaca/mengubah data User B.

```ts
import { Controller, Delete, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  ForbiddenAppException,
  NotFoundAppException,
} from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';

@Controller('users/:userId/devices')
@UseGuards(JwtAuthGuard)
export class UserDeviceController {
  // Pola A: Validasi langsung parameter :userId terhadap JWT sub (seperti UserMediaController)
  @Delete(':deviceId')
  async revokeOwnDevice(
    @Param('userId') userId: string,
    @Param('deviceId') deviceId: string,
    @CurrentUser() currentUser: AuthUser,
  ) {
    const authUserId = currentUser.sub || currentUser.id;
    if (userId !== authUserId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki izin mengakses sumber daya pengguna lain.',
        ErrorCode.FORBIDDEN,
        { userId },
      );
    }

    // Pola B (di lapisan Service): selalu sertakan userId di klausa WHERE Prisma
    // const record = await this.prisma.address.findFirst({ where: { id, userId: authUserId } });
    // if (!record) throw new NotFoundAppException('Data tidak ditemukan', ErrorCode.NOT_FOUND);
    return { revokedDeviceId: deviceId };
  }
}
```

## 6. Resep 6 — Step-Up OTP Check (Operasi Sensitif)

Operasi berisiko tinggi (mengubah kata sandi, menambah rekening bank pencairan dana `wallet:bank:manage`, atau penarikan dana) wajib memverifikasi OTP 6 digit dengan `OtpPurpose.CRITICAL_OPERATION` (atau `OtpPurpose.WITHDRAWAL`) sebelum mengeksekusi mutasi:

```ts
import { Injectable } from '@nestjs/common';
import { OtpService } from '../notification/service/otp.service.js';
import { OtpPurpose } from '../notification/dto/otp.dto.js';
import { BadRequestAppException } from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';

@Injectable()
export class SensitiveActionService {
  constructor(private readonly otpService: OtpService) {}

  async executeCriticalMutation(userEmail: string, otpCode?: string) {
    if (!otpCode) {
      throw new BadRequestAppException(
        'Kode OTP verifikasi wajib diisi untuk melanjutkan tindakan sensitif ini.',
        ErrorCode.STEP_UP_OTP_REQUIRED,
      );
    }

    // Otomatis memvalidasi lockout, masa berlaku 5 menit, hash SHA-256 + timingSafeEqual,
    // dan menghapus OTP setelah berhasil (one-time use).
    await this.otpService.verifyOtp({
      identifier: userEmail,
      otp: otpCode,
      purpose: OtpPurpose.CRITICAL_OPERATION,
    });

    // Lanjutkan mutasi sensitif setelah OTP terverifikasi
    return { verified: true };
  }
}
```

## 7. Resep 7 — Override Tier Rate Limit (`@RateLimitTier` & `@SkipRateLimit`)

`ApiRateLimitGuard` sudah aktif global (`APP_GUARD`) dan mengklasifikasikan rute otomatis. Gunakan decorator override hanya ketika rute baru membutuhkan kuota lebih ketat atau pengecualian infrastruktur:

```ts
import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { IsString } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import {
  RateLimitTier,
  SkipRateLimit,
} from '../../core/security/api-rate-limit.guard.js';

class ClaimFlashVoucherDto {
  @IsString()
  voucherCode!: string;
}

@Controller('campaigns')
export class CampaignController {
  // Paksa tier transactional_write (30 req/menit) walau path tidak mengandung '/vouchers'
  @Post('flash-drop/claim')
  @UseGuards(JwtAuthGuard)
  @RateLimitTier('transactional_write')
  async claimFlashDrop(@Body() dto: ClaimFlashVoucherDto) {
    return { claimedCode: dto.voucherCode };
  }

  // Paksa tier auth_sensitive (25 req/menit) untuk endpoint verifikasi kredensial kustom
  @Post('pin/verify')
  @UseGuards(JwtAuthGuard)
  @RateLimitTier('auth_sensitive')
  async verifyPin() {
    return { valid: true };
  }

  // Hanya untuk health/readiness probe internal (jangan dipakai di endpoint bisnis!)
  @Get('internal-ping')
  @SkipRateLimit()
  ping() {
    return { status: 'ok' };
  }
}
```

## 8. Setup Import Modul NestJS

Agar `JwtAuthGuard` dan `OptionalJwtAuthGuard` dapat di-inject oleh NestJS DI container pada modul fitur Anda, **wajib impor `AuthModule`** (karena `JwtAuthGuard` bergantung pada `JwtService`, `ConfigService`, dan `AuthCookieService` yang diekspor oleh `AuthModule`):

```ts
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ShopProductsController } from './shop-products.controller.js';

@Module({
  imports: [
    AuthModule, // Menyediakan JwtAuthGuard, OptionalJwtAuthGuard, JwtModule, AuthCookieService
  ],
  controllers: [ShopProductsController],
  providers: [
    // PermissionsGuard hanya bergantung pada Reflector global — tidak perlu registrasi manual
    // ApiRateLimitGuard sudah terdaftar global sebagai APP_GUARD di AppModule
  ],
})
export class ShopProductsModule {}
```

## Referensi Terkait

- [Katalog Taksonomi Permission & Tata Kelola RBAC](../40-security/permission-catalog.md)
- [Kontrol Keamanan Siber & Rate Limiting](../40-security/security-controls.md)
- [Panduan Menambahkan Permission Baru](./adding-a-new-permission.md)
- [Jebakan Umum (Common Pitfalls)](./common-pitfalls.md)
