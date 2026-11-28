---
title: Panduan Melindungi Endpoint Vendor
module: vendor-module
doc_type: guide
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/common/decorators/current-user.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/vendor/presenter/shop.presenter.ts
---

# Panduan Melindungi Endpoint Vendor

Setiap endpoint baru di `VendorModule` wajib memilih kombinasi **Guard**, **Decorator**, **Presenter**, dan **DTO Validator** yang sesuai dengan kategori aksesnya. Jangan pernah mengembalikan `{ success: true, ... }` secara manual atau menggunakan tipe `any` pada handler baru — `ResponseInterceptor` otomatis membungkus respons ke dalam amplop standar platform (`{ success, statusCode, message, data, error, meta }`).

Untuk referensi umum proteksi endpoint di level platform, lihat pula [Panduan Melindungi Endpoint (User Module)](../../user-module/50-guides/protecting-an-endpoint.md).

## Ringkasan Pemilihan Guard & Decorator

| Kategori Endpoint | Guards Wajib | `@RequirePermissions` | Decorator Identitas |
| --- | --- | --- | --- |
| **1. Public Storefront** | Tidak ada | Tidak ada | Tidak ada (wajib lewat `toPublicShop()`) |
| **2. Seller Onboarding / Self-Service** | `JwtAuthGuard` | Tidak ada (wajib cek `assertNotPlatformAdminOrStaff`) | `@CurrentUser()` |
| **3. Tenant Shop Mutation** | `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard` | `{ action: '<perm>', isTenantSpecific: true }` | `@CurrentActor()` |
| **4. Finansial (Bank / Withdrawal)** | `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard` | `{ action: 'wallet:bank:manage' \| 'wallet:withdrawal:request', isTenantSpecific: true }` + Step-Up OTP | `@CurrentActor()` / `@CurrentUser()` |
| **5. Global Platform Admin** | `JwtAuthGuard`, `PermissionsGuard` | `{ action: 'vendor:verify' \| 'wallet:withdrawal:approve' }` (`isTenantSpecific` tidak diset) | `@CurrentUser()` |

---

## Resep 1: Public Storefront Endpoint

Endpoint yang dapat diakses pembeli tanpa login **harus** menyaring field sensitif (`documentKtpUrl`, `documentNpwpUrl`, `bankAccountNumber`, `wallet`) menggunakan presenter `toPublicShop()`.

```ts
import { Controller, Get, Param } from '@nestjs/common';
import { VendorService } from '../service/vendor.service.js';
import { toPublicShop } from '../presenter/shop.presenter.js';

@Controller('vendors')
export class VendorStorefrontController {
  constructor(private readonly vendorService: VendorService) {}

  @Get(':shopId/storefront')
  async getPublicStorefront(@Param('shopId') shopId: string) {
    const shop = await this.vendorService.getShopById(shopId);
    // Wajib melewati presenter agar KTP, NPWP, rekening bank, dan saldo tidak bocor
    return toPublicShop(shop);
  }
}
```

## Resep 2: Seller Onboarding & Self-Service Endpoint

Endpoint seperti `POST /vendors/register`, `GET /vendors/me/onboarding`, dan `POST /vendors/me/verification` belum memiliki `:shopId` di URL sehingga tidak memakai `ShopOwnershipGuard`. Namun, endpoint ini **wajib** menegakkan **Strict Portal Segregation** agar akun Admin/Staf Platform diblokir dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.

```ts
import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { VendorService } from '../service/vendor.service.js';

@Controller('vendors')
export class VendorSelfServiceController {
  constructor(private readonly vendorService: VendorService) {}

  @UseGuards(JwtAuthGuard)
  @Get('me/onboarding-checklist')
  async getMyChecklist(@CurrentUser() user: AuthUser) {
    if (isPlatformAdminOrStaff(user.primaryRole, user.global_permissions)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }

    return this.vendorService.getMyOnboarding(user.sub);
  }
}
```

> [!TIP] Pertahanan Berlapis (Defense-in-Depth)
> Selain mengecek klaim JWT di controller/guard, `VendorService` juga memanggil `await this.userContract.isPlatformAdminOrStaff(userId)` ke database `larisin_users` untuk mengantisipasi perubahan peran yang belum direfresh pada access token.

## Resep 3: Tenant Shop Mutation Endpoint

Untuk seluruh mutasi data milik toko spesifik (`:shopId`), gunakan trio `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard`, wajib sertakan `isTenantSpecific: true`, dan ambil konteks pelaku menggunakan `@CurrentActor()` untuk pencatatan `ShopActivityLog`.

```ts
import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { ShopOwnershipGuard } from '../guards/shop-ownership.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { UpdateShopDto } from '../dto/vendor.dto.js';
import { VendorService } from '../service/vendor.service.js';

@Controller('vendors')
export class VendorProfileController {
  constructor(private readonly vendorService: VendorService) {}

  @UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
  @RequirePermissions({ action: 'shop:update', isTenantSpecific: true })
  @Patch(':shopId/profile')
  async updateShopProfile(
    @Param('shopId') shopId: string,
    @Body() dto: UpdateShopDto,
    @CurrentActor() actor: ActorContext,
  ) {
    const updatedShop = await this.vendorService.updateShop(shopId, dto, actor);
    return {
      message: 'Profil toko berhasil diperbarui',
      data: updatedShop,
    };
  }
}
```

Mengapa `isTenantSpecific: true` sangat krusial?

1. Mengunci pemeriksaan izin hanya pada `user.tenant_permissions[shopId]` (mencegah staf Toko A memodifikasi Toko B) — **dengan syarat `extractShopId()` menemukan `shopId`** di `params.shopId`, `body.shopId`, atau header `x-shop-id`.
2. Memblokir `SUPER_ADMIN` / Staf Platform secara otomatis (`PermissionsGuard` mengembalikan `false` → `403 INSUFFICIENT_PERMISSION`).

> [!CAUTION] Wajib Ada `shopId` — Hati-Hati Step 5 *Any-Tenant Fallback* (`permissions.guard.ts:108–110`)
> Pada kode berjalan saat ini (`src/core/guards/permissions.guard.ts:80–90` & `108–110`), jika sebuah endpoint menyetel `isTenantSpecific: true` **tetapi `extractShopId()` tidak menemukan `shopId`** di `params.shopId`, `body.shopId`, maupun header `x-shop-id`, guard **tidak** otomatis menolak (*fail-closed*), melainkan jatuh ke **Step 5 (*Any-Tenant Fallback*)** yang meloloskan request apabila user memiliki permission tersebut di **toko mana pun**.
>
> **Aturan Wajib Developer**:
>
> 1. Setiap route dengan `isTenantSpecific: true` **WAJIB** memastikan `shopId` selalu ada di route param (`:shopId`), request body (`body.shopId`), atau header `x-shop-id` — **atau** lakukan verifikasi eksplisit `actor.tenantPermissions[targetShopId]` di layer service (serta pasang `ShopOwnershipGuard` bila `:shopId` ada di path).
> 2. Sebaliknya, pada route global Admin (tanpa `isTenantSpecific: true`), jangan memakai nama permission yang juga ada pada 19 tenant permission vendor (seperti `promotion:manage` atau `report:read`) sebelum Step 5 fallback diperbaiki, karena akun vendor saat ini dapat lolos ke route global admin tersebut (lihat [Katalog Permission](../40-security/permission-catalog.md) dan item **P0** di [Security Controls](../40-security/security-controls.md)).

## Resep 4: Financial Endpoint (Bank Account & Withdrawal + Step-Up OTP)

Endpoint finansial memerlukan kombinasi **RBAC Tenant** + **Verifikasi Step-Up OTP (`OtpPurpose.WITHDRAWAL`)** sebelum mengubah rekening atau memindahkan dana.

- Gunakan `wallet:bank:manage` untuk mutasi rekening bank (**eksklusif `Vendor Owner`**, tidak bisa masuk custom role).
- Gunakan `wallet:withdrawal:request` untuk pengajuan penarikan dana (dimiliki oleh `Vendor Owner` dan `Keuangan Toko`).

```ts
import { Body, Controller, Ip, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { ShopOwnershipGuard } from '../guards/shop-ownership.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { VerifyOtpDto } from '../dto/bank-account.dto.js';
import { BankAccountService } from '../service/bank-account.service.js';

@Controller('vendors/:shopId/bank-accounts')
@UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
export class SecureBankAccountController {
  constructor(private readonly bankAccountService: BankAccountService) {}

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Post(':accountId/verify-otp')
  async verifyBankOtp(
    @Param('shopId') shopId: string,
    @Param('accountId') accountId: string,
    @Body() dto: VerifyOtpDto,
    @Ip() ipAddress: string,
  ) {
    // BankAccountService.verifyOtp() memvalidasi account.shopId === shopId,
    // memverifikasi OtpPurpose.WITHDRAWAL lewat OtpService, dan menerapkan 48h cooling-off di production.
    const result = await this.bankAccountService.verifyOtp(
      shopId,
      accountId,
      dto.otp,
      ipAddress,
    );
    return {
      message: 'Verifikasi OTP rekening berhasil',
      data: result,
    };
  }
}
```

## Resep 5: Global Platform Admin Endpoint

Endpoint yang hanya boleh diakses oleh Admin Platform **tidak boleh** memakai `ShopOwnershipGuard` dan **tidak boleh** menyetel `isTenantSpecific: true`. Selalu pasang `JwtAuthGuard` + `PermissionsGuard` + `@RequirePermissions` dengan *global permission* (`vendor:read`, `vendor:verify`, `vendor:approve`, `vendor:suspend`, `vendor:delete`, `wallet:read_all`, atau `wallet:withdrawal:approve`).

```ts
import { Body, Controller, Param, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { VerifyShopDto } from '../dto/vendor.dto.js';
import { VendorService } from '../service/vendor.service.js';

@Controller('admin/vendors')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminVendorModerationController {
  constructor(private readonly vendorService: VendorService) {}

  @RequirePermissions({ action: 'vendor:verify' })
  @Put(':shopId/verify')
  async verifyShopKyc(
    @CurrentUser() admin: AuthUser,
    @Param('shopId') shopId: string,
    @Body() dto: VerifyShopDto,
  ) {
    return this.vendorService.verifyShop(
      shopId,
      dto.action,
      dto.reason,
      admin.sub,
    );
  }
}
```

## Resep 6: Safe Storage URL DTO (`@IsSafeStorageUrl()`)

Setiap field DTO yang menerima URL gambar/dokumen hasil upload File Gateway (KTP, NPWP, logo, banner, bukti transfer) **wajib** divalidasi dengan `@IsSafeStorageUrl()` dari `src/core/validators/safe-storage-url.validator.ts` guna mencegah XSS (`javascript:`), SSRF, dan penyimpanan *raw UUID* ke kolom URL publik.

```ts
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class UpdateShopBrandingDto {
  @IsString()
  @IsNotEmpty({ message: 'URL logo toko wajib diisi' })
  @MaxLength(1000)
  @IsSafeStorageUrl()
  logoUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  bannerUrl?: string;
}
```

Jika menerima field kompatibilitas mundur (`*FileId`), jangan pernah menyimpan UUID mentah ke database — selalu saring menggunakan `isValidSafeStorageUrl(value, { allowUuid: false })` seperti helper `pickSafeStorageUrl()` pada `src/modules/vendor/service/vendor.service.ts`.

## Dokumen Terkait

- [Katalog Permission & Tata Kelola RBAC Vendor](../40-security/permission-catalog.md)
- [Kontrol Keamanan, Anti-Fraud & Security Backlog](../40-security/security-controls.md)
- [Menambahkan Audit Log Aktivitas Toko](./adding-a-shop-activity-audit.md)
- [Kesalahan Umum & Anti-Patterns](./common-pitfalls.md)
