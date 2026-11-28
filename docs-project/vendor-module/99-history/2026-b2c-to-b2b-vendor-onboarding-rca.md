---
title: "Histori 2026-10-03: Forensik RCA Insiden Onboarding Vendor B2C ke B2B (RC-01..14 & S-01..12)"
module: vendor-module
doc_type: history
status: archived
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/presenter/shop.presenter.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/modules/vendor/service/vendor-role.reconciler.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/dto/register-shop.dto.ts
  - src/modules/auth/session/auth-cookie.service.ts
---

# Histori 2026-10-03: Forensik RCA Insiden Onboarding Vendor B2C ke B2B (`RC-01..14` & `S-01..12`)

> **Tanggal Insiden**: 3 Oktober 2026 (14:09–14:40 WIB) | **Severity**: P0 Critical (Data Ownership & Security)  
> **Sumber Arsip Legacy**: `docs/fix-plans/fix-vendor-flow/00..07`  
> **Living Documentation Terkait**: [B2C Seller Onboarding UX](../60-frontend-integration/b2c-seller-onboarding-ux.md), [B2B Seller Center Workspace](../60-frontend-integration/b2b-seller-center-workspace.md), [ADR-0001](../90-decisions/ADR-0001-hybrid-shop-tiers-and-onboarding-state-machine.md)

---

## 1. Kronologi & Bukti Forensik Database

Pada **2026-10-03**, QA melaporkan dua bug yang awalnya terlihat terpisah:

1. **Bug 1 (Progres Vendor Hilang)**: Setelah mendaftar toko `rumah.com` dari akun `suci_testing@gmail.com` lalu logout dan login ulang, progres toko `ACTIVE_BASIC` "hilang" dan akun kembali tampil sebagai Customer biasa.
2. **Bug 2 (Sidebar Tidak Update)**: Sesaat setelah pendaftaran selesai, tombol *"Seller Center"* di sidebar akun B2C tidak muncul dan harus refresh manual.

Hasil *read-only forensic query* pada pukul **14:40 WIB** membuktikan bahwa **data tidak pernah hilang**, melainkan sejak awal tercipta pada akun yang salah akibat **tabrakan cookie antar-aplikasi di host `localhost`**:

- `larisin_users.users`: `suci_testing@gmail.com` (`cmurxzosc0000f0jhga4jol06`) **hanya** memiliki role `Customer`.
- `larisin_vendors.shops`: **0 toko** dengan `userId = cmurxzosc0000f0jhga4jol06`.
- Toko terbaru **`rumah.com`** (`cmus1xbyw00005sjhhqf4rzwh`, dibuat 14:09 WIB, `ACTIVE_BASIC`/`UNVERIFIED`) tersimpan dengan **`userId = usr_admin_001` (`admin@larisin.com`)**, dan role `Vendor Owner` untuk tenant tersebut otomatis diberikan ke akun admin!
- Kolom `bankCode`, `bankAccountNumber`, dan `bankAccountName` pada toko `rumah.com` ternyata kosong (bug *data-loss* pemetaan DTO terpisah).

```mermaid
sequenceDiagram
    autonumber
    actor QA as Tester
    participant B2C as B2C Storefront :3000
    participant JAR as Shared Cookie Jar (localhost)
    participant B2B as B2B Portal :4000
    participant API as Monolith API

    QA->>B2C: Login suci_testing@gmail.com
    API-->>JAR: Set-Cookie access_token = JWT(suci)
    QA->>B2B: Login admin@larisin.com di tab lain
    API-->>JAR: Set-Cookie access_token = JWT(admin) MENIMPA cookie Suci
    Note over B2C: localStorage B2C masih menampilkan profil Suci tanpa revalidasi
    QA->>B2C: Submit Buka Toko "rumah.com"
    B2C->>API: POST /vendors/register (membawa cookie admin)
    API->>API: Membuat shop.userId = usr_admin_001 dan assign Vendor Owner ke Admin
    QA->>B2C: Logout dan login ulang suci_testing@gmail.com
    B2C->>API: GET /vendors/me (cookie suci) -> 404 Not Found
```

---

## 2. Daftar 14 Root Causes (`RC-01..14`) & Status Remediasi

| ID | Severity | Akar Masalah | Remediasi yang Diterapkan |
|---|:---:|---|---|
| **RC-01** | P0 | Cookie collision (`access_token`/`refresh_token` tunggal tanpa `aud` JWT) | Cookie terisolasi per klien (`lrs_b2c_*` vs `lrs_b2b_*`) via header `X-Client-App` + validasi JWT `aud` (`SESSION_AUDIENCE_MISMATCH`) |
| **RC-02** | P0 | Identity desync — B2C mempercayai `localStorage` dan mengecek `document.cookie` untuk cookie `httpOnly` | `SessionGuardian` selalu memanggil `GET /api/v1/auth/me` saat boot & `visibilitychange`; mengganti state (*replace*, bukan merge) |
| **RC-03** | P0 | Kontrak upload tidak cocok (BE kirim `public_url`, FE baca `.url` → `undefined`) sehingga KTP/logo/banner tidak tersimpan | Kontrak kanonik `UploadedMediaResult` mengembalikan baik `url` maupun `public_url` (`file-uploader.service.ts`) |
| **RC-04** | P1 | Status vendor diturunkan dari `tenant_permissions` RBAC, bukan domain Vendor | Sentralisasi `VendorOnboardingPolicy` + `GET /api/v1/vendors/me/onboarding` + hook `useSellerContext` (`['seller', 'onboarding']`) |
| **RC-05** | P1 | Tidak ada propagasi state pasca-registrasi ke Sidebar/Navbar | `useRegisterShop` langsung memperbarui cache `setQueryData(['seller', 'onboarding'])` + refresh sesi JWT |
| **RC-06** | P1 | Klaim JWT basi karena `refreshAccessToken` menyalin klaim lama 30 hari | `AuthClaimsService.build()` selalu membangun ulang klaim `tenant_permissions` segar dari DB saat refresh |
| **RC-07** | P1 | Sinkronisasi role `Vendor Owner` tidak atomik & error ditelan diam-diam | `VendorRoleReconciler.ensureOwnerRole()` + kompensasi hapus wallet/shop (`503 VENDOR_ROLE_SYNC_FAILED`) + *self-healing* pada `getMyOnboarding` |
| **RC-08** | P1 | `bankCode`, `bankAccountNumber`, `bankAccountName` tidak dipetakan ke `prisma.shop.create` | Pemetaan lengkap seluruh field bank & alamat di `VendorService.registerShop()` |
| **RC-09** | P0 | IDOR `PATCH /vendors/:shopId`, upload media tanpa auth, kebocoran PII di `GET /vendors/:shopId`, `CreateShopDto` ekspos `userId` | `ShopOwnershipGuard`, `JwtAuthGuard` di media upload, `ShopPresenter` (`toPublicShop`/`toOwnerShopSummary`), `RegisterShopDto` terpisah |
| **RC-10** | P1 | Token SSO JWT 60 detik dapat di-*replay* dan dikirim di query string; token bocor di body JSON | Opaque one-time token Redis (`GETDEL`), dikirim lewat URL fragment `/sso#token=...`, `sso-verify` hanya menulis cookie `httpOnly` |
| **RC-11** | P1 | Service Worker meng-cache response `/api/*` yang memakai cookie auth | Semua path `/api/` dan `/account` dibuat *network-only* + bump `CACHE_VERSION` |
| **RC-12** | P2 | Error "sudah punya toko" mengembalikan `400` dengan kode konflik; `GET /vendors/me` 404 untuk non-seller | `409 ConflictAppException` (`VENDOR_ALREADY_REGISTERED` + `details.onboarding`); `GET /vendors/me/onboarding` selalu `200 OK` |
| **RC-13** | P2 | Ambiguitas aturan bisnis `ACTIVE_BASIC` vs `ACTIVE_VERIFIED` dan salah label `UNVERIFIED` | `VendorOnboardingPolicy` sebagai kontrak tunggal + copywriting terpusat di frontend |
| **RC-14** | P1 | Error 500/timeout di frontend runtuh menjadi `shop = null` ("Buka Toko Sekarang") | **Anti-Collapse Error Pattern** pada `OnboardingStatusHub` dengan tombol *Coba Lagi* & `requestId` |

---

## 3. Daftar 12 Temuan Keamanan (`S-01..12`) & Status Verifikasi

| ID | Severity | Temuan Keamanan | Status di Codebase Aktual |
|---|:---:|---|---|
| **S-01** | Critical | IDOR `PATCH /vendors/:shopId` (dapat mengubah rekening bank toko lain) | **Resolved** — `ShopOwnershipGuard` + `PermissionsGuard` (`shop:update`) + `ShopAuditPublisher` |
| **S-02** | Critical | PII leak di `GET /vendors/:shopId` publik (`wallet`, `bank*`, `documentKtpUrl`, `userId`) | **Resolved** — `toPublicShop()` pada `src/modules/vendor/presenter/shop.presenter.ts` |
| **S-03** | Critical | Session collision B2C ↔ B2B | **Resolved** — Cookie per-app + JWT `aud` + Strict Portal Segregation |
| **S-04** | High | Upload media vendor tanpa autentikasi & folder berbasis `tempId` klien | **Resolved** — `JwtAuthGuard`, folder `vendors/pending/{userId}/{kind}`, `ShopOwnershipGuard` untuk `/:shopId/media/:kind`, `MediaUploadRateLimiter` (`15 req/menit/user`) |
| **S-05** | High | Dokumen KYC (KTP/NPWP) tersimpan sebagai URL publik | **Backlog** — `@IsSafeStorageUrl()` & `[PII_MEDIA_UPLOAD]` log aktif, tetapi File Gateway belum memindahkan KTP/NPWP ke *private bucket* + *signed URL* 5 menit |
| **S-06** | High | SSO token JWT reusable via query string | **Resolved** — One-time Redis token + URL hash fragment `/sso#token=...` |
| **S-07** | High | Service Worker cache leak untuk `/api/*` | **Resolved** — Network-only untuk `/api/` & `/account` |
| **S-08** | Medium | `accessToken`/`refreshToken` bocor di body JSON login/SSO | **Resolved** — Dihapus dari response body `sso-verify` (hanya `httpOnly` cookie) |
| **S-09** | Medium | `CreateShopDto` mengekspos `userId`/`targetUserEmail` | **Resolved** — Diganti `RegisterShopDto` khusus registrasi publik |
| **S-10** | Medium | Refresh token menyimpan permission selama 30 hari | **Resolved** — Refresh token minimal `{ sub, aud, typ, jti }` + rotasi di Redis |
| **S-11** | Medium | Hardcoded default JWT secret | **Resolved** — Wajib dari environment variable di produksi |
| **S-12** | Low | `console.log('[DEBUG-SHOP]')` membocorkan ID pengguna | **Resolved** — Diganti NestJS `Logger` terstruktur |
