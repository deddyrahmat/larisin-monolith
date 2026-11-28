---
title: Integrasi Frontend B2B — Seller Center Workspace & Admin Vendor Approval
module: vendor-module
doc_type: how-to
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/controller/admin-vendor.controller.ts
  - src/modules/vendor/dto/admin-vendor-query.dto.ts
  - src/modules/auth/auth.controller.ts
  - src/core/auth/portal-policy.ts
---

# Integrasi Frontend B2B — Seller Center Workspace & Admin Vendor Approval

Panduan ini mencakup kontrak integrasi untuk ekosistem microfrontend B2B (**`host-app`**, **`remote-vendor`**, dan **`remote-admin`** di `b2b-workspace`). Fokus utamanya adalah pertukaran sesi SSO yang terisolasi, resolusi konteks multi-toko dinamis (`GET /api/v1/vendors/me/context`), *Onboarding Checklist* 6 langkah, `VerifiedShopGuard` yang mewarisi status verifikasi staf, *Strict Portal Segregation*, serta halaman persetujuan vendor di `remote-admin`.

---

## 1. Isolasi Sesi & Pertukaran Tiket SSO (`host-app`)

1. **Client Identity Header Wajib**: Instance Axios `b2bApi` di `@larisin-b2b/shared-api` wajib mengirim header `X-Client-App: b2b-portal` dan `withCredentials: true` sehingga backend memakai cookie `lrs_b2b_*` dengan klaim JWT `aud: "larisin:portal"`.
2. **Halaman Penerima SSO (`SsoHandoffPage.tsx`)**:
   - Baca parameter `token` dan `next` dari **`window.location.hash`** (`#token=...&next=...`), **bukan** dari `window.location.search`.
   - Segera hapus token dari address bar menggunakan `window.history.replaceState(null, '', '/sso')`.
   - Bersihkan state autentikasi lama (`clearAuth()`) lalu tukar tiket melalui **`POST /api/v1/auth/sso-verify`** dengan payload `{ ssoToken: token }`.
   - Setelah cookie `lrs_b2b_*` tertulis oleh backend, panggil `GET /api/v1/auth/me` untuk menyinkronkan klaim segar dari DB, lalu navigasi hanya ke rute allowlist (`SAFE_NEXT = ['/', '/onboarding', '/settings/verification']`).

```tsx
const SAFE_NEXT = new Set(['/', '/onboarding', '/settings/verification']);

export async function completeSsoHandoff(
  b2bApi: any,
  clearAuth: () => void,
  setAuth: (user: any) => void,
  navigate: (path: string, opts?: { replace?: boolean }) => void,
) {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const ssoToken = params.get('token');
  const next = params.get('next') ?? '/';
  window.history.replaceState(null, '', '/sso');

  if (!ssoToken) {
    throw new Error('Tautan Seller Center tidak valid. Silakan masuk kembali dari Marketplace.');
  }

  clearAuth();
  await b2bApi.post('/api/v1/auth/sso-verify', { ssoToken });

  const meRes = await b2bApi.get('/api/v1/auth/me');
  setAuth(meRes.data.data);

  navigate(SAFE_NEXT.has(next) ? next : '/', { replace: true });
}
```

---

## 2. Konteks Multi-Toko Dinamis (`GET /api/v1/vendors/me/context`)

Sesuai arsitektur **Double-Job Staff** (`@@unique([shopId, userId])` pada `ShopMember`), satu pengguna dapat menjadi pemilik di Toko A sekaligus staf operasional di Toko B. Karena itu, **dilarang keras** melakukan *hardcode* nama toko atau mengambil `Object.keys(tenant_permissions)[0]` secara sembarang.

### 2.1 Kontrak Response `GET /api/v1/vendors/me/context`

Endpoint menerima query opsional `?shopId=<shopId>` untuk memilih toko aktif.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "hasShop": true,
    "activeShop": {
      "shopId": "shp_vendor_001",
      "shopName": "Gadgeton Flagship Store",
      "shopSlug": "gadgeton-flagship-store",
      "logoUrl": "https://cdn.larisin.com/vendors/shp_vendor_001/logo/logo.webp",
      "status": "ACTIVE_VERIFIED",
      "isOwner": false,
      "roleName": "Admin Toko",
      "permissions": [
        "shop:read",
        "shop:update",
        "shop:courier:manage",
        "product:read",
        "product:create",
        "product:update",
        "product:delete",
        "order:read",
        "order:process",
        "order:ship",
        "order:cancel",
        "promotion:manage",
        "chat:read",
        "chat:reply",
        "report:read"
      ],
      "limits": {
        "maxStaff": 10,
        "maxCustomRoles": 5,
        "inviteExpiryHours": 72,
        "retentionDays": 180
      }
    },
    "accessibleShops": [
      {
        "shopId": "shp_vendor_001",
        "shopName": "Gadgeton Flagship Store",
        "shopSlug": "gadgeton-flagship-store",
        "logoUrl": "https://cdn.larisin.com/vendors/shp_vendor_001/logo/logo.webp",
        "status": "ACTIVE_VERIFIED",
        "isOwner": false,
        "roleName": "Admin Toko",
        "permissions": ["shop:read", "..."]
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T01:35:00.000Z",
    "path": "/api/v1/vendors/me/context",
    "requestId": "req-ctx-01",
    "durationMs": 9
  }
}
```

> [!WARNING] Implementation Note
> Di `VendorStaffService.getShopContext()` (`src/modules/vendor/service/vendor-staff.service.ts` L1134), resolusi `permissions` untuk anggota staf saat ini memanggil `resolvePermissionsForRole(membership.roleNameSnapshot)` tanpa memuat definisi *custom role* dari `USER_CONTRACT`. Akibatnya, untuk staf yang memakai **Peran Kustom**, field `activeShop.permissions` dari `/vendors/me/context` dapat jatuh ke fallback 3 izin (`['shop:read', 'product:read', 'order:read']`). Untuk evaluasi gating menu `<Can permission="..." />` yang akurat bagi peran kustom, gabungkan (`merge`) dengan klaim `user.tenant_permissions[activeShop.shopId]` dari `GET /api/v1/auth/me`.

### 2.2 Hook `useActiveShop` & Header `x-shop-id` Multi-Shop Switcher

Setiap kali pengguna mengganti toko aktif lewat dropdown *Shop Switcher*, simpan `activeShopId` di store workspace, set header default `x-shop-id` pada interceptor Axios `b2bApi` (dibaca oleh `PermissionsGuard` dan `CurrentActor`), lalu invalidasi seluruh query domain toko:

```ts
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { b2bApi } from '@larisin-b2b/shared-api';

export interface AccessibleShop {
  shopId: string;
  shopName: string;
  shopSlug: string;
  logoUrl: string | null;
  status: string;
  isOwner: boolean;
  roleName: string;
  permissions: string[];
}

export interface ShopContextData {
  hasShop: boolean;
  activeShop: (AccessibleShop & { limits?: Record<string, number> }) | null;
  accessibleShops: AccessibleShop[];
}

export function useActiveShop(selectedShopId?: string) {
  const queryClient = useQueryClient();

  const contextQuery = useQuery({
    queryKey: ['vendor', 'context', selectedShopId ?? 'default'],
    queryFn: async () => {
      const res = await b2bApi.get<{ data: ShopContextData }>('/api/v1/vendors/me/context', {
        params: selectedShopId ? { shopId: selectedShopId } : undefined,
      });
      return res.data.data;
    },
    staleTime: 60_000,
  });

  const onboardingQuery = useQuery({
    queryKey: ['seller', 'onboarding'],
    queryFn: async () => {
      const res = await b2bApi.get('/api/v1/vendors/me/onboarding');
      return res.data.data;
    },
    staleTime: 30_000,
  });

  const activeShop = contextQuery.data?.activeShop ?? null;

  const switchShop = async (nextShopId: string) => {
    localStorage.setItem('larisin_active_shop_id', nextShopId);
    b2bApi.defaults.headers.common['x-shop-id'] = nextShopId;
    await queryClient.invalidateQueries();
  };

  return {
    activeShop,
    accessibleShops: contextQuery.data?.accessibleShops ?? [],
    shopId: activeShop?.shopId ?? onboardingQuery.data?.shop?.id ?? null,
    onboarding: onboardingQuery.data ?? null,
    isVerified:
      onboardingQuery.data?.state === 'VERIFIED' || activeShop?.status === 'ACTIVE_VERIFIED',
    isLoading: contextQuery.isLoading || onboardingQuery.isLoading,
    switchShop,
  };
}
```

---

## 3. Onboarding Checklist 6 Langkah (`remote-vendor`)

Penjual baru yang diarahkan ke `/onboarding` disambut oleh komponen `<OnboardingChecklist />` berisi progress ring (*"X/6 selesai"*) dan banner tipis di `VendorLayout` selama status toko belum `VERIFIED`.

| Key | Label UI | Kondisi Selesai | Rute CTA |
|---|---|---|---|
| `SHOP_PROFILE` | Profil Toko | Nama toko, deskripsi, dan `logoUrl` terisi | `/shop-profile` |
| `PAYOUT_ACCOUNT` | Rekening Pencairan | Data rekening bank lengkap (`bank.code` & nomor rekening atau `ShopBankAccount` aktif) | `/wallet/bank-accounts` |
| `KYC` | Verifikasi Identitas (KYC) | `verificationStatus === 'VERIFIED'` (`PENDING_REVIEW` tampil sebagai *"Sedang Ditinjau"*) | `/settings/verification` |
| `PICKUP_ADDRESS` | Alamat Pengiriman | `address`, `city`, dan `postalCode` terisi | `/shop-profile#address` |
| `COURIER` | Jasa Kirim | Minimal 1 kurir aktif (`GET /api/v1/vendors/:shopId/couriers/active`) | `/couriers` |
| `FIRST_PRODUCT` | Produk Pertama | Minimal 1 produk dipublikasikan | `/products/new` |

> [!NOTE] Kompatibilitas `checklist` Backend vs Client Fallback
> Karena `GET /api/v1/vendors/me/onboarding` saat ini mengembalikan `checklist: []`, `<OnboardingChecklist />` harus memprioritaskan `onboarding.checklist` jika non-kosong, dan menghitung status 6 item secara otomatis dari properti `onboarding.shop` + kurir aktif + jumlah produk apabila array `checklist` kosong.

---

## 4. `VerifiedShopGuard` & Pewarisan Status Staf

Di `VendorService.getMyOnboarding()` dan `VendorService.getShopByUserId()`, backend memeriksa apakah pengguna adalah **pemilik toko** (`Shop.userId`) **atau anggota staf aktif** (`ShopMember.status === 'ACTIVE'`). Dengan demikian, seorang staf gudang atau admin toko pada toko `ACTIVE_VERIFIED` otomatis mewarisi `state: 'VERIFIED'` dan tidak pernah terkunci oleh `VerifiedShopGuard`.

Untuk toko yang masih dalam status `KYC_REQUIRED`, `KYC_PENDING`, atau `KYC_REJECTED`, `VerifiedShopGuard` **dilarang** menampilkan layar putih kosong atau melakukan *redirect* diam-diam. Tampilkan *empty state* edukatif yang jelas:

```tsx
export function VerifiedShopGuard({
  isVerified,
  onboardingState,
  children,
}: {
  isVerified: boolean;
  onboardingState?: string;
  children: React.ReactNode;
}) {
  if (isVerified) {
    return <>{children}</>;
  }

  return (
    <div className="mx-auto max-w-xl rounded-xl border border-amber-200 bg-amber-50 p-6 text-center">
      <h2 className="text-lg font-semibold text-slate-900">
        Fitur Ini Aktif Setelah Verifikasi Identitas Disetujui
      </h2>
      <p className="mt-2 text-sm text-slate-700">
        {onboardingState === 'KYC_PENDING'
          ? 'Dokumen KTP toko Anda sedang ditinjau oleh tim Admin Larisin. Anda tetap dapat melengkapi profil toko dan pengaturan kurir sembari menunggu.'
          : 'Lengkapi unggahan dokumen KTP/NPWP toko untuk membuka akses katalog penuh dan penarikan dana tanpa batas bulanan.'}
      </p>
      <a
        href="/onboarding"
        className="mt-4 inline-flex min-h-[44px] items-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
      >
        Lihat Checklist Onboarding
      </a>
    </div>
  );
}
```

---

## 5. Aturan UI Strict Portal Segregation

Berdasarkan `src/core/auth/portal-policy.ts`, seluruh akun Platform Admin & Staf Internal (`SUPER_ADMIN`, `ADMIN`, `CS`, `MARKETING`, atau siapa pun dengan `global_permissions.length > 0`) dipisahkan total dari Seller Center:

1. **Dilarang menampilkan tombol *Portal Switcher* (Admin ↔ Seller Center)** di header `host-app` bagi akun Platform Admin/Staf.
2. **Router Guard (`RoleRouter`)**: Jika `isPlatformAdminOrStaff(user)` bernilai `true`, rute aplikasi langsung dikunci ke `remote-admin`. Mencoba membuka rute Seller Center memicu layar edukatif *"Akses Terbatas — Gunakan Akun Penjual Terpisah"*.
3. **Penanganan Error Backend**: Jika request tetap terkirim ke endpoint vendor, backend mengembalikan `403 Forbidden` dengan kode `SELLER_CENTER_NOT_ELIGIBLE` (pada `/vendors/me/onboarding`, `/vendors/me/context`, `/vendors/register`) atau `SHOP_ACCESS_DENIED` (pada `ShopOwnershipGuard`).
4. **Kembali ke Marketplace untuk Penjual**: Di `VendorHeader` (`remote-vendor`), tombol **"Marketplace"** membuka B2C Storefront. Karena sesi B2C (`lrs_b2c_*`) dan B2B (`lrs_b2b_*`) terisolasi, *logout* di Seller Center **tidak** memutus sesi belanja di B2C.

---

## 6. Halaman `VendorApprovalPage` di `remote-admin`

Halaman persetujuan dan daftar vendor di `remote-admin` (`VendorApprovalPage.tsx` dan `VendorListPage.tsx`) terhubung ke `GET /api/v1/admin/shops` (izin: `vendor:read`), `PUT /api/v1/vendors/:shopId/verify` (izin: `vendor:verify`), dan `PUT /api/v1/vendors/:shopId/approve` (izin: `vendor:approve`).

### 6.1 Kontrak Query & Tab Mapping (`AdminShopQueryDto`)

| Tab di `VendorApprovalPage` | Query Params ke `GET /api/v1/admin/shops` | Badge dari Top-Level `summary` |
|---|---|---|
| **Menunggu Review** | `verificationStatus=PENDING_REVIEW` (atau `status=PENDING_APPROVAL`) | `response.summary.pendingReview` |
| **Aktif & Terverifikasi** | `status=ACTIVE_VERIFIED` | `response.summary.activeVerified` |
| **Ditangguhkan** | `status=SUSPENDED` | `response.summary.suspended` |
| **Semua Toko** | *(tanpa filter status)* | `response.summary.total` |

Parameter query tambahan yang didukung server-side: `page` (default `1`), `limit` (default `20`, maks `100`), `search` (mencari di `name`, `slug`, `category`, `city`, `province` secara *case-insensitive*), `sortBy` (`name`, `category`, `status`, `verificationStatus`, `createdAt`, `updatedAt`), dan `sortOrder` (`asc` | `desc`).

### 6.2 Pola TanStack Query (`staleTime: 10s`, `refetchOnMount: 'always'`) & Invalidasi Mutasi

```ts
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { b2bApi } from '@larisin-b2b/shared-api';

export interface AdminShopSummary {
  pendingReview: number;
  activeVerified: number;
  suspended: number;
  total: number;
}

export interface AdminShopListResponse {
  data: any[];
  meta: { total: number; page: number; limit: number; totalPages: number };
  summary: AdminShopSummary;
}

export function useAdminVendorApprovalList(params: {
  page: number;
  limit: number;
  search?: string;
  status?: string;
  verificationStatus?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}) {
  return useQuery<AdminShopListResponse>({
    queryKey: ['admin', 'shops', params],
    queryFn: async () => {
      const res = await b2bApi.get('/api/v1/admin/shops', { params });
      // ResponseInterceptor mempertahankan properti top-level `summary` di body respons
      return {
        data: res.data.data,
        meta: res.data.meta,
        summary: res.data.summary,
      };
    },
    staleTime: 10_000,
    refetchOnMount: 'always',
    refetchInterval: false, // Zero background polling
  });
}

export function useVerifyShopMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      shopId,
      action,
      reason,
    }: {
      shopId: string;
      action: 'APPROVE' | 'REJECT';
      reason?: string;
    }) => {
      const res = await b2bApi.put(`/api/v1/vendors/${shopId}/verify`, { action, reason });
      return res.data.data;
    },
    onSuccess: async () => {
      // Invalidasi seluruh tab & badge summary agar angka langsung mutakhir
      await queryClient.invalidateQueries({ queryKey: ['admin', 'shops'] });
    },
  });
}
```

> [!TIP] Menampilkan Dokumen KTP/NPWP pada Modal Review Admin
> Saat Admin mengklik *"Lihat Dokumen KTP/NPWP"* di modal review `VendorApprovalPage`, selalu gunakan tautan native `<a href={shop.documentKtpUrl} target="_blank" rel="noopener noreferrer">` — **jangan pernah** memanggil `b2bApi.get(url, { responseType: 'blob' })` agar tidak terblokir CORS Object Storage. Detail aturan lengkap tersedia di [Panduan Upload Media & KYC](./vendor-media-and-kyc-upload-ux.md).

---

## 7. Referensi Terkait

- [Integrasi Frontend B2C — Seller Onboarding](./b2c-seller-onboarding-ux.md)
- [Panduan UI Operasional Wallet, Withdrawal, Staf & Promosi](./wallet-withdrawal-staff-and-promo-ui.md)
- [API Staf, Role & Audit Log](../30-api-reference/staff-roles-and-audit.md)
- [Kontrol Keamanan & Segregasi Portal](../40-security/security-controls.md)
- [Histori Perbaikan Filter Admin Vendor](../99-history/2026-admin-vendor-filters-fix.md)
