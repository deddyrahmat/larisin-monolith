---
title: Panduan Menambahkan Permission Baru ke Sistem
module: user-module
doc_type: how-to
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - scripts/seed/seed-user.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/service/vendor-staff.service.ts
---

# Panduan Menambahkan Permission Baru ke Sistem

Panduan *end-to-end* ketika fitur baru memerlukan *permission string* RBAC baru. Mengikuti alur ini mencegah error `403 INSUFFICIENT_PERMISSION` saat rilis, menjaga konsistensi antara backend dan frontend, serta memastikan katalog keamanan selalu sinkron.

## 1. Aturan Penamaan (Taksonomi Resmi)

Sebelum menambahkan permission baru, pastikan namanya belum terwakili oleh [56 permission yang sudah ada](../40-security/permission-catalog.md) dan ikuti pola berikut:

| Pola | Struktur | Kapan Digunakan | Contoh Nyata di Codebase |
| :--- | :--- | :--- | :--- |
| **2-Segmen Standar** | `<resource>:<action>` | Aksi CRUD/operasional umum pada satu domain | `product:create`, `chat:reply`, `user:read` |
| **3-Segmen Sub-Aksi** | `<resource>:<sub_resource>:<action>` | Aksi sensitif atau sub-fitur bertingkat agar granular | `wallet:bank:manage`, `wallet:withdrawal:request`, `wallet:withdrawal:approve`, `shop:courier:manage` |
| **Sufiks `_all` (Global)** | `<resource>:<action>_all` | Izin platform-wide untuk Admin Panel agar tidak tertukar dengan izin tenant toko | `order:read_all`, `order:manage_all`, `product:read_all`, `wallet:read_all`, `report:export_all` |

Ketentuan format karakter:

- Seluruh huruf wajib **huruf kecil** (*lowercase*), tanpa spasi dan tanpa tanda hubung (`-`).
- Pemisah antar segmen adalah titik dua (`:`).
- Garis bawah (`_`) hanya digunakan untuk kata majemuk di dalam segmen aksi (contoh: `dispute_resolve`, `mark_paid`, `read_all`).
- Ingat perilaku *domain super-permission*: di `PermissionsGuard`, izin `<domain>:manage` (dan `<domain>:manage_all` untuk global) otomatis mencakup aksi spesifik di domain yang sama. Pilih prefix `<resource>` dengan hati-hati!

## 2. Daftarkan Permission Secara Idempotent di `scripts/seed/seed-user.ts`

File sumber seeding permission berada di **`scripts/seed/seed-user.ts`** (bukan `scripts/seed-user.ts`). Tambahkan entri baru ke array `globalPermissions` atau `tenantPermissions` dan perbarui daftar `perms` pada `rolesList` yang relevan:

```ts
// Lokasi: larisin-monolith/scripts/seed/seed-user.ts

// A. Tambahkan ke array tenantPermissions (atau globalPermissions jika untuk Admin Panel)
const tenantPermissions = [
  // ...izin tenant yang sudah ada...
  { name: 'voucher:create', description: 'Create shop promotional vouchers' },
];

// B. Pastikan role sistem yang berhak ikut menerima izin tersebut di rolesList
// - Vendor Owner otomatis mewarisi seluruh tenantPermissions.map(p => p.name)
// - Admin Toko / preset lain perlu ditambahkan secara eksplisit jika relevan:
{
  name: 'Admin Toko',
  isSystem: true,
  type: RoleType.TENANT,
  perms: [
    // ...izin existing...
    'voucher:create',
  ],
}
```

### Contoh Skrip Migrasi / Backfill Idempotent (Standalone)

Jika Anda menyiapkan skrip migrasi produksi terpisah agar tidak perlu menjalankan seluruh seed dev users, pastikan hasil `upsert` disimpan ke variabel terlebih dahulu (`const newPermission = await ...`):

```ts
import { PrismaClient } from '@prisma/client-user';

export async function addVoucherCreatePermission(prisma: PrismaClient) {
  // 1. Upsert permission secara idempotent & tangkap hasilnya ke variabel
  const newPermission = await prisma.permission.upsert({
    where: { name: 'voucher:create' },
    update: { description: 'Create shop promotional vouchers' },
    create: {
      name: 'voucher:create',
      description: 'Create shop promotional vouchers',
    },
  });

  // 2. Kaitkan ke System Role yang berhak (misal: Vendor Owner & Admin Toko)
  const targetRoleNames = ['Vendor Owner', 'Admin Toko'];
  const roles = await prisma.role.findMany({
    where: { name: { in: targetRoleNames }, type: 'TENANT', isSystem: true },
  });

  for (const role of roles) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: role.id,
          permissionId: newPermission.id,
        },
      },
      update: {},
      create: {
        roleId: role.id,
        permissionId: newPermission.id,
      },
    });
  }
}
```

Jalankan ulang seed lokal untuk memverifikasi idempotensi:

```bash
pnpm run seed -- --only=user
```

## 3. Sinkronkan Preset & Whitelist Custom Role (Khusus Izin Tenant)

Jika permission baru bertipe **Tenant**, lakukan evaluasi keamanan berikut:

- **Apakah boleh didelegasikan ke Staf / Custom Role Toko?**
  - **Ya**: tambahkan string permission baru ke `VENDOR_PRESET_ROLES` di `src/modules/vendor/domain/vendor-preset-roles.ts` (pada preset yang sesuai) DAN ke array `ALLOWED_VENDOR_PERMISSIONS` di `src/modules/vendor/service/vendor-staff.service.ts` (pada method `createCustomRole` & `updateCustomRole`).
  - **Tidak (Owner-Only / System-Guarded seperti `wallet:bank:manage` dan `staff:manage`)**: cukup tambahkan ke `VENDOR_PRESET_ROLES['Vendor Owner']` dan **jangan** masukkan ke `ALLOWED_VENDOR_PERMISSIONS`.

## 4. Lindungi Endpoint di Controller

Pasang `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions` dengan DTO bertipe serta `@CurrentActor()`:

```ts
import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsString, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../core/decorators/current-actor.decorator.js';

export class CreateVoucherDto {
  @IsString()
  @MaxLength(32)
  code!: string;

  @IsInt()
  @Min(1000)
  discountAmount!: number;
}

@Controller('shops/:shopId/vouchers')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ShopVoucherController {
  @Post()
  @RequirePermissions({ action: 'voucher:create', isTenantSpecific: true })
  async createVoucher(
    @Param('shopId') shopId: string,
    @Body() dto: CreateVoucherDto,
    @CurrentActor() actor: ActorContext,
  ) {
    // Kembalikan payload domain bersih — ResponseInterceptor membungkus ke ApiResponse<T>
    return {
      shopId,
      code: dto.code,
      discountAmount: dto.discountAmount,
      createdByUserId: actor.userId,
    };
  }
}
```

## 5. End-to-End Developer Checklist

Pastikan seluruh butir berikut telah dicentang sebelum membuka Pull Request:

- [ ] **Seed Idempotent**: Permission baru ditambahkan di `scripts/seed/seed-user.ts` dan lolos dijalankan dua kali berturut-turut (`pnpm run seed -- --only=user`) tanpa error duplikasi.
- [ ] **Preset & Custom Role Governance**: Jika bertipe Tenant, `VENDOR_PRESET_ROLES` dan `ALLOWED_VENDOR_PERMISSIONS` (jika boleh didelegasikan) sudah diperbarui.
- [ ] **Controller Guard**: Endpoint dipasangi `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: '...', isTenantSpecific: true | false })`.
- [ ] **Dokumentasi Sinkron**: [Katalog Taksonomi Permission](../40-security/permission-catalog.md) diperbarui (total izin unik, tabel deskripsi, dan matriks 8 System Roles).
- [ ] **Frontend UI Guard**: Tombol/menu pada portal Admin atau Seller Center dibungkus komponen gating permission (misal `<Can permission="voucher:create">`) agar pengguna tanpa hak akses tidak melihat tombol yang akan mengembalikan `403`.
- [ ] **Unit Test 200 & 403**: Ditambahkan test `node:test` yang memverifikasi:
  - Pengguna berwenang diizinkan (`true` / `200`).
  - Pengguna tanpa izin atau pada `shopId` lain ditolak (`403 INSUFFICIENT_PERMISSION`).
  - Jika `isTenantSpecific: true`, `SUPER_ADMIN` juga ditolak (*Strict Portal Segregation*).
- [ ] **Production Rollout Safety**:
  1. Eksekusi skrip upsert permission + mapping `role_permissions` ke database produksi **sebelum** deploy image backend baru (mencegah jendela waktu di mana endpoint sudah aktif tetapi belum ada user yang punya izin).
  2. Ingat bahwa klaim permission di Access Token JWT bersifat stateless hingga **15 menit** — informasikan ke tim QA/Ops bahwa pengguna yang sudah login mungkin perlu refresh sesi (`POST /api/v1/auth/refresh` atau reload setelah 15 menit) untuk menerima izin baru pada token mereka.

## Referensi Terkait

- [Katalog Taksonomi Permission & Tata Kelola RBAC](../40-security/permission-catalog.md)
- [Panduan Mengamankan Endpoint](./protecting-an-endpoint.md)
- [Panduan Pengujian Otomatis (Testing)](./testing.md)
