---
title: Integrasi Frontend B2C — Seller Onboarding & Status Hub
module: vendor-module
doc_type: how-to
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/dto/register-shop.dto.ts
  - src/modules/vendor/dto/submit-verification.dto.ts
  - src/modules/vendor/presenter/shop.presenter.ts
  - src/modules/auth/auth.controller.ts
---

# Integrasi Frontend B2C — Seller Onboarding & Status Hub

Panduan ini menetapkan kontrak integrasi resmi untuk **B2C Storefront (`b2c-workspace/apps/storefront`)** saat mengelola alur pendaftaran penjual (*seller onboarding*), navigasi masuk Seller Center, pengiriman dokumen KYC, hingga perpindahan sesi via SSO ke portal B2B.

Arsitektur ini dirancang untuk menghilangkan akar masalah historis (lihat [RCA Insiden Onboarding B2C ke B2B](../99-history/2026-b2c-to-b2b-vendor-onboarding-rca.md)): **identitas sesi (*client state*) dipisahkan tegas dari status toko (*server state*)**, dan seluruh komponen navigasi memakai satu *Single Source of Truth* dari `GET /api/v1/vendors/me/onboarding`.

---

## 1. Prinsip Arsitektur Frontend B2C

1. **Client Identity Header Wajib**: Semua panggilan HTTP dari B2C Storefront harus mengirim header `X-Client-App: b2c-storefront` dan `withCredentials: true` agar backend menulis/membaca cookie terisolasi `lrs_b2c_*` (terpisah dari `lrs_b2b_*` milik Portal B2B).
2. **Satu Sumber Kebenaran Status Penjual**: Dilarang menurunkan status "sudah punya toko" dari `user.tenant_permissions` di `localStorage`/Zustand. Seluruh komponen (`Navbar`, `MobileMenu`, `AccountSidebar`, dan halaman `/account/vendor`) wajib membaca hook `useSellerContext()` berbasis TanStack Query `['seller', 'onboarding']`.
3. **Anti-Collapse Error Pattern**: Error jaringan, `401`, `429`, atau `500` **tidak boleh pernah** diperlakukan sebagai `NOT_REGISTERED`. Jika gagal memuat status toko, tampilkan komponen error dengan tombol *"Coba Lagi"* dan `requestId` — bukan formulir *"Buka Toko Sekarang"*.
4. **Zero-Cache Service Worker**: Semua path `/api/` dan `/account` wajib bersifat *network-only* pada `public/sw.js` agar status penjual dan data akun tidak pernah bocor dari *cache* perangkat bersama.

---

## 2. State Machine Onboarding (`GET /api/v1/vendors/me/onboarding`)

Endpoint `GET /api/v1/vendors/me/onboarding` selalu mengembalikan HTTP `200 OK` untuk pelanggan biasa maupun penjual/staf toko (tidak pernah `404` saat user belum memiliki toko), sehingga frontend cukup merender tampilan berdasarkan enum `state` dari `VendorOnboardingPolicy`.

> [!WARNING] Implementation Note
> Di `VendorService.getMyOnboarding()` (`src/modules/vendor/service/vendor.service.ts`), field `checklist` saat ini masih mengembalikan array kosong `[]` (*placeholder*). Frontend B2C tetap cukup mengandalkan `state`, `nextAction`, `sellerCenterEligible`, dan `shop` untuk navigasi status hub. Selain itu, jika akun **Admin/Staf Platform** memanggil endpoint ini, backend secara eksplisit mengembalikan `403 Forbidden` dengan `error.code = "SELLER_CENTER_NOT_ELIGIBLE"`.

### 2.1 Kontrak Response & Mapping UI

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "state": "KYC_PENDING",
    "nextAction": "WAIT_REVIEW",
    "sellerCenterEligible": true,
    "shop": {
      "id": "shp_cm123456",
      "name": "Toko Berkah Jaya",
      "slug": "toko-berkah-jaya-a1b2",
      "logoUrl": "https://cdn.larisin.com/vendors/pending/usr_1/logo/logo.webp",
      "bannerUrl": null,
      "category": "ELECTRONICS",
      "city": "Jakarta Selatan",
      "province": "DKI Jakarta",
      "address": "Jl. Kemang Raya No. 10",
      "status": "ACTIVE_BASIC",
      "verificationStatus": "PENDING_REVIEW",
      "rejectionReason": null,
      "bank": {
        "code": "BCA",
        "accountName": "BUDI SANTOSO",
        "accountNumberMasked": "••••7890"
      },
      "wallet": {
        "tier": "BASIC",
        "balance": "0"
      }
    },
    "checklist": []
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T01:30:00.000Z",
    "path": "/api/v1/vendors/me/onboarding",
    "requestId": "req-9a8b7c6d",
    "durationMs": 14
  }
}
```

| `state` | `nextAction` | `sellerCenterEligible` | Badge di `<SellerCenterEntry />` | Komponen di `<OnboardingStatusHub />` |
|---|---|:---:|---|---|
| `NOT_REGISTERED` | `REGISTER_SHOP` | `false` | Tautan *"Buka Toko Gratis"* | `RegisterShopIntro` → `RegisterShopForm` |
| `KYC_REQUIRED` | `SUBMIT_KYC` | `true` | Amber: *"Lengkapi KYC"* | `KycSubmissionCard` |
| `KYC_PENDING` | `WAIT_REVIEW` | `true` | Biru: *"Ditinjau"* | `KycPendingCard` + CTA *"Masuk Seller Center"* |
| `KYC_REJECTED` | `RESUBMIT_KYC` | `true` | Merah: *"Perlu Perbaikan"* | `KycSubmissionCard` (mode resubmit + `rejectionReason`) |
| `VERIFIED` | `OPEN_SELLER_CENTER` | `true` | Hijau: *"Terverifikasi"* | `VerifiedSellerCard` + CTA *"Masuk Seller Center"* |
| `SUSPENDED` | `CONTACT_SUPPORT` | `true` | Abu/Merah: *"Ditangguhkan"* | `SuspendedCard` + `rejectionReason` |

---

## 3. Hook `useSellerContext` & Komponen `<SellerCenterEntry />`

### 3.1 Query Hook (`src/features/seller-onboarding/hooks/useSellerContext.ts`)

```ts
import { useQuery } from '@tanstack/react-query';
import { b2cApiClient } from '@larisin/api-client';

export type OnboardingState =
  | 'NOT_REGISTERED'
  | 'KYC_REQUIRED'
  | 'KYC_PENDING'
  | 'KYC_REJECTED'
  | 'VERIFIED'
  | 'SUSPENDED';

export type NextAction =
  | 'REGISTER_SHOP'
  | 'SUBMIT_KYC'
  | 'WAIT_REVIEW'
  | 'RESUBMIT_KYC'
  | 'OPEN_SELLER_CENTER'
  | 'CONTACT_SUPPORT';

export interface OwnerShopSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  bannerUrl: string | null;
  category: string | null;
  city: string | null;
  province: string | null;
  address: string | null;
  status: 'ACTIVE_BASIC' | 'ACTIVE_VERIFIED' | 'SUSPENDED' | 'INACTIVE';
  verificationStatus: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  rejectionReason: string | null;
  bank: {
    code?: string | null;
    accountName?: string | null;
    accountNumberMasked?: string;
  };
  wallet?: {
    tier: 'BASIC' | 'VERIFIED';
    balance: string | number;
  };
}

export interface SellerOnboardingResponse {
  state: OnboardingState;
  nextAction: NextAction;
  sellerCenterEligible: boolean;
  shop: OwnerShopSummary | null;
  checklist: unknown[];
}

export const sellerKeys = {
  onboarding: ['seller', 'onboarding'] as const,
};

export async function fetchMyOnboarding(): Promise<SellerOnboardingResponse> {
  const res = await b2cApiClient.get<{ data: SellerOnboardingResponse }>(
    '/api/v1/vendors/me/onboarding',
  );
  return res.data.data;
}

export function useSellerContext(isAuthenticated: boolean) {
  const query = useQuery({
    queryKey: sellerKeys.onboarding,
    queryFn: fetchMyOnboarding,
    enabled: isAuthenticated,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: (failureCount, error: any) => {
      const code = error?.response?.data?.error?.code;
      if (code === 'SELLER_CENTER_NOT_ELIGIBLE') return false;
      return failureCount < 2;
    },
  });

  const errorCode = (query.error as any)?.response?.data?.error?.code as string | undefined;

  return {
    ...query,
    errorCode,
    isPlatformStaffBlocked: errorCode === 'SELLER_CENTER_NOT_ELIGIBLE',
    state: query.data?.state,
    shop: query.data?.shop ?? null,
    isSeller: Boolean(query.data?.shop),
    canOpenSellerCenter: query.data?.sellerCenterEligible ?? false,
  };
}
```

### 3.2 Reactive `<SellerCenterEntry />` (CLS 0 Skeleton + State Badge)

Komponen ini dipakai di tiga tempat sekaligus (`sidebar`, `navbar`, `mobile`) agar tampilan selalu sinkron secara instan begitu mutasi `registerShop` selesai:

```tsx
import Link from 'next/link';
import { Store } from 'lucide-react';
import { useSellerContext, type OnboardingState } from '../hooks/useSellerContext';
import { useSellerCenterHandoff } from '../hooks/useSellerCenterHandoff';

const BADGE_BY_STATE: Partial<Record<OnboardingState, { label: string; className: string }>> = {
  KYC_REQUIRED: { label: 'Lengkapi KYC', className: 'bg-amber-100 text-amber-800' },
  KYC_PENDING: { label: 'Ditinjau', className: 'bg-blue-100 text-blue-800' },
  KYC_REJECTED: { label: 'Perlu Perbaikan', className: 'bg-red-100 text-red-800' },
  VERIFIED: { label: 'Terverifikasi', className: 'bg-emerald-100 text-emerald-800' },
  SUSPENDED: { label: 'Ditangguhkan', className: 'bg-slate-200 text-slate-700' },
};

export function SellerCenterEntry({ isAuthenticated }: { isAuthenticated: boolean }) {
  const { isLoading, isError, isPlatformStaffBlocked, isSeller, state, canOpenSellerCenter } =
    useSellerContext(isAuthenticated);
  const handoff = useSellerCenterHandoff();

  if (!isAuthenticated || isPlatformStaffBlocked) {
    return null;
  }

  // CLS 0: tinggi tetap 44px agar layout tidak bergeser saat data datang
  if (isLoading) {
    return <div className="h-11 w-full animate-pulse rounded-lg bg-slate-200" aria-hidden="true" />;
  }

  // Anti-Collapse: saat error jaringan, tetap arahkan ke /account/vendor (halaman status hub akan menampilkan ErrorState)
  if (isError || !isSeller) {
    return (
      <Link
        href="/account/vendor"
        className="flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100"
      >
        <Store className="h-4 w-4" />
        <span>{isError ? 'Toko Saya' : 'Buka Toko Gratis'}</span>
      </Link>
    );
  }

  const badge = state ? BADGE_BY_STATE[state] : undefined;

  return (
    <button
      type="button"
      disabled={!canOpenSellerCenter || handoff.isPending}
      onClick={() => handoff.mutate({ target: 'seller-center', next: '/' })}
      className="flex min-h-[44px] w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:opacity-60"
    >
      <span className="flex items-center gap-2">
        <Store className="h-4 w-4" />
        <span>{handoff.isPending ? 'Membuka Seller Center...' : 'Seller Center'}</span>
      </span>
      {badge && (
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>
          {badge.label}
        </span>
      )}
    </button>
  );
}
```

---

## 4. `OnboardingStatusHub` & 4-Step `OnboardingStepper`

```mermaid
flowchart TD
    A["Buka /account/vendor"] --> B{"useSellerContext"}
    B -- "isLoading" --> SK["StatusHubSkeleton (CLS 0)"]
    B -- "isError" --> ER["ErrorState + requestId + Tombol Coba Lagi"]
    B -- "403 SELLER_CENTER_NOT_ELIGIBLE" --> PS["Info Segregasi Portal Admin/Staf"]
    B -- "NOT_REGISTERED" --> IN["RegisterShopIntro -> RegisterShopForm"]
    IN -- "201 Created" --> SU["RegistrationSuccess (Hitung Mundur 5s)"]
    IN -- "409 VENDOR_ALREADY_REGISTERED" --> SYNC["Auto-Sync Cache dari error.details.onboarding"]
    SU -- "Auto / Klik Seller Center" --> SSO["POST /api/v1/auth/sso-handoff -> /sso#token=..."]
    SU -- "Batal / Tetap Belanja" --> HUB["Render Status Hub Sesuai State"]
    SYNC --> HUB
    B -- "KYC_REQUIRED / KYC_PENDING / KYC_REJECTED / VERIFIED / SUSPENDED" --> HUB
```

### 4.1 Pemetaan 4 Langkah `OnboardingStepper`

| Langkah | Label Step | Aktif / Selesai Saat |
|---|---|---|
| 1 | **Daftar Toko** | Aktif saat `NOT_REGISTERED`; Selesai untuk semua state lainnya |
| 2 | **Verifikasi Identitas (KYC)** | Aktif saat `KYC_REQUIRED` atau `KYC_REJECTED`; Selesai saat `KYC_PENDING` atau `VERIFIED` |
| 3 | **Ditinjau Admin** | Aktif saat `KYC_PENDING`; Selesai saat `VERIFIED` |
| 4 | **Toko Terverifikasi** | Selesai saat `VERIFIED` |

### 4.2 Implementasi Anti-Collapse pada `OnboardingStatusHub`

```tsx
export function OnboardingStatusHub({ isAuthenticated }: { isAuthenticated: boolean }) {
  const { state, shop, isLoading, isError, error, isPlatformStaffBlocked, refetch } =
    useSellerContext(isAuthenticated);

  if (isLoading) {
    return <StatusHubSkeleton />;
  }

  if (isPlatformStaffBlocked) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-slate-900">
        <h2 className="text-lg font-semibold">Akun Staf Platform Tidak Dapat Membuka Toko</h2>
        <p className="mt-2 text-sm text-slate-700">
          Sesuai kebijakan segregasi portal Larisin, akun Admin/Staf Platform tidak diperbolehkan
          memiliki toko. Gunakan akun pelanggan terpisah untuk mendaftar sebagai penjual.
        </p>
      </div>
    );
  }

  // WAJIB Anti-Collapse Pattern: JANGAN pernah jatuh ke form daftar toko saat error jaringan / 500
  if (isError || !state) {
    const requestId = (error as any)?.response?.data?.meta?.requestId;
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-6">
        <h2 className="text-base font-semibold text-red-900">Gagal Memuat Status Toko Anda</h2>
        <p className="mt-1 text-sm text-red-700">
          Terjadi gangguan koneksi saat memeriksa status penjual. Data toko Anda aman dan tidak hilang.
        </p>
        {requestId && (
          <p className="mt-2 font-mono text-xs text-red-600">Trace ID: {requestId}</p>
        )}
        <button
          type="button"
          onClick={() => refetch()}
          className="mt-4 min-h-[44px] rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800"
        >
          Coba Lagi
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <OnboardingStepper state={state} />
      {state === 'NOT_REGISTERED' && <RegisterShopFlow />}
      {(state === 'KYC_REQUIRED' || state === 'KYC_REJECTED') && (
        <KycSubmissionCard shop={shop} isResubmit={state === 'KYC_REJECTED'} />
      )}
      {state === 'KYC_PENDING' && <KycPendingCard shop={shop} />}
      {state === 'VERIFIED' && <VerifiedSellerCard shop={shop} />}
      {state === 'SUSPENDED' && <SuspendedCard shop={shop} />}
    </div>
  );
}
```

---

## 5. Form Registrasi Toko (React Hook Form + Zod + `Idempotency-Key`)

Validasi di klien harus **100% identik** dengan `RegisterShopDto` (`src/modules/vendor/dto/register-shop.dto.ts`). Perhatikan secara khusus bahwa **`category`** dan **`bankCode`** wajib **UPPERCASE** sesuai daftar enum backend, dan **`ktpUrl`** wajib berupa URL storage sah hasil unggah media pra-registrasi (lihat [Panduan Upload Media & KYC](./vendor-media-and-kyc-upload-ux.md)).

### 5.1 Schema Zod (`src/features/seller-onboarding/model/registerShop.schema.ts`)

```ts
import { z } from 'zod';

export const SHOP_CATEGORIES = [
  'ELECTRONICS',
  'FASHION',
  'FOOD',
  'HOME',
  'BEAUTY',
  'OTHER',
] as const;

export const SUPPORTED_BANK_CODES = [
  'BCA',
  'MANDIRI',
  'BNI',
  'BRI',
  'BSI',
  'PERMATA',
  'CIMB',
] as const;

export const registerShopSchema = z.object({
  name: z.string().trim().min(3, 'Nama toko minimal 3 karakter').max(60, 'Maksimal 60 karakter'),
  description: z
    .string()
    .trim()
    .min(20, 'Deskripsi toko minimal 20 karakter')
    .max(1000, 'Maksimal 1000 karakter'),
  category: z.enum(SHOP_CATEGORIES, { message: 'Pilih kategori toko yang valid' }),
  bankCode: z.enum(SUPPORTED_BANK_CODES, { message: 'Pilih bank pencairan yang didukung' }),
  bankAccountNumber: z
    .string()
    .trim()
    .regex(/^\d{8,20}$/, 'Nomor rekening harus 8–20 digit angka'),
  bankAccountName: z
    .string()
    .trim()
    .min(3, 'Nama pemilik rekening minimal 3 karakter')
    .max(100, 'Maksimal 100 karakter'),
  addressCity: z.string().trim().min(2, 'Kota/Kabupaten wajib diisi').max(100),
  addressProvince: z.string().trim().optional(),
  addressStreet: z.string().trim().optional(),
  addressPostalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/, 'Kode pos harus 5 digit angka')
    .optional()
    .or(z.literal('')),
  ktpUrl: z
    .string()
    .trim()
    .min(1, 'Dokumen KTP wajib diunggah sebelum mendaftar')
    .max(1000),
  logoUrl: z.string().trim().max(1000).optional(),
  bannerUrl: z.string().trim().max(1000).optional(),
});

export type RegisterShopFormValues = z.infer<typeof registerShopSchema>;
```

### 5.2 Mutasi `useRegisterShop` dengan `Idempotency-Key` & Auto-Sync `409`

Buat satu `idempotencyKey = crypto.randomUUID()` per sesi pengisian formulir (disimpan di `useRef` atau state form, baru di-reset jika user mengubah payload). Jika pengguna mengklik tombol *Submit* dua kali atau mengalami *retry* jaringan, backend membaca cache Redis `idem:vendor-register:{ownerId}:{idempotencyKey}` (TTL 24 jam) dan mengembalikan respons sukses yang sama tanpa membuat toko ganda.

```ts
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { b2cApiClient } from '@larisin/api-client';
import { sellerKeys, type SellerOnboardingResponse, type OwnerShopSummary } from './useSellerContext';
import type { RegisterShopFormValues } from '../model/registerShop.schema';

interface RegisterShopResult {
  shop: OwnerShopSummary;
  onboarding: Omit<SellerOnboardingResponse, 'shop' | 'checklist'>;
}

export function useRegisterShop(onRefreshSession: () => Promise<void>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      values,
      idempotencyKey,
    }: {
      values: RegisterShopFormValues;
      idempotencyKey: string;
    }) => {
      const payload = {
        ...values,
        addressPostalCode: values.addressPostalCode || undefined,
      };
      const res = await b2cApiClient.post<{ data: RegisterShopResult }>(
        '/api/v1/vendors/register',
        payload,
        {
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
        },
      );
      return res.data.data;
    },
    onSuccess: async (data) => {
      // 1. Update cache seketika agar Sidebar, Navbar, dan MobileMenu langsung berubah menjadi "Seller Center"
      queryClient.setQueryData<SellerOnboardingResponse>(sellerKeys.onboarding, {
        ...data.onboarding,
        shop: data.shop,
        checklist: [],
      });

      // 2. Refresh JWT cookie B2C agar tenant_permissions terbaru masuk ke sesi
      await onRefreshSession();

      // 3. Revalidasi dari server
      await queryClient.invalidateQueries({ queryKey: sellerKeys.onboarding });
    },
    onError: (err: any) => {
      const apiError = err?.response?.data?.error;
      // 409 VENDOR_ALREADY_REGISTERED: sinkronkan status toko secara otomatis agar tidak terjebak di form
      if (apiError?.code === 'VENDOR_ALREADY_REGISTERED' && apiError?.details?.onboarding) {
        queryClient.setQueryData<SellerOnboardingResponse>(sellerKeys.onboarding, (prev) => ({
          ...apiError.details.onboarding,
          shop: prev?.shop ?? null,
          checklist: [],
        }));
        queryClient.invalidateQueries({ queryKey: sellerKeys.onboarding });
      }
    },
  });
}
```

### 5.3 Error Handling Form Registrasi & Submit Ulang KYC

| HTTP Status | `error.code` | Penanganan UX di B2C Storefront |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Petakan pesan validasi per field ke React Hook Form (`setError`) dan arahkan fokus ke field error pertama |
| `400` | `KYC_DOCUMENT_REQUIRED` | Sorot komponen Dropzone KTP (*"Dokumen KTP wajib diunggah terlebih dahulu"*) |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Tampilkan banner segregasi portal (akun Admin/Staf Platform) |
| `409` | `VENDOR_ALREADY_REGISTERED` | Auto-sync `['seller', 'onboarding']` dari `error.details.onboarding` + tampilkan toast *"Akun ini sudah memiliki toko"* |
| `503` | `VENDOR_ROLE_SYNC_FAILED` | Tampilkan pesan retryable (*"Gagal mengaktifkan akses penjual, silakan klik Daftar lagi"* — backend sudah melakukan kompensasi penghapusan toko yatim; gunakan `ktpUrl` yang sudah terunggah tanpa upload ulang) |

Untuk kirim ulang berkas KYC saat `state === 'KYC_REJECTED'` atau `KYC_REQUIRED`, gunakan `POST /api/v1/vendors/me/verification` dengan payload JSON `{ ktpUrl: string, npwpUrl?: string }` (`SubmitVerificationDto`).

---

## 6. Layar Sukses Registrasi & SSO Handoff ke Seller Center

Setelah `POST /api/v1/vendors/register` mengembalikan `201 Created`, tampilkan komponen `<RegistrationSuccess />` dengan **hitung mundur 5 detik yang dapat dibatalkan** (*cancelable countdown*) dan aksesibilitas `aria-live="polite"`:

```tsx
import { useEffect, useState } from 'react';
import { useSellerCenterHandoff } from '../hooks/useSellerCenterHandoff';

export function RegistrationSuccess({
  shopName,
  onStayInStorefront,
}: {
  shopName: string;
  onStayInStorefront: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(5);
  const [cancelled, setCancelled] = useState(false);
  const handoff = useSellerCenterHandoff();

  useEffect(() => {
    if (cancelled) return;
    if (secondsLeft <= 0) {
      handoff.mutate({ target: 'seller-center', next: '/onboarding' });
      return;
    }
    const timer = window.setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [secondsLeft, cancelled, handoff]);

  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-slate-900">
      <h2 className="text-xl font-bold text-emerald-950">Toko {shopName} Berhasil Dibuat</h2>
      <p className="mt-2 text-sm text-emerald-900">
        Toko Anda aktif dengan tier Basic (limit penarikan Rp 5.000.000/bulan) sementara dokumen KTP
        sedang ditinjau oleh tim Admin Larisin.
      </p>

      <p aria-live="polite" className="mt-3 text-sm font-medium text-emerald-800">
        {cancelled
          ? 'Pengalihan otomatis dibatalkan.'
          : `Mengarahkan ke Seller Center dalam ${secondsLeft} detik...`}
      </p>

      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          disabled={handoff.isPending}
          onClick={() => handoff.mutate({ target: 'seller-center', next: '/onboarding' })}
          className="min-h-[44px] rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          {handoff.isPending ? 'Menyiapkan Sesi...' : 'Masuk ke Seller Center'}
        </button>
        <button
          type="button"
          onClick={() => {
            setCancelled(true);
            onStayInStorefront();
          }}
          className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
        >
          Tetap Belanja
        </button>
      </div>
    </section>
  );
}
```

### 6.1 Hook SSO Handoff (`POST /api/v1/auth/sso-handoff` → `/sso#token=...`)

Token sekali pakai (*one-time Redis token*) dikirim melalui **URL Hash Fragment (`#token=...`)** dan **bukan** query string agar tidak pernah tercatat di access log proxy, histori browser server-side, atau header `Referer`:

```ts
import { useMutation } from '@tanstack/react-query';
import { b2cApiClient } from '@larisin/api-client';

interface SsoHandoffPayload {
  target?: 'seller-center';
  next?: string;
}

interface SsoHandoffResponse {
  ssoToken: string;
  redirectUrl: string; // contoh: https://seller.larisin.com/sso#token=<opaque>&next=/onboarding
  expiresInSeconds: number;
}

export function useSellerCenterHandoff() {
  return useMutation({
    mutationFn: async (payload: SsoHandoffPayload = { target: 'seller-center', next: '/' }) => {
      const res = await b2cApiClient.post<{ data: SsoHandoffResponse }>(
        '/api/v1/auth/sso-handoff',
        payload,
      );
      return res.data.data;
    },
    onSuccess: (data) => {
      window.location.assign(data.redirectUrl);
    },
  });
}
```

Untuk detail sisi penerima tiket SSO di B2B (`POST /api/v1/auth/sso-verify`), lihat [Integrasi Workspace B2B Seller Center](./b2b-seller-center-workspace.md) dan [Panduan B2B SSO Handoff (User Module)](../../user-module/60-frontend-integration/b2b-sso-handoff.md).

---

## 7. Referensi Terkait

- [API Shops & Onboarding](../30-api-reference/shops-and-onboarding.md)
- [Panduan Upload Media & KYC](./vendor-media-and-kyc-upload-ux.md)
- [Integrasi Workspace B2B Seller Center](./b2b-seller-center-workspace.md)
- [Alur Pendaftaran & Onboarding Toko](../20-business-flows/shop-registration-and-onboarding.md)
- [ADR-0001: Hybrid Shop Tiers & Onboarding State Machine](../90-decisions/ADR-0001-hybrid-shop-tiers-and-onboarding-state-machine.md)
