---
title: Siklus Hidup Token, Single-Flight Refresh Queue, Edge Middleware, dan Cross-Tab Sync
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/service/token.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/client-app.ts
  - src/core/exceptions/error-codes.ts
---

# Siklus Hidup Token, Single-Flight Refresh Queue, Edge Middleware, dan Cross-Tab Sync

Dokumen ini menjelaskan cara mengelola siklus hidup sesi autentikasi di aplikasi web Larisin (Storefront B2C berbasis Next.js 16 dan Portal B2B berbasis React/Rspack) agar selaras dengan arsitektur **3-Cookie Model**, **Refresh Token Rotation (RTR)**, **Zero-401 Session Probe**, dan **Service Worker Bypass**.

---

## 1. Model 3-Cookie Terisolasi (`_at`, `_rt`, `_sid`)

Backend `AuthCookieService` (`src/modules/auth/session/auth-cookie.service.ts`) menerbitkan tiga cookie HttpOnly untuk setiap aplikasi agar sesi Storefront B2C (`b2c-storefront`) dan Portal B2B (`b2b-portal`) tidak pernah saling menimpa (*zero cookie collision*):

| Peran Cookie | Nama di Development | Nama di Production (`NODE_ENV=production`) | Path | TTL (`maxAge`) | Fungsi Utama |
|---|---|---|---|---|---|
| Access Token (`_at`) | `lrs_b2c_at` / `lrs_b2b_at` | `__Host-lrs_b2c_at` / `__Host-lrs_b2b_at` | `/` | 15 menit (`900s`) | JWT HS256 berumur pendek untuk otorisasi setiap request API. |
| Refresh Token (`_rt`) | `lrs_b2c_rt` / `lrs_b2b_rt` | `__Secure-lrs_b2c_rt` / `__Secure-lrs_b2b_rt` | `/api/v1/auth` | 30 hari | JWT HS256 dengan `jti` untuk rotasi sesi di `/api/v1/auth/refresh` & `/api/v1/auth/session`. Tidak pernah ikut terkirim pada request katalog/gambar. |
| Session Hint (`_sid`) | `lrs_b2c_sid` / `lrs_b2b_sid` | `__Host-lrs_b2c_sid` / `__Host-lrs_b2b_sid` | `/` | 30 hari | Penanda buram bernilai `'1'` di `Path=/` agar Next.js Edge Middleware tahu pengguna memiliki sesi yang masih bisa di-refresh meskipun `_at` (15m) baru saja habis. |

Semua cookie menggunakan atribut `httpOnly: true`, `sameSite: 'lax'`, dan `secure: isProd`. Karena `httpOnly: true`, JavaScript di browser **tidak boleh** membaca atau menghapus token melalui `document.cookie`.

---

## 2. Zero-401 Session Probe (`GET /api/v1/auth/session`)

### Mengapa Tidak Menggunakan `GET /api/v1/auth/me` Saat Boot Halaman

Memanggil `GET /api/v1/auth/me` saat aplikasi baru terbuka untuk pengunjung anonim (tamu) akan selalu menghasilkan error `401 Unauthorized` merah di DevTools Console dan menurunkan skor Lighthouse Best Practices.

### Cara Kerja `GET /api/v1/auth/session`

Endpoint `GET /api/v1/auth/session` menggunakan `OptionalJwtAuthGuard` dan **selalu mengembalikan `200 OK`** dengan header `Cache-Control: no-store, no-cache, must-revalidate, private` dan `Vary: Cookie`:

1. Jika cookie `_at` masih valid → mengembalikan `{ authenticated: true, user }` dan memastikan cookie `_sid` terpasang.
2. Jika `_at` sudah kedaluwarsa tetapi cookie `_rt` ada → backend **langsung melakukan rotasi refresh token secara transparan**, menulis cookie `_at`, `_rt`, `_sid` baru, lalu mengembalikan `{ authenticated: true, user }`.
3. Jika pengguna adalah tamu (tidak punya `_at` maupun `_rt`) → backend langsung mengembalikan `{ authenticated: false, user: null }` dengan **0 query DB dan 0 error 401**.

```ts
// apps/storefront/src/services/authService.ts
import { b2cApi } from '@larisin/api-client';
import type { SessionUser } from '@/store/authStore';

export interface SessionProbeResult {
  authenticated: boolean;
  user: SessionUser | null;
}

export async function probeSession(): Promise<SessionProbeResult> {
  const res = await b2cApi.get<{ data: SessionProbeResult }>('/api/v1/auth/session', {
    withCredentials: true,
    headers: { 'x-client-app': 'b2c-storefront' },
  });
  return res.data?.data ?? { authenticated: false, user: null };
}
```

---

## 3. Single-Flight Silent Refresh Mutex (Axios Interceptor)

### Masalah: Refresh Storm dan False Reuse Detection

Ketika sebuah halaman memuat 5 komponen paralel dan Access Token 15 menit baru saja kedaluwarsa, kelima request menerima `401` secara bersamaan. Jika tiap request memanggil `POST /api/v1/auth/refresh` sendiri-sendiri:

- Request #1 merotasi `jti_lama` → `jti_baru_1`.
- Request #2..#5 masih membawa `jti_lama`. Walaupun backend menyediakan *grace window* 30 detik (`auth:session:rotated:{userId}:{oldJti}`), mengirim 5 refresh paralel tetap boros, memicu balapan cookie, dan berisiko memicu pencabutan seluruh sesi jika keterlambatan melewati 30 detik.

### Solusi: Single-Flight Promise Queue

Hanya **satu** pemanggilan `POST /api/v1/auth/refresh` yang boleh berjalan dalam satu waktu. Request `401` lain menunggu *promise* yang sama lalu mengulang (*retry*) request aslinya setelah cookie baru tertulis.

```ts
// packages/api-client/src/createApiClient.ts
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';

type ClientAppId = 'b2c-storefront' | 'b2b-portal';

interface RetryableConfig extends InternalAxiosRequestConfig {
  _retry?: boolean;
}

// Endpoint auth yang TIDAK BOLEH memicu silent refresh saat 401 (mencegah infinite loop)
const AUTH_REFRESH_BYPASS_PATTERN =
  /\/auth\/(login|register|verify-otp|login-otp|resend-otp|forgot-password|reset-password|refresh|sso-verify|session)/;

export function createLarisinApiClient(baseURL: string, clientApp: ClientAppId) {
  const api = axios.create({
    baseURL,
    withCredentials: true,
    timeout: 15_000,
  });

  // Single-flight mutex: seluruh 401 paralel berbagi satu promise refresh
  let inflightRefreshPromise: Promise<void> | null = null;

  const runSingleFlightRefresh = (): Promise<void> => {
    if (!inflightRefreshPromise) {
      inflightRefreshPromise = axios
        .post(
          `${baseURL}/api/v1/auth/refresh`,
          {},
          {
            withCredentials: true,
            headers: {
              'x-client-app': clientApp,
              'x-request-id': crypto.randomUUID(),
            },
          },
        )
        .then(() => {
          // Beritahu tab lain bahwa token telah dirotasi
          if (typeof BroadcastChannel !== 'undefined') {
            const bc = new BroadcastChannel('larisin-auth');
            bc.postMessage({ type: 'SESSION_REFRESHED', clientApp });
            bc.close();
          }
        })
        .finally(() => {
          inflightRefreshPromise = null;
        });
    }
    return inflightRefreshPromise;
  };

  api.interceptors.request.use((config) => {
    config.headers['x-client-app'] = clientApp;
    config.headers['x-request-id'] = crypto.randomUUID();
    return config;
  });

  api.interceptors.response.use(
    (response) => response,
    async (error: AxiosError<{ error?: { code?: string }; message?: string }>) => {
      const originalRequest = error.config as RetryableConfig | undefined;
      const status = error.response?.status;

      // 429 Too Many Requests: tandai non-retryable agar TanStack Query tidak retry storm
      if (status === 429) {
        const retryAfterHeader = error.response?.headers?.['retry-after'];
        const retryAfterSeconds = Number(retryAfterHeader) || 60;
        return Promise.reject(
          Object.assign(error, { retryable: false, retryAfterSeconds }),
        );
      }

      if (
        status !== 401 ||
        !originalRequest ||
        originalRequest._retry ||
        AUTH_REFRESH_BYPASS_PATTERN.test(originalRequest.url ?? '')
      ) {
        return Promise.reject(error);
      }

      originalRequest._retry = true;

      try {
        await runSingleFlightRefresh();
        return api(originalRequest);
      } catch (refreshError) {
        // Separation of Concerns: jangan hardcode window.location.href di dalam package!
        // Emit custom event agar aplikasi (B2C / B2B) yang menentukan pembersihan state & redirect.
        if (typeof window !== 'undefined') {
          const eventName =
            clientApp === 'b2b-portal' ? 'B2B_LOGOUT' : 'larisin:session-expired';
          window.dispatchEvent(new CustomEvent(eventName, { detail: { clientApp } }));
        }
        return Promise.reject(refreshError);
      }
    },
  );

  return api;
}
```

### Alur Kerja Single-Flight Mutex

```mermaid
sequenceDiagram
    autonumber
    participant ReqA as "Request A (GET /cart)"
    participant ReqB as "Request B (GET /wishlist/ids)"
    participant Mutex as "Axios Refresh Mutex"
    participant API as "POST /api/v1/auth/refresh"

    par Dua request dikirim saat _at kedaluwarsa
        ReqA->>Mutex: 401 Unauthorized
        ReqB->>Mutex: 401 Unauthorized
    end

    Mutex->>API: 1x POST /api/v1/auth/refresh (Cookie _rt terkirim)
    Note over Mutex,ReqB: ReqB ikut await inflightRefreshPromise yang sama
    API-->>Mutex: 200 OK + Set-Cookie (_at baru, _rt baru, _sid)

    par Kedua request diulang dengan cookie _at baru
        Mutex->>ReqA: Retry GET /cart -> 200 OK
        Mutex->>ReqB: Retry GET /wishlist/ids -> 200 OK
    end
```

---

## 4. Next.js 16 Edge Middleware dan Pencegahan Segment-Cache Poisoning

### Masalah: Prefetch Redirect Meracuni Router Cache

Pada Next.js App Router (Next.js 16), komponen `<Link href="/account">` otomatis menembakkan request *prefetch* (`RSC: 1`, `Next-Router-Prefetch: 1`) saat tautan terlihat di layar. Jika pengunjung belum login lalu Edge Middleware membalas request *prefetch* tersebut dengan `307 Redirect` ke `/login`, Next.js dapat menyimpan hasil redirect tersebut di *client router cache* (*segment-cache poisoning*). Akibatnya, sesaat setelah pengguna selesai login, mengklik `/account` masih bisa melempar kembali ke `/login`.

### Solusi Standar Larisin (2 Lapis)

1. **Edge Middleware (`src/middleware.ts`)**:
   - Anggap pengguna memiliki sesi potensial jika **salah satu** cookie `_at` **ATAU** `_sid` ada (`lrs_b2c_at`, `__Host-lrs_b2c_at`, `lrs_b2c_sid`, `__Host-lrs_b2c_sid`). Dengan adanya `_sid` (TTL 30 hari di `Path=/`), pengguna yang baru kembali setelah 20 menit (`_at` habis, `_rt` masih hidup) **tidak langsung ditendang ke `/login`** oleh Edge Middleware; halaman tetap dimuat dan klien melakukan silent refresh otomatis.
   - Jika tidak ada cookie sesi dan request merupakan **prefetch RSC**, kembalikan **`HTTP 204 No Content`** dengan header `Cache-Control: no-store` (bukan `307 Redirect`).
2. **Komponen `<ProtectedLink prefetch={false}>`**:
   - Seluruh tautan menuju rute privat (`/account/*`, `/checkout`, `/cart`) wajib menggunakan `<ProtectedLink>` yang secara eksplisit menonaktifkan prefetch (`prefetch={false}`).

```ts
// apps/storefront/src/middleware.ts
import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED_PREFIXES = ['/account', '/checkout', '/chat'];

function hasB2cSessionCookie(req: NextRequest): boolean {
  return Boolean(
    req.cookies.get('__Host-lrs_b2c_at')?.value ||
      req.cookies.get('lrs_b2c_at')?.value ||
      req.cookies.get('__Host-lrs_b2c_sid')?.value ||
      req.cookies.get('lrs_b2c_sid')?.value,
  );
}

function isPrefetchRequest(req: NextRequest): boolean {
  return (
    req.headers.get('next-router-prefetch') === '1' ||
    req.headers.get('purpose') === 'prefetch' ||
    req.headers.get('sec-purpose') === 'prefetch'
  );
}

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );

  if (!isProtected) {
    return NextResponse.next();
  }

  if (!hasB2cSessionCookie(req)) {
    // Cegah segment-cache poisoning pada Next.js 16 Router Cache
    if (isPrefetchRequest(req)) {
      return new NextResponse(null, {
        status: 204,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Vary: 'Cookie, RSC, Next-Router-Prefetch',
        },
      });
    }

    const loginUrl = new URL('/login', req.url);
    loginUrl.searchParams.set('next', `${pathname}${search}`);
    const redirectRes = NextResponse.redirect(loginUrl);
    redirectRes.headers.set('Cache-Control', 'no-store');
    return redirectRes;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/account/:path*', '/checkout/:path*', '/chat/:path*'],
};
```

```tsx
// apps/storefront/src/components/navigation/ProtectedLink.tsx
'use client';

import Link, { type LinkProps } from 'next/link';
import React from 'react';

type ProtectedLinkProps = Omit<LinkProps, 'prefetch'> &
  React.AnchorHTMLAttributes<HTMLAnchorElement>;

export function ProtectedLink({ children, ...props }: ProtectedLinkProps) {
  // Selalu prefetch={false} untuk rute terautentikasi agar bebas segment-cache poisoning
  return (
    <Link {...props} prefetch={false}>
      {children}
    </Link>
  );
}
```

---

## 5. Service Worker Strict Network-Only Bypass

Service Worker PWA (`apps/storefront/public/sw.js`) **dilarang keras** men-cache respons API maupun rute halaman yang bergantung pada cookie sesi atau payload React Server Components (`?_rsc=`). Kegagalan bypass akan menyebabkan data profil/keranjang pengguna A muncul pada sesi pengguna B.

```js
// apps/storefront/public/sw.js
const NETWORK_ONLY_PREFIXES = [
  '/api/',
  '/account',
  '/cart',
  '/checkout',
  '/chat',
  '/login',
];

function shouldBypassServiceWorker(request) {
  const url = new URL(request.url);

  // Semua mutasi HTTP dan payload RSC Next.js wajib langsung ke jaringan
  if (request.method !== 'GET') return true;
  if (url.searchParams.has('_rsc')) return true;

  return NETWORK_ONLY_PREFIXES.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(prefix),
  );
}

self.addEventListener('fetch', (event) => {
  if (shouldBypassServiceWorker(event.request)) {
    // Strict network-only bypass: jangan pernah panggil caches.match atau caches.put
    return;
  }
  // Lanjutkan strategi cache hanya untuk aset statis publik (_next/static, ikon, font)
});
```

---

## 6. Cross-Tab Synchronization (`BroadcastChannel('larisin-auth')`)

Pengguna sering membuka banyak tab Storefront secara bersamaan. Ketika pengguna logout atau berpindah akun di Tab A, Tab B harus segera menyelaraskan state agar tidak menampilkan data akun lama.

```tsx
// apps/storefront/src/components/auth/SessionGuardian.tsx
'use client';

import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { probeSession } from '@/services/authService';
import { toast } from 'sonner';

const REVALIDATE_THROTTLE_MS = 30_000;

export function SessionGuardian() {
  const queryClient = useQueryClient();
  const lastCheckRef = useRef<number>(0);

  useEffect(() => {
    const syncSession = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastCheckRef.current < REVALIDATE_THROTTLE_MS) return;
      lastCheckRef.current = now;

      try {
        const result = await probeSession();
        const currentUser = useAuthStore.getState().user;

        if (!result.authenticated || !result.user) {
          if (currentUser) {
            useAuthStore.getState().resetSession();
            queryClient.clear();
          }
          return;
        }

        // Deteksi pergantian akun lintas tab
        if (currentUser && currentUser.id !== result.user.id) {
          useAuthStore.getState().resetSession();
          queryClient.clear();
          useAuthStore.getState().setSession(result.user);
          toast.info(`Sesi akun berubah. Data kini ditampilkan untuk ${result.user.email}.`);
          return;
        }

        useAuthStore.getState().setSession(result.user);
      } catch {
        // Jangan langsung logout pada network glitch sementara
      }
    };

    // 1. Verifikasi senyap saat mount pertama (Zero-401 karena memakai GET /auth/session)
    void syncSession(true);

    // 2. Revalidasi ter-throttle saat tab kembali aktif
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void syncSession(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // 3. Sinkronisasi instan lintas tab via BroadcastChannel
    const channel =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('larisin-auth') : null;
    if (channel) {
      channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === 'LOGOUT') {
          useAuthStore.getState().resetSession();
          queryClient.clear();
        } else if (event.data?.type === 'LOGIN' || event.data?.type === 'SESSION_REFRESHED') {
          void syncSession(true);
        }
      };
    }

    // 4. Tangkap event session-expired dari Axios Single-Flight Interceptor
    const handleSessionExpired = () => {
      useAuthStore.getState().resetSession();
      queryClient.clear();
    };
    window.addEventListener('larisin:session-expired', handleSessionExpired);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('larisin:session-expired', handleSessionExpired);
      channel?.close();
    };
  }, [queryClient]);

  return null;
}
```

---

## Dokumen Terkait

- [Alur Manajemen Sesi, Refresh Token Rotation, dan Logout](../20-business-flows/session-token-refresh-logout.md)
- [Kontrak Optimistic Auth State dan Cart Sync](./optimistic-auth-and-cart-sync.md)
- [Kontrak Integrasi SSO Handoff B2C ke B2B](./b2b-sso-handoff.md)
- [ADR-0001: Strategi Signing JWT dan Refresh Token Rotation](../90-decisions/ADR-0001-rs256-access-token-hs256-refresh-token.md)
