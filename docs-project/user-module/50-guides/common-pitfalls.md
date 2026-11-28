---
title: Jebakan Umum yang Wajib Dihindari (Common Pitfalls)
module: user-module
doc_type: how-to
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/session/auth-cookie.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/guards/permissions.guard.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/user/service/user.service.ts
  - src/modules/user/contract/user.contract.ts
  - src/common/utils/email.normalizer.ts
---

# Jebakan Umum yang Wajib Dihindari (Common Pitfalls)

Dokumen ini merangkum 11 kesalahan (*anti-patterns*) paling sering dilakukan oleh developer baru maupun AI code generator saat bekerja di User & IAM Module — lengkap dengan perbandingan kode **SALAH** vs **BENAR** yang sesuai standar Larisin Monolith.

## 1. Menyimpan JWT di `localStorage` atau Memasang `SameSite=Strict`

- **Bahaya**: Menyimpan Access/Refresh Token di `localStorage` membuat sesi mudah dicuri lewat serangan XSS. Sementara memasang `SameSite=Strict` pada cookie auth memecahkan navigasi top-level `GET` dari tautan email notifikasi maupun redirect balik dari halaman pembayaran Midtrans.
- **Standar yang Benar**: Selalu serahkan penulisan cookie kepada `AuthCookieService` yang menerapkan `httpOnly: true`, `sameSite: 'lax'`, `secure: isProd`, serta prefix `__Host-` / `__Secure-` di produksi.

```ts
// SALAH (Bad) — Jangan simpan token di localStorage atau buat cookie manual SameSite=Strict
localStorage.setItem('accessToken', response.data.accessToken);
reply.setCookie('lrs_b2c_at', accessToken, { sameSite: 'strict', httpOnly: false });

// BENAR (Good) — Gunakan AuthCookieService di backend & credentials: 'include' di frontend
this.authCookieService.write(reply, clientApp, {
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
});
```

## 2. Membungkus `{ success: true }` Secara Manual di Controller

- **Bahaya**: `ResponseInterceptor` global sudah otomatis membungkus setiap return value controller menjadi `{ success, statusCode, message, data, error, meta }`. Membungkus `{ success: true, data: ... }` secara manual berisiko menghasilkan nested payload ganda (`res.data.data`) atau menghilangkan konsistensi `meta`.
- **Standar yang Benar**: Kembalikan langsung entity/objek domain bersih (atau `{ data, meta }` khusus endpoint paginasi).

```ts
// SALAH (Bad)
@Get('me')
async getMyProfile(@CurrentUser() user: AuthUser) {
  const profile = await this.profileService.findByUserId(user.sub);
  return { success: true, statusCode: 200, profile };
}

// BENAR (Good) — ResponseInterceptor otomatis membungkus ke ApiResponse<ProfileEntity>
@Get('me')
async getMyProfile(@CurrentUser() user: AuthUser): Promise<ProfileEntity | null> {
  return this.profileService.findByUserId(user.sub);
}
```

## 3. Lupa Menambahkan `isTenantSpecific: true` pada Endpoint Seller Center

- **Bahaya**: Tanpa `isTenantSpecific: true`, `PermissionsGuard` **melewati** Langkah 1 (*Strict Portal Segregation*) dan Langkah 2 (verifikasi `tenant_permissions[shopId]`). Akibatnya, staf Toko A yang memiliki `product:create` di Toko A bisa membuat produk di Toko B lewat fallback Langkah 5 (*any-tenant match*), dan Admin Platform bisa menembus rute merchant!
- **Standar yang Benar**: Selalu pasang `isTenantSpecific: true` untuk seluruh endpoint yang beroperasi pada konteks toko (`:shopId`).

```ts
// SALAH (Bad) — Rentan cross-tenant leakage & melanggar Strict Portal Segregation
@Post('shops/:shopId/products')
@RequirePermissions({ action: 'product:create' })
createProduct(@Param('shopId') shopId: string, @Body() dto: CreateProductDto) {
  return this.productService.create(shopId, dto);
}

// BENAR (Good) — Memaksa validasi tenant_permissions[shopId] & memblokir Admin Platform
@Post('shops/:shopId/products')
@RequirePermissions({ action: 'product:create', isTenantSpecific: true })
createProduct(
  @Param('shopId') shopId: string,
  @Body() dto: CreateProductDto,
  @CurrentActor() actor: ActorContext,
) {
  return this.productService.create(shopId, dto, actor);
}
```

## 4. Lupa Filter `deletedAt: null` pada Query Prisma `User`

- **Bahaya**: Tabel `users` menerapkan *Soft Delete* (`deletedAt: DateTime?`). Query `findUnique({ where: { id } })` atau `findMany()` tanpa `deletedAt: null` akan tetap mengembalikan pengguna yang sudah dihapus.
- **Standar yang Benar**: Gunakan `findFirst({ where: { id, deletedAt: null } })` dan selalu sertakan `deletedAt: null` di `where`.

```ts
// SALAH (Bad) — User yang sudah di-soft-delete tetap ikut terambil
const user = await this.prisma.user.findUnique({ where: { id } });

// BENAR (Good) — Selalu saring record aktif dengan deletedAt: null
const user = await this.prisma.user.findFirst({
  where: { id, deletedAt: null },
  select: { id: true, email: true, name: true, role: true, isActive: true },
});
```

## 5. Mengakses `UserPrismaService` Langsung dari Modul Domain Lain

- **Bahaya**: Melanggar arsitektur *Database-per-Module* di Larisin Monolith, menciptakan *tight coupling* antar database, dan menguras batas koneksi `DB_POOL_MAX_USER=3` *(sebagai catatan transparansi lintas monolith, satu-satunya pengecualian legacy tech-debt yang masih tersisa adalah `OrderModule` mengekspor `OrderPrismaService` untuk `ChatModule` — dilacak di [Order Module Internal Contracts](../../order-module/30-api-reference/internal-contract-and-events.md) dan **tidak boleh ditiru**)*.
- **Standar yang Benar**: Modul lain (Order, Payment, Vendor, Chat, Review) **wajib** berkomunikasi melalui token DI `USER_CONTRACT` (`IUserContract`).

```ts
// SALAH (Bad) — Modul Order mengimpor langsung UserPrismaService
constructor(private readonly userPrisma: UserPrismaService) {}
async getBuyer(userId: string) {
  return this.userPrisma.user.findUnique({ where: { id: userId } });
}

// BENAR (Good) — Injeksi kontrak resmi USER_CONTRACT
constructor(
  @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
) {}
async getBuyer(userId: string) {
  return this.userContract.getUser(userId);
}
```

## 6. Mencetak PII, OTP, atau Token ke Logger

- **Bahaya**: Melanggar UU PDP (UU No. 27/2022) dan membuka celah pengambilalihan akun jika agregator log diakses pihak tak berwenang.
- **Standar yang Benar**: Catat hanya identifier non-sensitif (`userId`, `traceId`, `action`, `status`). Jangan pernah mencetak password, OTP, JWT, atau cookie.

```ts
// SALAH (Bad) — Membocorkan kredensial & OTP ke log stdout/SIEM
this.logger.log(`Login attempt email=${dto.email} password=${dto.password} otp=${otp}`);

// BENAR (Good) — Hanya catat metadata audit yang aman
this.logger.log(
  `[AUTH] action=LOGIN_ATTEMPT userId=${user.id} traceId=${actor.traceId}`,
);
```

## 7. Melewatkan `@IsSafeStorageUrl()` atau Decorator `class-validator` pada DTO

- **Bahaya**:
  1. Tanpa `@IsSafeStorageUrl()`, penyerang dapat menyuntikkan URL `javascript:alert(1)` atau endpoint metadata cloud internal (SSRF) ke kolom `profileImage`.
  2. Karena `src/main.ts` memasang `ValidationPipe({ whitelist: true, transform: true })`, properti DTO yang **tidak memiliki decorator `class-validator`** akan **dihapus diam-diam** (`undefined`) saat runtime!
- **Standar yang Benar**: Dekorasikan setiap field DTO secara eksplisit dan gunakan `@IsSafeStorageUrl()` untuk semua URL media/avatar.

```ts
// SALAH (Bad) — Field tanpa decorator dibuang whitelist; URL tanpa @IsSafeStorageUrl rentan XSS/SSRF
export class UpdateAvatarDto {
  bio?: string; // Akan di-strip menjadi undefined oleh ValidationPipe({ whitelist: true })!
  profileImage?: string;
}

// BENAR (Good) — Tervalidasi ketat & aman dari XSS/SSRF
export class UpdateAvatarDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  profileImage?: string;
}
```

## 8. Melakukan Hardcode `JWT_SECRET` atau Membocorkan Secret ke Kode

- **Bahaya**: Secret yang di-commit ke Git dapat dipakai penyerang untuk menandatangani token HS256 palsu dengan klaim `primaryRole: 'SUPER_ADMIN'`.
- **Standar yang Benar**: Ambil seluruh secret dari `ConfigService` / environment variables dan pastikan produksi selalu mengisi nilai acak 256-bit via secret manager.

```ts
// SALAH (Bad) — Hardcode secret langsung di kode service/guard
const payload = await this.jwtService.verifyAsync(token, {
  secret: 'rahasia-super-aman-123',
});

// BENAR (Good) — Baca dari ConfigService yang terhubung ke .env / Secret Manager
const secret = this.configService.getOrThrow<string>('JWT_SECRET');
const payload = await this.jwtService.verifyAsync(token, { secret });
```

## 9. Tertukar Antara `tenantId` (`shp_...`) dan `userId` (`usr_...`)

- **Bahaya**: Satu pengguna (`usr_vendor_001` atau `usr_staff_001`) bisa bekerja di lebih dari satu toko (*double-job*), dan key di `tenant_permissions` selalu berupa `shopId` (`shp_...`), bukan `userId`. Menukar keduanya menyebabkan `403 INSUFFICIENT_PERMISSION` atau penetapan `user_roles` ke tenant yang salah.
- **Standar yang Benar**: Selalu bedakan secara tegas `userId` (`usr_...`, identitas aktor) vs `tenantId` / `shopId` (`shp_...`, identitas toko).

```ts
// SALAH (Bad) — Memakai user.sub sebagai key tenant_permissions / tenantId
const shopPerms = user.tenant_permissions[user.sub] ?? [];
await this.rolesService.assignRoleToUser(staffUserId, roleId, ownerUserId);

// BENAR (Good) — Gunakan shopId (shp_...) untuk konteks tenant
const shopPerms = user.tenant_permissions[shopId] ?? [];
await this.rolesService.assignRoleToUser(staffUserId, roleId, shopId);
```

## 10. Hashing Sinkron, Lupa `normalizeEmail()`, atau Perbandingan Hash Non-Constant-Time

- **Bahaya**:
  - `bcryptjs.hashSync()` memblokir Node.js event loop selama ~80–120ms per request, menjatuhkan throughput server.
  - Tidak memanggil `normalizeEmail()` membuat `Budi@Gmail.com` dan `budi@gmail.com` dianggap berbeda (bypass lockout & duplikasi akun).
  - Operator `===` untuk membandingkan hash OTP/device token rentan terhadap *timing attack*.
- **Standar yang Benar**: Gunakan `await bcryptjs.hash(..., 10)`, `normalizeEmail()`, dan `crypto.timingSafeEqual()`.

```ts
// SALAH (Bad)
const hash = bcryptjs.hashSync(dto.password, 10);
const user = await this.prisma.user.findFirst({ where: { email: dto.email } });
if (computedHash === storedHash) { /* rentan timing attack */ }

// BENAR (Good)
const normalizedEmail = normalizeEmail(dto.email);
const hash = await bcryptjs.hash(dto.password, 10);
const a = Buffer.from(computedHash, 'hex');
const b = Buffer.from(storedHash, 'hex');
const isMatch = a.length === b.length && timingSafeEqual(a, b);
```

## 11. Hard-Delete Akun Pengguna atau Memakai Endpoint Toggle pada Wishlist

- **Bahaya**: `prisma.user.delete()` merusak histori transaksi/faktur lintas modul (*orphan references*), sementara endpoint toggle `POST /wishlist/toggle` tidak idempotent saat pengguna menekan tombol berkali-kali (*rage click*).
- **Standar yang Benar**: Gunakan Soft Delete (`deletedAt = new Date()`, `isActive = false`) untuk akun user dan semantik REST idempotent (`PUT /api/v1/wishlist/:productId` dan `DELETE /api/v1/wishlist/:productId`) untuk wishlist.

```ts
// SALAH (Bad) — Hard-delete user & non-idempotent toggle
await this.prisma.user.delete({ where: { id } });

// BENAR (Good) — Soft-delete user untuk menjaga integritas historis
await this.prisma.user.update({
  where: { id },
  data: { deletedAt: new Date(), isActive: false },
});
```

## Referensi Terkait

- [Panduan Mengamankan Endpoint](./protecting-an-endpoint.md)
- [Kontrol Keamanan Siber & Rate Limiting](../40-security/security-controls.md)
- [Privasi Data (UU PDP), Observability & Production Runbooks](../40-security/data-privacy-and-operations.md)
