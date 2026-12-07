---
title: Panduan Pengujian Otomatis (Unit Testing & QA Matrix)
module: user-module
doc_type: how-to
status: stable
owner: "@qa-team"
last_reviewed: 2026-11-23
source_of_truth:
  - package.json
  - src/modules/auth/auth.session.spec.ts
  - src/core/guards/permissions.guard.spec.ts
  - src/core/security/api-rate-limit.guard.spec.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.spec.ts
  - src/modules/media/media.controller.spec.ts
---

# Panduan Pengujian Otomatis (Unit Testing & QA Matrix)

Larisin Monolith **tidak menggunakan Jest** (`npm run test` tidak ada di `package.json`). Seluruh unit test menggunakan **Node.js native test runner (`node:test`)** + **`node:assert/strict`** yang dieksekusi langsung menggunakan **`tsx`** (`npx tsx --test ...`) — cepat, ringan, dan kompatibel penuh dengan ESM (`"type": "module"`) serta TypeScript 6.

## 1. Menjalankan Test Suite & Pemeriksaan Statis

Jalankan seluruh perintah berikut dari direktori root `larisin-monolith`.

### Bash / macOS / Linux

```bash
# 1. Jalankan seluruh unit test terkait User, Auth, Guard & Security
npx tsx --test \
  src/modules/auth/auth.session.spec.ts \
  src/core/guards/permissions.guard.spec.ts \
  src/core/security/api-rate-limit.guard.spec.ts \
  src/core/infrastructure/file-gateway/media-upload.policy.spec.ts \
  src/modules/media/media.controller.spec.ts

# 2. Jalankan satu file test spesifik (misal saat mengembangkan Auth)
npx tsx --test src/modules/auth/auth.session.spec.ts

# 3. Verifikasi TypeScript type-checking & Oxlint
pnpm run typecheck
pnpm run lint
```

### Windows PowerShell

```powershell
# Jalankan seluruh 5 file unit test yang ada di repositori
npx.cmd tsx --test `
  src/modules/auth/auth.session.spec.ts `
  src/core/guards/permissions.guard.spec.ts `
  src/core/security/api-rate-limit.guard.spec.ts `
  src/core/infrastructure/file-gateway/media-upload.policy.spec.ts `
  src/modules/media/media.controller.spec.ts

# Typecheck & linter
pnpm run typecheck
pnpm run lint
```

### Inventaris File Unit Test Saat Ini

| File Test | Fokus Cakupan |
| :--- | :--- |
| `src/modules/auth/auth.session.spec.ts` | Silent probe `GET /auth/session` (zero-401 guest), silent refresh 1-query, dan 3-cookie model `AuthCookieService` |
| `src/core/guards/permissions.guard.spec.ts` | `isPlatformAdminOrStaff`, Strict Portal Segregation (`SUPER_ADMIN` diblokir di rute tenant), isolasi `shopId` |
| `src/core/security/api-rate-limit.guard.spec.ts` | Anti-IP-Spoofing (`resolveTrustedClientIp`), klasifikasi 4 tier rute, blocking burst + `Retry-After` RFC 9110 |
| `src/core/infrastructure/file-gateway/media-upload.policy.spec.ts` | Validasi kebijakan unggah media (batas ukuran, dimensi, MIME, magic bytes) |
| `src/modules/media/media.controller.spec.ts` | Pengujian controller kanonik unggah media (`POST /api/v1/media/upload/:context`) |

## 2. Contoh Unit Test 1 — Auth Session Controller (Arrange-Act-Assert)

Pola berikut diambil langsung dari `src/modules/auth/auth.session.spec.ts`: injeksi mock minimal tanpa perlu mem-boot seluruh `TestingModule` NestJS sehingga eksekusi selesai dalam hitungan milidetik.

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthController } from './auth.controller.js';

void describe('AuthController GET /auth/session (Silent Probe & Refresh)', () => {
  const createReply = () => {
    const headers: Record<string, string> = {};
    const cookies: Array<{
      name: string;
      value: string;
      options: Record<string, unknown>;
    }> = [];
    return {
      headers,
      cookies,
      header: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      setCookie: (
        name: string,
        value: string,
        options: Record<string, unknown> = {},
      ) => {
        cookies.push({ name, value, options });
      },
    } as any;
  };

  void it('mengembalikan 200 OK { authenticated: false, user: null } untuk guest tanpa query DB', async () => {
    // Arrange
    let dbQueried = false;
    const mockAuthService = {
      getCurrentUser: async () => {
        dbQueried = true;
        return null;
      },
      refreshSessionWithUser: async () => {
        throw new Error('Tidak boleh dipanggil tanpa refresh cookie');
      },
    } as any;
    const mockCookieService = {
      readRefresh: () => undefined,
      hasSessionHint: () => false,
      writeSessionHint: () => undefined,
      clear: () => undefined,
      write: () => undefined,
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = {
      headers: { 'x-client-app': 'b2c-storefront' },
      cookies: {},
    } as any;

    // Act
    const res = await controller.session(req, reply, undefined);

    // Assert
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, false);
    assert.equal(res.data.user, null);
    assert.equal(dbQueried, false);
    assert.equal(
      reply.headers['cache-control'],
      'no-store, no-cache, must-revalidate, private',
    );
    assert.equal(reply.headers['vary'], 'Cookie');
  });

  void it('melakukan silent refresh 1-query dan menulis 3 cookie saat access token habis tetapi refresh cookie valid', async () => {
    // Arrange
    const mockUser = { id: 'usr_buyer_001', name: 'Budi', email: 'budi.santoso@gmail.com' };
    const mockTokens = { accessToken: 'new-at', refreshToken: 'new-rt' };
    let writtenTokens: unknown = null;

    const mockAuthService = {
      refreshSessionWithUser: async () => ({
        tokens: mockTokens,
        user: mockUser,
      }),
    } as any;
    const mockCookieService = {
      readRefresh: () => 'valid-refresh-token',
      hasSessionHint: () => true,
      clear: () => undefined,
      write: (_res: unknown, _app: unknown, tokens: unknown) => {
        writtenTokens = tokens;
      },
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = {
      headers: { 'x-client-app': 'b2c-storefront' },
      cookies: {},
    } as any;

    // Act
    const res = await controller.session(req, reply, undefined);

    // Assert
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, true);
    assert.deepEqual(res.data.user, mockUser);
    assert.deepEqual(writtenTokens, mockTokens);
  });
});
```

## 3. Contoh Unit Test 2 — `PermissionsGuard` & Strict Portal Segregation

Pola berikut diambil dari `src/core/guards/permissions.guard.spec.ts` untuk memverifikasi isolasi multi-tenant dan aturan Strict Portal Segregation setiap kali Anda menambahkan permission atau mengubah logika RBAC:

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard.js';
import { ForbiddenAppException } from '../exceptions/app.exception.js';

void describe('PermissionsGuard (Strict Portal Segregation & Tenant Isolation)', () => {
  const createContext = (
    user: Record<string, unknown> | undefined,
    params: Record<string, string> = {},
  ): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user, params, headers: {}, body: {} }),
      }),
    }) as unknown as ExecutionContext;

  void it('memblokir SUPER_ADMIN pada endpoint Seller Center (isTenantSpecific: true)', () => {
    // Arrange
    const reflector = {
      getAllAndOverride: () => [{ action: 'product:create', isTenantSpecific: true }],
    } as unknown as Reflector;
    const guard = new PermissionsGuard(reflector);
    const ctx = createContext(
      {
        sub: 'usr_admin_001',
        primaryRole: 'SUPER_ADMIN',
        global_permissions: ['product:manage_all'],
        tenant_permissions: { shp_vendor_001: ['product:create'] },
      },
      { shopId: 'shp_vendor_001' },
    );

    // Act & Assert
    assert.throws(() => guard.canActivate(ctx), ForbiddenAppException);
  });

  void it('mengizinkan VENDOR_OWNER hanya pada shopId miliknya dan menolak shopId toko lain', () => {
    // Arrange
    const reflector = {
      getAllAndOverride: () => [{ action: 'product:create', isTenantSpecific: true }],
    } as unknown as Reflector;
    const guard = new PermissionsGuard(reflector);

    const ownShopCtx = createContext(
      {
        sub: 'usr_vendor_001',
        primaryRole: 'VENDOR_OWNER',
        global_permissions: [],
        tenant_permissions: { shp_vendor_001: ['product:create'] },
      },
      { shopId: 'shp_vendor_001' },
    );
    const foreignShopCtx = createContext(
      {
        sub: 'usr_vendor_001',
        primaryRole: 'VENDOR_OWNER',
        global_permissions: [],
        tenant_permissions: { shp_vendor_001: ['product:create'] },
      },
      { shopId: 'shp_vendor_002' },
    );

    // Act & Assert
    assert.equal(guard.canActivate(ownShopCtx), true);
    assert.throws(() => guard.canActivate(foreignShopCtx), ForbiddenAppException);
  });
});
```

## 4. QA & Engineering Testing Matrix

Gunakan matriks berikut sebagai panduan pengujian regresi (manual via Postman/cURL maupun otomatis) sebelum merilis perubahan pada User & IAM Module:

| Area | Skenario Uji | Input / Prasyarat | Hasil yang Diharapkan (Status & `error.code`) |
| :--- | :--- | :--- | :--- |
| **Autentikasi & Sesi** | Guest silent probe | `GET /api/v1/auth/session` tanpa cookie | `200 OK`, `{ authenticated: false, user: null }`, 0 query DB |
| | Login password valid | `POST /api/v1/auth/login` dengan `budi.santoso@gmail.com` / `Password123!` | `200 OK`, 3 cookie `HttpOnly; SameSite=Lax` diterbitkan (`_at`, `_rt`, `_sid`) |
| | Brute-force lockout | 5x salah password berturut-turut pada email sama | Percobaan 1–4: `401 UNAUTHORIZED` (`remainingAttempts`); ke-5 & seterusnya (15m): `403 ACCOUNT_LOCKED_OUT` |
| | Refresh Token Reuse Detection | Kirim ulang Refresh Token lama di luar grace window 30 detik | `401 INVALID_TOKEN` + seluruh sesi Redis user dicabut (`revokeAllUserSessions`) |
| | Audience isolation | Kirim Access Token B2C dengan header `X-Client-App: b2b-portal` | `401 SESSION_AUDIENCE_MISMATCH` |
| **OTP & Step-Up** | Cooldown OTP | Minta OTP dua kali dalam < 60 detik | `400 OTP_COOLDOWN_ACTIVE` dengan `remainingSeconds` |
| | Limit OTP per jam | Minta OTP ke-6 dalam 1 jam pada email sama | `400 OTP_HOURLY_LIMIT_EXCEEDED` |
| | Brute-force verifikasi OTP | 5x salah input kode OTP 6 digit | Salah ke-1–4: `400 OTP_INVALID_CODE`; ke-5: `400 OTP_MAX_ATTEMPTS_EXCEEDED`; request berikutnya: `403 OTP_LOCKED` |
| | Step-Up OTP ganti password | Panggil ganti password dengan `requireStepUpOtp=true` tanpa `otp` | `400 STEP_UP_OTP_REQUIRED` |
| | Privileged 2FA | Set `ENFORCE_PRIVILEGED_2FA=true`, login passwordless dengan `owner.gadgeton@larisin.com` | `400 PRIVILEGED_2FA_REQUIRED` |
| **RBAC & Portal** | Strict Portal Segregation | `admin@larisin.com` akses rute `isTenantSpecific: true` | `403 INSUFFICIENT_PERMISSION` |
| | Cross-Tenant Isolation | `staff.gadgeton@larisin.com` (`shp_vendor_001`) akses endpoint `shp_vendor_002` | `403 INSUFFICIENT_PERMISSION` |
| | Custom Role Guarded Perms | Buat peran kustom toko dengan `wallet:bank:manage` atau `staff:manage` | `400 BAD_REQUEST` ditolak whitelist `ALLOWED_VENDOR_PERMISSIONS` |
| | Reserved Role Names | Buat peran kustom toko bernama `Vendor Owner` atau `Super Admin` | `400 BAD_REQUEST` / `409 CONFLICT` |
| **SSO Handoff** | Customer/Vendor ke Seller Center | `POST /api/v1/auth/sso-handoff` dengan `next: "/onboarding"` | `200 OK`, `redirectUrl` memakai fragment `#token=...&next=%2Fonboarding` |
| | Open Redirect Prevention | `POST /api/v1/auth/sso-handoff` dengan `next: "https://evil.com"` | `next` otomatis disanitasi ke `/` |
| | Replay SSO Handoff | Tukar `ssoToken` yang sama 2 kali via `POST /api/v1/auth/sso-verify` | Panggilan ke-1: `200 OK`; panggilan ke-2: `401 SSO_TOKEN_INVALID` |
| | Platform Admin SSO block | `admin@larisin.com` memanggil `POST /api/v1/auth/sso-handoff` | `403 SELLER_CENTER_NOT_ELIGIBLE` |
| **Profil, Media & Rate Limit** | SSRF / XSS URL Avatar | `PATCH /api/v1/profile/me` dengan `profileImage: "javascript:alert(1)"` atau host eksternal tak terdaftar | `400 VALIDATION_ERROR` (ditolak `@IsSafeStorageUrl()`) |
| | Ukuran Avatar > 5 MB | `POST /api/v1/media/upload/profile-avatar` file 6 MB | `400 MEDIA_TOO_LARGE` |
| | Anti-IDOR Avatar Legacy | User A upload ke `POST /api/v1/users/{userB}/media/avatar` | `403 FORBIDDEN` |
| | Rate Limit Burst | > 25 req/menit ke `/api/v1/auth/login` dari IP sama (walau cookie & XFF kiri diubah) | `429 RATE_LIMIT_EXCEEDED` + header `Retry-After` & `X-RateLimit-*` |

## Referensi Terkait

- [Panduan Konfigurasi Lokal & Akun QA](./local-setup-and-configuration.md)
- [Panduan Mengamankan Endpoint](./protecting-an-endpoint.md)
- [Kontrol Keamanan Siber & Rate Limiting](../40-security/security-controls.md)
