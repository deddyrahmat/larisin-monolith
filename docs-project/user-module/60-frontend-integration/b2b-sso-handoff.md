---
title: Kontrak Integrasi Frontend SSO Handoff (B2C ke B2B)
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-12-07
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
    API->>Redis: SET sso:{token} = { userId, target, sourceSessionJti, sessionGroupId } EX 60
    API-->>B2C: 200 OK { data: { ssoToken, redirectUrl: ".../sso#token=...&next=%2F" } }
    B2C->>B2B: window.location.assign(redirectUrl)
    Note over B2B: Token di URL Hash (#) tidak pernah dikirim ke server/Referer/Nginx log
    B2B->>B2B: Module-scoped single-flight + reject query token + replaceState('/sso')
    B2B->>API: POST /api/v1/auth/sso-verify { ssoToken } (cookie target dipaksa server ke b2b-portal)
    API->>Redis: Lua GET + DEL atomik untuk sso:{token}
    API-->>B2B: 200 OK + Set-Cookie lrs_b2b_at, lrs_b2b_rt, lrs_b2b_sid + { data: { user } }
    B2B->>Seller: Simpan state B2B & redirect ke SAFE_NEXT
```

### Aturan Penting Kontrak Backend

1. **Transport URL Hash Fragment**: Backend membentuk `redirectUrl` dengan pola `${SELLER_CENTER_URL || B2B_FRONTEND_URL || 'http://localhost:4000'}/sso#token=${token}&next=${encodeURIComponent(safeNext)}`. Rute penerima di B2B adalah **`/sso`** dan token **wajib** dibaca dari `window.location.hash` (bukan `searchParams.get('token')` pada `/auth/sso-callback`).
2. **Allowlist `next`**: Backend hanya mengizinkan nilai `next` dari daftar `['/', '/onboarding', '/settings/verification']`. Nilai lain otomatis jatuh kembali ke `'/'`. Frontend B2B wajib menerapkan allowlist yang identik (`SAFE_NEXT`) sebelum memanggil `navigate()`.
3. **Nama Field Request Body `sso-verify`**: Endpoint `POST /api/v1/auth/sso-verify` membaca **`{ ssoToken }`**. Mengirim `{ token }` tanpa key `ssoToken` akan menyebabkan `body.ssoToken` bernilai `undefined` dan ditolak.
4. **Isolasi Aplikasi**: Request harus menyertakan kredensial browser (`withCredentials: true`) agar cookie sesi HttpOnly dapat diterbitkan. Controller `ssoVerify()` memaksa `app = 'b2b-portal'`; header `x-client-app` boleh dikirim oleh API client untuk konsistensi, tetapi bukan penentu target cookie.

Tiket dikonsumsi secara atomik menggunakan skrip Lua Redis. Tiket tidak valid, kedaluwarsa, rusak, atau sudah digunakan menghasilkan `401 SSO_TOKEN_INVALID`. Halaman `/sso` memakai module-scoped single-flight promise untuk idempotensi React StrictMode; keamanan single-use tetap ditegakkan oleh backend.

---

## 2. Komponen Pemicu di Storefront B2C (`useSellerCenterHandoff`)

Di Storefront B2C, tombol masuk ke Seller Center **tidak boleh ditampilkan** untuk akun Admin/Staf Platform (lihat [Strict Portal Segregation](./step-up-and-rbac-ui-patterns.md)). Jika tombol tetap terpicu, backend tetap memblokir dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.

```ts
// apps/storefront/src/features/seller-onboarding/hooks/useSellerCenterHandoff.ts
const allowedNext = new Set(['/', '/onboarding', '/settings/verification']);
const safeNext = allowedNext.has(next) ? next : '/';
const response = await authService.ssoHandoff({ target: 'seller-center', next: safeNext });
const redirectUrl = response.data?.redirectUrl;
if (!redirectUrl) throw new Error('URL tujuan Seller Center tidak diterima.');

const expectedOrigin = new URL(
  process.env.NEXT_PUBLIC_VENDOR_PORTAL_URL || 'http://localhost:4000',
).origin;
const target = new URL(redirectUrl);
if (target.origin !== expectedOrigin || target.pathname !== '/sso') {
  throw new Error('URL tujuan Seller Center tidak valid.');
}
window.location.assign(target.toString());
```

`authService.ssoHandoff()` memakai API client B2C dan kredensial browser. Validasi origin serta path `/sso` mencegah response salah konfigurasi atau redirect ke origin yang tidak dipercaya sebelum navigasi lintas portal.

---

## 3. Halaman Penerima di Seller Center B2B (`/sso`)

`SsoHandoffPage.tsx` mengimplementasikan perlindungan berikut:

1. Memakai module-scoped `activeHandoffSession` agar React StrictMode berbagi satu promise untuk tiket yang sama.
2. Membaca `token` dan `next` dari URL fragment, segera membersihkan URL dengan `history.replaceState`, serta menolak token yang dikirim lewat query (`?token=`).
3. Membatasi redirect ke `SAFE_NEXT`, membersihkan auth store sebelum exchange, lalu memanggil `authApi.ssoVerify(token)`.
4. Memvalidasi payload profil, menolak akun platform, dan memanggil `hydrateB2BSessionContext()` untuk memuat konteks toko melalui `GET /api/v1/vendors/me/context` (dengan fallback onboarding yang tersedia).
5. Memetakan `SSO_TOKEN_INVALID` menjadi pesan tiket kedaluwarsa/sudah dipakai; backend Lua tetap menjadi kontrol konsumsi atomik.

```ts
type Session = { user: unknown; activeShopContext: Record<string, unknown> | null };
declare function exchangeAndHydrate(token: string): Promise<Session>;

let activeHandoffSession: {
  token: string;
  next: string;
  promise: Promise<Session>;
} | null = null;

function resolveSsoParams() {
  if (activeHandoffSession) {
    return {
      token: activeHandoffSession.token,
      next: activeHandoffSession.next,
      hasQueryToken: false,
    };
  }

  const query = new URLSearchParams(window.location.search);
  if (query.has('token')) {
    window.history.replaceState(null, '', '/sso');
    return { token: null, next: '/', hasQueryToken: true };
  }

  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const token = fragment.get('token');
  const next = fragment.get('next') || '/';
  if (token) window.history.replaceState(null, '', '/sso');
  return { token, next, hasQueryToken: false };
}

const params = resolveSsoParams();
if (params.token && activeHandoffSession?.token !== params.token) {
  activeHandoffSession = {
    token: params.token,
    next: params.next,
    promise: exchangeAndHydrate(params.token),
  };
}
```

Komponen aktual juga menangani user yang sudah memiliki sesi, memvalidasi `next`, dan membersihkan single-flight state setelah exchange selesai/gagal.

---

## 4. Matriks Penanganan Error SSO di Frontend

| `error.code` | HTTP Status | Sumber Endpoint | Tindakan UI yang Wajib Dilakukan |
|---|:---:|---|---|
| `SELLER_CENTER_NOT_ELIGIBLE` | `403` | `sso-handoff` / `sso-verify` | Tampilkan pesan kebijakan *Strict Portal Segregation*; sembunyikan CTA "Masuk Manual" ke Seller Center dan arahkan kembali ke Marketplace atau Admin Panel. |
| `SSO_TOKEN_INVALID` | `401` | `sso-verify` | Tampilkan pesan tiket kedaluwarsa (> 60s) atau sudah terpakai; sediakan CTA **"Kembali ke Marketplace"** dan **"Masuk Manual"**. |
| `UNAUTHORIZED` | `401` | `sso-handoff` / `sso-verify` | Sesi B2C tidak aktif atau akun dinonaktifkan; bersihkan sesi lokal dan arahkan ke `/login`. |
| `RATE_LIMIT_EXCEEDED` | `429` | `sso-handoff` | Hentikan retry otomatis (`retryable = false`) dan tampilkan pesan tunggu sesuai `Retry-After`. |

---

## Dokumen Terkait

- [Alur Bisnis SSO B2C ke B2B](../20-business-flows/sso-b2c-to-b2b.md)
- [ADR-0007: Mekanisme Tiket Sekali Pakai SSO](../90-decisions/ADR-0007-sso-ticket-handoff.md)
- [Step-Up OTP dan Pola RBAC UI](./step-up-and-rbac-ui-patterns.md)
- [Siklus Hidup Token dan Refresh Queue](./token-lifecycle-and-refresh-queue.md)
