---
title: Pola Step-Up OTP Modal, Konteks Multi-Tenant B2B, RBAC UI, dan Strict Portal Segregation
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/dto/password.dto.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/core/exceptions/error-codes.ts
---

# Pola Step-Up OTP Modal, Konteks Multi-Tenant B2B, RBAC UI, dan Strict Portal Segregation

Dokumen ini memandu tim Frontend B2C dan B2B dalam mengimplementasikan empat pola keamanan antarmuka utama: **Step-Up OTP Modal Interceptor**, pengelolaan header multi-toko **`x-shop-id`**, helper otorisasi **`hasPermission()`** yang mencerminkan `PermissionsGuard` 100%, serta aturan **Strict Portal Segregation** antara `remote-admin` dan `remote-vendor`.

---

## 1. Step-Up OTP Modal Interceptor (`400 STEP_UP_OTP_REQUIRED`)

### Kapan Step-Up OTP Terpicu

Operasi sensitif tidak membebani pengguna dengan OTP pada navigasi harian, tetapi mewajibkan verifikasi 6 digit OTP sesaat sebelum eksekusi:

| Operasi Sensitif | Endpoint Request OTP | Endpoint Eksekusi | Error Pemicu / Catatan |
|---|---|---|---|
| Ganti Kata Sandi (B2C & B2B) | `POST /api/v1/auth/step-up/request-otp` (alias `POST /api/v1/auth/password/otp`) | `POST /api/v1/auth/change-password` (`{ currentPassword, newPassword, otp }` atau `otpCode`) | Jika `otp` / `otpCode` kosong, backend melempar **`400 STEP_UP_OTP_REQUIRED`**. Sukses mengganti password otomatis mencabut seluruh sesi Redis (`revokeAllSessions`). |
| Ganti Kata Sandi Direct Hardened (customer non-privileged) | Opsional; hanya dibutuhkan bila sesi tidak segar/perangkat tidak tepercaya | `POST /api/v1/auth/password` | Tanpa OTP hanya dengan sesi ≤ 900 detik atau Trusted Device valid; akun privileged tetap wajib OTP. Kedua mode mencabut semua sesi/perangkat dan mengirim `auth.sessions_revoked`. |
| Penarikan Saldo Toko (Vendor) | `POST /api/v1/wallets/withdrawals/otp/send` (`{ shopId }`) | `POST /api/v1/wallets/withdrawals` (`{ shopId, amount, shopBankAccountId, otpCode }`) | Memakai `OtpPurpose.WITHDRAWAL` (TTL 300s). |
| Tambah Rekening Bank Toko (Vendor) | Otomatis dikirim saat `POST /api/v1/vendors/:shopId/bank-accounts` | `POST /api/v1/vendors/:shopId/bank-accounts/:id/verify-otp` (`{ otp }`) | Di produksi (`NODE_ENV=production`), rekening masuk status `ACTIVE` dengan *cooling-off* **48 jam** sebelum promosi ke `READY`. Di non-produksi langsung `READY` (`freezePeriodHours: 0`). |

### Pola Interceptor + Promise-Based Modal

Dengan pendekatan *interceptor + modal bridge*, komponen formulir cukup mengirimkan mutasi ke backend. Jika backend membalas `400` dengan `error.code === 'STEP_UP_OTP_REQUIRED'`, interceptor secara otomatis meminta OTP, membuka modal 6 digit, lalu mengulang (*retry*) request asli dengan menyisipkan field `otp` (dan `otpCode` untuk kompatibilitas `ChangePasswordDto`).

```ts
// packages/shared-api/src/stepUpInterceptor.ts
import type { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';

export interface StepUpPromptResult {
  otp: string;
}

export type StepUpChallengeHandler = (context: {
  email?: string;
  expiresIn: number;
  message: string;
  resendOtp: () => Promise<void>;
}) => Promise<StepUpPromptResult | null>;

interface StepUpConfig extends InternalAxiosRequestConfig {
  _stepUpRetried?: boolean;
}

export function attachStepUpOtpInterceptor(
  api: AxiosInstance,
  openStepUpModal: StepUpChallengeHandler,
) {
  return api.interceptors.response.use(
    (response) => response,
    async (error: AxiosError<{ error?: { code?: string }; message?: string }>) => {
      const originalConfig = error.config as StepUpConfig | undefined;
      const status = error.response?.status;
      const code = error.response?.data?.error?.code;

      if (status !== 400 || code !== 'STEP_UP_OTP_REQUIRED' || !originalConfig || originalConfig._stepUpRetried) {
        return Promise.reject(error);
      }

      const requestOtp = async () => {
        const res = await api.post('/api/v1/auth/step-up/request-otp', {
          channel: 'EMAIL',
        });
        return {
          email: res.data?.data?.email as string | undefined,
          expiresIn: Number(res.data?.data?.expiresIn ?? 300),
          message: String(
            res.data?.message ??
              'Kode OTP otorisasi keamanan telah dikirim ke email Anda. Berlaku selama 5 menit.',
          ),
        };
      };

      const otpMeta = await requestOtp();
      const promptResult = await openStepUpModal({
        email: otpMeta.email,
        expiresIn: otpMeta.expiresIn,
        message: otpMeta.message,
        resendOtp: async () => {
          await requestOtp();
        },
      });

      // Pengguna membatalkan modal Step-Up OTP
      if (!promptResult?.otp) {
        return Promise.reject(error);
      }

      // Parse ulang payload JSON jika Axios sudah menserialisasinya menjadi string
      const parsedBody =
        typeof originalConfig.data === 'string'
          ? JSON.parse(originalConfig.data)
          : { ...(originalConfig.data ?? {}) };

      originalConfig._stepUpRetried = true;
      originalConfig.data = {
        ...parsedBody,
        otp: promptResult.otp,
        otpCode: promptResult.otp,
      };

      return api(originalConfig);
    },
  );
}
```

### Matriks Error Saat Modal Step-Up Aktif

| `error.code` | HTTP | Reaksi di Dalam Modal Step-Up |
|---|:---:|---|
| `OTP_INVALID_CODE` | `400` | Tetap buka modal, tampilkan `Sisa kesempatan: {details.remainingAttempts} kali`, kosongkan 6 box. |
| `OTP_EXPIRED_OR_NOT_FOUND` | `400` | Tampilkan pesan kedaluwarsa dan aktifkan tombol *"Kirim Ulang Kode"*. |
| `OTP_COOLDOWN_ACTIVE` | `400` | Sinkronkan timer tombol Kirim Ulang ke `details.remainingSeconds`. |
| `OTP_MAX_ATTEMPTS_EXCEEDED` | `400` | Tutup input OTP, tampilkan peringatan lockout 15 menit (`details.lockoutSeconds`). |
| `OTP_LOCKED` | `403` | Tutup modal dan tampilkan notifikasi penguncian akun sementara (`details.remainingSeconds`). |

---

## 2. Konteks Tenant B2B (`x-shop-id`) dan Multi-Shop Switcher

Seorang `VENDOR_OWNER` atau `VENDOR_STAFF` dapat memiliki izin pada lebih dari satu toko (`tenant_permissions: { shp_001: [...], shp_002: [...] }`).

### Cara Backend Membaca `shopId`

Pada `PermissionsGuard.extractShopId()` (`src/core/guards/permissions.guard.ts` baris 113–121), backend membaca identitas toko dengan urutan prioritas:

1. `request.params.shopId` (path parameter seperti `/api/v1/vendors/:shopId/bank-accounts`)
2. `request.body.shopId` (body JSON seperti `POST /api/v1/wallets/withdrawals`)
3. `request.headers['x-shop-id']` (header HTTP untuk endpoint tenant tanpa `:shopId` di path)

### Penyuntikan Header `x-shop-id` di B2B API Client

```ts
// packages/shared-api/src/tenantContextInterceptor.ts
import type { AxiosInstance } from 'axios';

export function attachActiveShopHeader(
  b2bApi: AxiosInstance,
  getActiveShopId: () => string | null,
) {
  return b2bApi.interceptors.request.use((config) => {
    const activeShopId = getActiveShopId();
    if (activeShopId && !config.headers['x-shop-id']) {
      config.headers['x-shop-id'] = activeShopId;
    }
    return config;
  });
}
```

### Aturan Multi-Shop Switcher di `remote-vendor`

Saat penjual mengganti toko aktif di *Shop Switcher*:

1. Perbarui `activeShopId` di store tenant (`useTenantStore.getState().setActiveShopId(nextShopId)`).
2. Panggil `queryClient.invalidateQueries()` untuk seluruh query bertanda `['vendor', ...]` (pesanan, produk, dompet, staf) agar data toko lama tidak tertampil di toko baru.
3. Evaluasi ulang visibilitas menu dan tombol menggunakan `hasPermission(user, requirement, nextShopId)` karena seorang staf bisa saja memegang peran **Admin Toko** di Toko A, tetapi hanya **Layanan Pelanggan** di Toko B.

---

## 3. Helper Frontend `hasPermission()` (Cermin Persis `PermissionsGuard`)

Untuk mencegah ketidaksinkronan antara tombol yang tampil di UI dan keputusan `403 INSUFFICIENT_PERMISSION` di backend, helper frontend **wajib mengikuti 5 langkah urutan evaluasi yang identik 100%** dengan `src/core/guards/permissions.guard.ts` dan `src/core/auth/portal-policy.ts`.

> [!IMPORTANT] UI Hiding Bukan Pengganti Keamanan Backend
> `hasPermission()` hanya digunakan untuk menyembunyikan menu/tombol agar UX bersih. Enforcement keamanan otoritatif tetap dilakukan oleh `JwtAuthGuard` dan `PermissionsGuard` di backend monolith.

```ts
// packages/shared-auth/src/permissions.ts

export interface AuthClaimsUser {
  primaryRole?: string | null;
  role?: string | null;
  shopId?: string | null;
  global_permissions?: string[] | null;
  tenant_permissions?: Record<string, string[]> | null;
}

export interface PermissionRequirement {
  action: string;
  isTenantSpecific?: boolean;
  isGlobalOnly?: boolean;
}

const VENDOR_ROLES = new Set([
  'VENDOR',
  'VENDOR_OWNER',
  'VENDOR_STAFF',
  'ADMIN_TOKO',
  'OPERASIONAL_GUDANG',
  'LAYANAN_PELANGGAN',
  'KEUANGAN_TOKO',
]);

// Mirror dari src/core/auth/portal-policy.ts
const NON_PLATFORM_ROLES = new Set([
  'CUSTOMER',
  'USER',
  'GUEST',
  '',
  ...VENDOR_ROLES,
]);

export function normalizeRoleName(role?: string | null): string {
  return String(role ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

export function isPlatformAdminOrStaff(
  primaryRole?: string | null,
  globalPermissions?: string[] | null,
): boolean {
  const normalized = normalizeRoleName(primaryRole);
  if (normalized && !NON_PLATFORM_ROLES.has(normalized)) {
    return true;
  }
  return Array.isArray(globalPermissions) && globalPermissions.length > 0;
}

export function isSuperAdminRole(primaryRole?: string | null): boolean {
  const normalized = normalizeRoleName(primaryRole);
  return normalized === 'SUPER_ADMIN' || normalized === 'ADMIN';
}

/**
 * Evaluasi izin tunggal yang fail-closed dan selaras dengan PermissionsGuard backend.
 */
export function checkSinglePermission(
  user: AuthClaimsUser | null | undefined,
  requirement: PermissionRequirement,
  activeShopId?: string | null,
): boolean {
  if (!user) return false;

  const { action, isTenantSpecific, isGlobalOnly } = requirement;
  const effectiveRole = user.primaryRole || user.role || '';
  const globalPerms = user.global_permissions ?? [];
  const tenantPerms = user.tenant_permissions ?? {};

  // Langkah 1: Strict Portal Segregation
  // Platform Admin/Staff (termasuk SUPER_ADMIN) DILARANG mengakses rute tenant-specific toko
  if (isTenantSpecific && isPlatformAdminOrStaff(effectiveRole, globalPerms)) {
    return false;
  }

  const [domain] = action.split(':');

  // Global-only routes never authorize from tenant permissions.
  if (isGlobalOnly) {
    if (isSuperAdminRole(effectiveRole)) return true;
    if (!isPlatformAdminOrStaff(effectiveRole, globalPerms)) return false;
    if (globalPerms.includes(action)) return true;
    return Boolean(
      domain &&
        (globalPerms.includes(`${domain}:manage`) ||
          globalPerms.includes(`${domain}:manage_all`)),
    );
  }

  // Tenant access is scoped to the active or unambiguous single shop.
  if (isTenantSpecific) {
    const shopIds = Object.keys(tenantPerms);
    const shopId =
      activeShopId ||
      (user.shopId && Object.prototype.hasOwnProperty.call(tenantPerms, user.shopId)
        ? user.shopId
        : shopIds.length === 1
          ? shopIds[0]
          : null);
    if (!shopId) return false;
    const perms = tenantPerms[shopId] ?? [];
    if (perms.includes(action)) return true;
    if (domain && (perms.includes(`${domain}:manage`) || perms.includes('shop:manage'))) {
      return true;
    }
    return false;
  }

  // Global requirements use only global permissions.
  if (isSuperAdminRole(effectiveRole)) {
    return true;
  }

  // Langkah 4: Global Permissions (exact, ${domain}:manage, ${domain}:manage_all)
  if (globalPerms.includes(action)) return true;
  if (
    domain &&
    (globalPerms.includes(`${domain}:manage`) || globalPerms.includes(`${domain}:manage_all`))
  ) {
    return true;
  }

  return false;
}

/**
 * Semantik OR (identik dengan @RequirePermissions(req1, req2) di backend):
 * mengembalikan true jika minimal satu requirement terpenuhi.
 */
export function hasPermission(
  user: AuthClaimsUser | null | undefined,
  requirements: PermissionRequirement | PermissionRequirement[],
  activeShopId?: string | null,
): boolean {
  const list = Array.isArray(requirements) ? requirements : [requirements];
  if (list.length === 0) return true;
  return list.some((req) => checkSinglePermission(user, req, activeShopId));
}
```

### Contoh Pemakaian pada Komponen Guard UI (`PermissionGate`)

```tsx
// packages/shared-ui/src/components/PermissionGate.tsx
import React from 'react';
import {
  hasPermission,
  useAuthStore,
  type PermissionRequirement,
} from '@larisin-b2b/shared-auth';

interface PermissionGateProps {
  require: PermissionRequirement | PermissionRequirement[];
  shopId?: string | null;
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

export function PermissionGate({
  require,
  shopId,
  fallback = null,
  children,
}: PermissionGateProps) {
  const user = useAuthStore((s) => s.user);
  const allowed = hasPermission(user, require, shopId);
  return <>{allowed ? children : fallback}</>;
}
```

---

## 4. Aturan UI Strict Portal Segregation (`remote-admin` vs `remote-vendor`)

Sesuai kebijakan anti konflik kepentingan (*Anti-Conflict-of-Interest Policy* di `src/core/auth/portal-policy.ts`):

1. **Selalu Baca `primaryRole`, Bukan `.role`**: Seluruh workspace (`host-app`, `remote-admin`, `remote-vendor`) wajib menggunakan `user.primaryRole` yang deterministik dari `AuthClaimsService`.
2. **Dilarang Menyediakan Portal Switcher untuk Admin/Staf Platform**:
   - Jika `isPlatformAdminOrStaff(user.primaryRole, user.global_permissions)` bernilai `true`:
     - Di **B2C Storefront**: Sembunyikan tombol *"Buka Toko Gratis"* dan *"Seller Center"* di Navbar, Mobile Menu, dan Sidebar Akun.
     - Di **`host-app` B2B**: Paksa mount hanya ke **`remote-admin`**. Jangan pernah merender tautan pindah ke `remote-vendor`, bahkan untuk `SUPER_ADMIN`.
3. **Isolasi Vendor dan Customer**:
   - Jika `isPlatformAdminOrStaff(...)` bernilai `false`:
     - Di **`host-app` B2B**: Paksa mount hanya ke **`remote-vendor`** apabila pengguna memiliki entri `tenant_permissions` atau `sellerCenterEligible === true` dari `GET /api/v1/vendors/me/onboarding`.
     - Jika akun `CUSTOMER` biasa (tanpa toko) mencoba membuka portal B2B, tampilkan layar edukatif dengan tautan kembali ke Storefront `/account/vendor` untuk mendaftar toko — **jangan** pernah merender shell `remote-admin`.

```mermaid
flowchart TD
    Login["User Terautentikasi di B2B Host App"] --> CheckAdmin{"isPlatformAdminOrStaff(primaryRole, global_permissions)?"}
    CheckAdmin -- "Ya (SUPER_ADMIN, ADMIN, CS, STAFF_PROMO, dll)" --> MountAdmin["Mount remote-admin (Admin Panel)<br/>Sembunyikan semua UI Seller Center"]
    CheckAdmin -- "Tidak (VENDOR_OWNER, VENDOR_STAFF, CUSTOMER)" --> CheckVendor{"Punya tenant_permissions atau sellerCenterEligible?"}
    CheckVendor -- "Ya" --> MountVendor["Mount remote-vendor (Seller Center)<br/>Aktifkan x-shop-id & Multi-Shop Switcher"]
    CheckVendor -- "Tidak (Customer tanpa toko)" --> BlockScreen["Tampilkan Layar 'Belum Memiliki Toko'<br/>CTA ke Storefront /account/vendor"]
```

---

## Dokumen Terkait

- [Alur Bisnis Step-Up Authentication](../20-business-flows/step-up-authentication.md)
- [Alur Bisnis Otorisasi RBAC](../20-business-flows/rbac-authorization.md)
- [Katalog Permission](../40-security/permission-catalog.md)
- [ADR-0002: Hybrid Multi-Tenant RBAC](../90-decisions/ADR-0002-hybrid-rbac-global-and-tenant.md)
- [ADR-0006: Step-Up OTP untuk Operasi Sensitif](../90-decisions/ADR-0006-step-up-otp-for-critical-operations.md)
