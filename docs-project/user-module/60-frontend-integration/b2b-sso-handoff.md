---
title: Kontrak Integrasi Frontend SSO Handoff (B2C ke B2B)
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/client-app.ts
  - src/core/auth/portal-policy.ts
  - src/core/exceptions/error-codes.ts
---

# Kontrak Integrasi Frontend SSO Handoff (B2C ke B2B)

Dokumen ini mendefinisikan kontrak implementasi transisi sesi sekali klik (*Single Sign-On Handoff*) dari **Storefront B2C** (`b2c-storefront`) menuju **Seller Center B2B** (`b2b-portal`) menggunakan tiket sekali pakai berbasis Redis yang ditransportasikan melalui **URL Hash Fragment** (`#token=...&next=...`).

---

## 1. Alur End-to-End dan Kontrak Backend

```mermaid
sequenceDiagram
    autonumber
    actor Seller as "Penjual"
    participant B2C as "B2C Storefront (Next.js)"
    participant API as "AuthController (Monolith)"
    participant Redis as "Redis (sso:{token})"
    participant B2B as "B2B Host App (/sso)"

    Seller->>B2C: Klik tombol "Seller Center" / "Toko Saya"
    B2C->>API: POST /api/v1/auth/sso-handoff { target: "seller-center", next: "/" } (Cookie lrs_b2c_at)
    API->>API: Cek isPlatformAdminOrStaff -> tolak 403 SELLER_CENTER_NOT_ELIGIBLE jika Admin/Staf
    API->>Redis: SET sso:{token} = { userId, target } EX 60
    API-->>B2C: 200 OK { data: { ssoToken, redirectUrl: ".../sso#token=...&next=%2F" } }
    B2C->>B2B: window.location.assign(redirectUrl)
    Note over B2B: Token di URL Hash (#) tidak pernah dikirim ke server/Referer/Nginx log
    B2B->>B2B: Guard useRef (anti React StrictMode double-invoke) + replaceState('/sso')
    B2B->>API: POST /api/v1/auth/sso-verify { ssoToken } + Header x-client-app: b2b-portal
    API->>Redis: GET sso:{token} lalu DEL sso:{token}
    API-->>B2B: 200 OK + Set-Cookie lrs_b2b_at, lrs_b2b_rt, lrs_b2b_sid + { data: { user } }
    B2B->>Seller: Simpan state B2B & redirect ke SAFE_NEXT
```

### Aturan Penting Kontrak Backend

1. **Transport URL Hash Fragment**: Backend membentuk `redirectUrl` dengan pola `${SELLER_CENTER_URL || B2B_FRONTEND_URL || 'http://localhost:4000'}/sso#token=${token}&next=${encodeURIComponent(safeNext)}`. Rute penerima di B2B adalah **`/sso`** dan token **wajib** dibaca dari `window.location.hash` (bukan `searchParams.get('token')` pada `/auth/sso-callback`).
2. **Allowlist `next`**: Backend hanya mengizinkan nilai `next` dari daftar `['/', '/onboarding', '/settings/verification']`. Nilai lain otomatis jatuh kembali ke `'/'`. Frontend B2B wajib menerapkan allowlist yang identik (`SAFE_NEXT`) sebelum memanggil `navigate()`.
3. **Nama Field Request Body `sso-verify`**: Endpoint `POST /api/v1/auth/sso-verify` membaca **`{ ssoToken }`** (lihat `src/modules/auth/auth.controller.ts` baris 607). Mengirim `{ token }` tanpa key `ssoToken` akan menyebabkan `body.ssoToken` bernilai `undefined` dan ditolak `401 INVALID_TOKEN`.
4. **Header Isolasi Aplikasi**: Request `sso-verify` wajib membawa `withCredentials: true` dan header `x-client-app: b2b-portal` agar backend menerbitkan cookie `lrs_b2b_*` (`__Host-lrs_b2b_at`, `__Secure-lrs_b2b_rt`, `__Host-lrs_b2b_sid` di produksi) dan tidak menimpa sesi `lrs_b2c_*`.

> [!WARNING] Implementation Note
> Pada `src/modules/auth/auth.service.ts` (`ssoExchange`), backend saat ini mengeksekusi `redis.get('sso:' + token)` diikuti `redis.del('sso:' + token)` secara berurutan (belum menggunakan perintah atomik `GETDEL`). Selain itu, tiket yang tidak valid atau kedaluwarsa mengembalikan `401 Unauthorized` dengan `error.code = "INVALID_TOKEN"` (meskipun enum `SSO_TOKEN_INVALID` juga terdaftar di `error-codes.ts`). Oleh karena itu, halaman `/sso` **wajib** memiliki guard `useRef` terhadap pemanggilan ganda React 18+ StrictMode dan memetakan `INVALID_TOKEN` (serta `SSO_TOKEN_INVALID` untuk kompatibilitas masa depan) ke pesan UX yang jelas.

---

## 2. Komponen Pemicu di Storefront B2C (`useSellerCenterHandoff`)

Di Storefront B2C, tombol masuk ke Seller Center **tidak boleh ditampilkan** untuk akun Admin/Staf Platform (lihat [Strict Portal Segregation](./step-up-and-rbac-ui-patterns.md)). Jika tombol tetap terpicu, backend tetap memblokir dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.

```ts
// apps/storefront/src/features/seller-onboarding/hooks/useSellerCenterHandoff.ts
'use client';

import { useState } from 'react';
import { b2cApi } from '@larisin/api-client';
import { toast } from 'sonner';

export type AllowedSsoNext = '/' | '/onboarding' | '/settings/verification';

interface SsoHandoffResponse {
  success: true;
  statusCode: number;
  message: string;
  data: {
    ssoToken: string;
    redirectUrl: string;
  };
}

export function useSellerCenterHandoff() {
  const [isPending, setIsPending] = useState(false);

  const openSellerCenter = async (next: AllowedSsoNext = '/') => {
    if (isPending) return;
    setIsPending(true);

    try {
      const response = await b2cApi.post<SsoHandoffResponse>(
        '/api/v1/auth/sso-handoff',
        {
          target: 'seller-center',
          next,
        },
        {
          withCredentials: true,
          headers: {
            'x-client-app': 'b2c-storefront',
          },
        },
      );

      const redirectUrl = response.data?.data?.redirectUrl;
      if (!redirectUrl) {
        throw new Error('URL transisi Seller Center tidak tersedia.');
      }

      // Gunakan window.location.assign untuk perpindahan lintas origin/portal
      window.location.assign(redirectUrl);
    } catch (err: any) {
      const code = err?.response?.data?.error?.code;
      const message = err?.response?.data?.message;

      if (code === 'SELLER_CENTER_NOT_ELIGIBLE') {
        toast.error(
          message ||
            'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center. Gunakan akun terpisah untuk berjualan.',
        );
      } else {
        toast.error(message || 'Gagal menghubungkan ke Seller Center. Silakan coba lagi.');
      }
      setIsPending(false);
    }
  };

  return { openSellerCenter, isPending };
}
```

---

## 3. Halaman Penerima di Seller Center B2B (`/sso`)

Halaman `/sso` pada `b2b-workspace` (`apps/host-app/src/pages/SsoHandoffPage.tsx`) wajib mengimplementasikan lima langkah pengamanan berikut secara berurutan:

1. **React 18+ StrictMode Double-`useEffect` Guard (`useRef`)**: Pada mode development, React 18+ menjalankan `useEffect` dua kali. Tanpa `useRef(false)`, panggilan pertama menghabiskan tiket sekali pakai di Redis, lalu panggilan kedua gagal dengan `401 INVALID_TOKEN` dan melempar user ke layar error.
2. **Ekstraksi Hash Fragment**: Baca `window.location.hash.slice(1)` melalui `new URLSearchParams(...)` untuk mengambil `token` dan `next`.
3. **Scrubbing Riwayat Browser**: Panggil `window.history.replaceState(null, '', '/sso')` segera setelah token dibaca agar tiket tidak tertinggal di *address bar* maupun *browser history*.
4. **Penukaran Tiket dan Isolasi Sesi**: Bersihkan state autentikasi lama (`clearAuth()`) agar tidak ada kebocoran akun sebelumnya, lalu kirim `POST /api/v1/auth/sso-verify` dengan `{ ssoToken: token }`, `withCredentials: true`, dan header `x-client-app: b2b-portal`.
5. **Validasi `SAFE_NEXT`**: Pastikan tujuan redirect termasuk dalam `SAFE_NEXT` untuk mencegah *Open Redirect*.

```tsx
// apps/host-app/src/pages/SsoHandoffPage.tsx
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { b2bApi } from '@larisin-b2b/shared-api';
import { useAuthStore } from '@larisin-b2b/shared-auth';
import { toAuthUser } from '../auth/toAuthUser';

const SAFE_NEXT = ['/', '/onboarding', '/settings/verification'] as const;

type SsoErrorState = {
  code: 'MISSING_TOKEN' | 'INVALID_TOKEN' | 'SELLER_CENTER_NOT_ELIGIBLE' | 'UNKNOWN';
  title: string;
  description: string;
};

export function SsoHandoffPage() {
  const navigate = useNavigate();
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const setAuth = useAuthStore((s) => s.setAuth);

  // Guard wajib agar React 18+ StrictMode tidak menukar tiket sekali pakai dua kali
  const hasConsumedTicketRef = useRef(false);
  const [errorState, setErrorState] = useState<SsoErrorState | null>(null);

  useEffect(() => {
    if (hasConsumedTicketRef.current) return;
    hasConsumedTicketRef.current = true;

    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const ssoToken = hashParams.get('token');
    const rawNext = hashParams.get('next') ?? '/';
    const safeNext = (SAFE_NEXT as readonly string[]).includes(rawNext) ? rawNext : '/';

    // Hapus fragment #token=... dari address bar & browser history seketika
    window.history.replaceState(null, '', '/sso');

    if (!ssoToken) {
      setErrorState({
        code: 'MISSING_TOKEN',
        title: 'Tautan Seller Center Tidak Lengkap',
        description:
          'Tiket akses tidak ditemukan. Kembali ke Marketplace lalu klik menu "Seller Center" lagi.',
      });
      return;
    }

    const exchangeTicket = async () => {
      try {
        // Jangan pernah mewarisi identitas sesi B2B yang mungkin tersisa di store lokal
        clearAuth();

        const res = await b2bApi.post(
          '/api/v1/auth/sso-verify',
          { ssoToken },
          {
            withCredentials: true,
            headers: {
              'x-client-app': 'b2b-portal',
            },
          },
        );

        const verifiedUser = res.data?.data?.user;
        if (!verifiedUser) {
          throw new Error('Payload profil pengguna dari sso-verify kosong.');
        }

        setAuth(toAuthUser(verifiedUser));
        navigate(safeNext, { replace: true });
      } catch (err: any) {
        const code = err?.response?.data?.error?.code;
        const message = err?.response?.data?.message;

        if (code === 'SELLER_CENTER_NOT_ELIGIBLE') {
          setErrorState({
            code: 'SELLER_CENTER_NOT_ELIGIBLE',
            title: 'Akses Seller Center Dibatasi',
            description:
              message ||
              'Akun Admin/Staf Platform tidak diperbolehkan mengelola toko di Seller Center. Gunakan akun terpisah untuk berjualan.',
          });
          return;
        }

        if (code === 'INVALID_TOKEN' || code === 'SSO_TOKEN_INVALID') {
          setErrorState({
            code: 'INVALID_TOKEN',
            title: 'Tautan SSO Kedaluwarsa atau Sudah Digunakan',
            description:
              'Tiket akses hanya berlaku 60 detik dan sekali pakai. Kembali ke Marketplace lalu klik "Seller Center" lagi, atau masuk secara manual.',
          });
          return;
        }

        setErrorState({
          code: 'UNKNOWN',
          title: 'Gagal Menghubungkan ke Seller Center',
          description: message || 'Terjadi kendala saat memverifikasi sesi Anda. Silakan coba lagi.',
        });
      }
    };

    void exchangeTicket();
  }, [clearAuth, navigate, setAuth]);

  if (errorState) {
    const storefrontUrl =
      import.meta.env.VITE_STOREFRONT_URL ||
      process.env.NEXT_PUBLIC_STOREFRONT_URL ||
      'http://localhost:3000';

    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <h1 className="text-xl font-bold text-slate-900">{errorState.title}</h1>
        <p className="mt-2 text-sm text-slate-600">{errorState.description}</p>

        <div className="mt-6 flex w-full flex-col gap-3">
          <a
            href={`${storefrontUrl}/account/vendor`}
            className="inline-flex min-h-12 items-center justify-center rounded-xl bg-blue-600 px-4 py-3 font-semibold text-white"
          >
            Kembali ke Marketplace
          </a>

          {errorState.code !== 'SELLER_CENTER_NOT_ELIGIBLE' && (
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true })}
              className="min-h-12 rounded-xl border border-slate-300 px-4 py-3 font-semibold text-slate-700"
            >
              Masuk Manual di Portal B2B
            </button>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <p role="status" aria-live="polite" className="text-sm font-medium text-slate-700">
        Menghubungkan sesi Anda ke Seller Center...
      </p>
    </main>
  );
}
```

---

## 4. Matriks Penanganan Error SSO di Frontend

| `error.code` | HTTP Status | Sumber Endpoint | Tindakan UI yang Wajib Dilakukan |
|---|:---:|---|---|
| `SELLER_CENTER_NOT_ELIGIBLE` | `403` | `sso-handoff` / `sso-verify` | Tampilkan pesan kebijakan *Strict Portal Segregation*; sembunyikan CTA "Masuk Manual" ke Seller Center dan arahkan kembali ke Marketplace atau Admin Panel. |
| `INVALID_TOKEN` | `401` | `sso-verify` | Tampilkan pesan tiket kedaluwarsa (> 60s) atau sudah terpakai; sediakan CTA **"Kembali ke Marketplace"** dan **"Masuk Manual"**. |
| `UNAUTHORIZED` | `401` | `sso-handoff` / `sso-verify` | Sesi B2C tidak aktif atau akun dinonaktifkan; bersihkan sesi lokal dan arahkan ke `/login`. |
| `RATE_LIMIT_EXCEEDED` | `429` | `sso-handoff` | Hentikan retry otomatis (`retryable = false`) dan tampilkan pesan tunggu sesuai `Retry-After`. |

---

## Dokumen Terkait

- [Alur Bisnis SSO B2C ke B2B](../20-business-flows/sso-b2c-to-b2b.md)
- [ADR-0007: Mekanisme Tiket Sekali Pakai SSO](../90-decisions/ADR-0007-sso-ticket-handoff.md)
- [Step-Up OTP dan Pola RBAC UI](./step-up-and-rbac-ui-patterns.md)
- [Siklus Hidup Token dan Refresh Queue](./token-lifecycle-and-refresh-queue.md)
