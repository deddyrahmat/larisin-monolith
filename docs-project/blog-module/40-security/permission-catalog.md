---
title: "Katalog Izin & Matriks Proteksi Endpoint (Permission Catalog)"
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - scripts/seed/seed-user.ts
---

# Katalog Izin & Matriks Proteksi Endpoint (`blog-module`)

Dokumen ini menjadi referensi tunggal (*single source of truth*) untuk seluruh konfigurasi otentikasi (*authentication*), otorisasi berbasis peran (*Role-Based Access Control / RBAC*), semantik evaluasi `PermissionsGuard`, dan peta proteksi lengkap bagi **17 route HTTP** di dalam `blog-module`.

> [!CAUTION]
> **Temuan Keamanan Kritis P0 — `BlogMediaController` Tidak Terproteksi:**
> Seluruh **3 route unggah media** pada `src/modules/blog/controller/blog-media.controller.ts` (`POST /api/v1/blogs/:blogId/media/cover`, `POST /api/v1/blogs/:blogId/media/inline`, dan `POST /api/v1/admin/blog/upload`) saat ini **belum memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` maupun `@RequirePermissions(...)`**. Siapa pun di internet tanpa Access Token dapat mengunggah gambar hingga 50 MB per request ke File Gateway menggunakan kredensial server `BLOG_FILE_GATEWAY_TOKEN`. Lihat resep perbaikan segera pada [Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md) dan prosedur mitigasi darurat di [Runbook 1 — Data Privacy & Operations](./data-privacy-and-operations.md).

## 1. Katalog 5 Izin Global `blog:*` (Seeded Permissions)

Berdasarkan `scripts/seed/seed-user.ts` (baris 1931–1935), `blog-module` menggunakan **5 global permissions** pada cakupan platform (*global scope*, `tenantId: null`). Tidak ada izin `blog:*` yang didaftarkan pada daftar `tenantPermissions` untuk peran penjual (*Vendor Owner* / *Vendor Staff*).

| Nama Permission | Cakupan (*Scope*) | Deskripsi Resmi (`seed-user.ts`) | Endpoint yang Menggunakan |
| :--- | :--- | :--- | :--- |
| `blog:read_all` | `GLOBAL` | Read all blog articles in admin | `GET /api/v1/admin/blog/articles`, `GET /api/v1/admin/blog/articles/:id` |
| `blog:create` | `GLOBAL` | Create blog articles | `POST /api/v1/admin/blog/articles`, `POST /api/v1/admin/blog/categories` |
| `blog:update` | `GLOBAL` | Update blog articles | `PUT /api/v1/admin/blog/articles/:id`, `PUT /api/v1/admin/blog/categories/:id` |
| `blog:delete` | `GLOBAL` | Delete blog articles | `DELETE /api/v1/admin/blog/articles/:id` |
| `blog:manage` | `GLOBAL` (Domain Wildcard) | Manage all blog content | Otomatis memenuhi seluruh aksi domain `blog:*` dan dicantumkan eksplisit pada seluruh `@RequirePermissions` admin blog |

> [!NOTE]
> Kategori blog (`POST/PUT /api/v1/admin/blog/categories`) menggunakan izin `blog:create` dan `blog:update` (bukan `category:manage` yang diperuntukkan bagi kategori produk di `product-catalog`). Selain itu, belum tersedia endpoint `DELETE /api/v1/admin/blog/categories/:id` pada `CategoriesController`.

## 2. Matriks Proteksi Lengkap 17 Route HTTP

Seluruh route di bawah ini menggunakan global prefix `/api/v1` (`src/main.ts:36`) serta dilindungi oleh global `APP_GUARD` berupa `ApiRateLimitGuard` (`src/app.module.ts:47-50`).

| No | Controller | Method & Path Lengkap | Akses | Guards Aktif | `@RequirePermissions` (OR Logic) | Tier Rate Limit | Status Keamanan |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `BlogController` | `GET /api/v1/blog/articles` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Perlu batas `limit` (P1) |
| 2 | `BlogController` | `GET /api/v1/blog/articles/featured` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Perlu batas `limit` (P1) |
| 3 | `BlogController` | `GET /api/v1/blog/articles/:slug` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Aman (hanya `PUBLISHED`) |
| 4 | `BlogController` | `GET /api/v1/blog/articles/:slug/related` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Perlu batas `limit` (P1) |
| 5 | `BlogController` | `PATCH /api/v1/blog/articles/:slug/views` | Publik | `ApiRateLimitGuard` | — | `mutation` (90/60s) | Tanpa dedup IP (P1) |
| 6 | `BlogController` | `GET /api/v1/admin/blog/articles` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:read_all` ATAU `blog:manage` | `public_read` (240/60s) | Perlu validasi `status` enum (P1) |
| 7 | `BlogController` | `GET /api/v1/admin/blog/articles/:id` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:read_all` ATAU `blog:manage` | `public_read` (240/60s) | Terproteksi |
| 8 | `BlogController` | `POST /api/v1/admin/blog/articles` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:create` ATAU `blog:manage` | `mutation` (90/60s) | Sanitasi XSS (P0) & PII email (P1) |
| 9 | `BlogController` | `PUT /api/v1/admin/blog/articles/:id` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:update` ATAU `blog:manage` | `mutation` (90/60s) | Sanitasi XSS (P0) |
| 10 | `BlogController` | `DELETE /api/v1/admin/blog/articles/:id` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:delete` ATAU `blog:manage` | `mutation` (90/60s) | Hard delete tanpa audit (P2) |
| 11 | `CategoriesController` | `GET /api/v1/blog/categories` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Aman |
| 12 | `CategoriesController` | `POST /api/v1/admin/blog/categories` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:create` ATAU `blog:manage` | `mutation` (90/60s) | Perlu hardening DTO (P2) |
| 13 | `CategoriesController` | `PUT /api/v1/admin/blog/categories/:id` | Admin | `ApiRateLimitGuard`, `JwtAuthGuard`, `PermissionsGuard` | `blog:update` ATAU `blog:manage` | `mutation` (90/60s) | Perlu hardening DTO (P2) |
| 14 | `TagsController` | `GET /api/v1/blog/tags` | Publik | `ApiRateLimitGuard` | — | `public_read` (240/60s) | Hitung artikel `DRAFT` (P2) |
| 15 | `BlogMediaController` | `POST /api/v1/blogs/:blogId/media/cover` | **TERBUKA (BUG)** | `ApiRateLimitGuard` saja | **TIDAK ADA (P0)** | `mutation` (90/60s) | **KRITIS P0 — Unguarded + Path Traversal** |
| 16 | `BlogMediaController` | `POST /api/v1/blogs/:blogId/media/inline` | **TERBUKA (BUG)** | `ApiRateLimitGuard` saja | **TIDAK ADA (P0)** | `mutation` (90/60s) | **KRITIS P0 — Unguarded + Path Traversal** |
| 17 | `BlogMediaController` | `POST /api/v1/admin/blog/upload` | **TERBUKA (BUG)** | `ApiRateLimitGuard` saja | **TIDAK ADA (P0)** | `mutation` (90/60s) | **KRITIS P0 — Unguarded + Spoofable MIME** |

## 3. Semantik Evaluasi `PermissionsGuard`

`PermissionsGuard` (`src/core/guards/permissions.guard.ts`) mengevaluasi klaim JWT yang sudah diverifikasi oleh `JwtAuthGuard` tanpa melakukan query ulang ke database (`zero-DB authorization`).

```mermaid
flowchart TD
    A["Request Masuk ke Admin Route"] --> B["JwtAuthGuard: Verifikasi HS256, typ=access, aud"]
    B --> C["PermissionsGuard: Ambil metadata @RequirePermissions"]
    C --> D{"requirements.some() (Logika OR)"}
    D --> E{"isTenantSpecific = true & Platform Staff?"}
    E -- "Ya" --> F["Tolak 403 (Portal Segregation)"]
    E -- "Tidak" --> G{"isSuperAdminRole (SUPER_ADMIN / ADMIN)?"}
    G -- "Ya" --> H["Izinkan (200/201)"]
    G -- "Tidak" --> I{"Ada di global_permissions?"}
    I -- "Ya" --> H
    I -- "Tidak" --> J{"Punya blog:manage atau blog:manage_all?"}
    J -- "Ya" --> H
    J -- "Tidak" --> K{"Fallback: Ada di tenant_permissions?"}
    K -- "Ya" --> H
    K -- "Tidak" --> L["Tolak 403 INSUFFICIENT_PERMISSION"]
```

Poin penting cara kerja `PermissionsGuard`:

1. **Logika OR (`requirements.some`)**: Saat decorator ditulis `@RequirePermissions({ action: 'blog:create' }, { action: 'blog:manage' })`, user cukup memenuhi **salah satu** syarat (`permissions.guard.ts:44-46`).
2. **Wildcard `SUPER_ADMIN` / `ADMIN`**: Jika `primaryRole` (setelah normalisasi uppercase & underscore via `normalizeRoleName`) adalah `SUPER_ADMIN` atau `ADMIN`, `isSuperAdminRole()` (`src/core/auth/portal-policy.ts:39-42`) otomatis mengembalikan `true` untuk semua route global non-tenant (`permissions.guard.ts:92-94`).
3. **Domain Wildcard Otomatis (`blog:manage` / `blog:manage_all`)**: `PermissionsGuard` memecah prefix domain sebelum karakter `:` (`const [domain] = action.split(':')`). User dengan `blog:manage` atau `blog:manage_all` di `global_permissions` otomatis lulus pengecekan `blog:read_all`, `blog:create`, `blog:update`, dan `blog:delete` (`permissions.guard.ts:99-106`).
4. **Format Error Penolakan**: Jika izin tidak terpenuhi, guard melempar `ForbiddenAppException` (HTTP `403`, `error.code: "INSUFFICIENT_PERMISSION"`) dengan `error.details.required` berisi string atau array aksi yang dibutuhkan (`permissions.guard.ts:48-59`).

## 4. Matriks Peran Default (*Default Role Matrix*)

Berdasarkan konfigurasi peran pada `scripts/seed/seed-user.ts` (baris 1973–2037), hak akses default terhadap modul blog adalah sebagai berikut:

| Peran (*Role*) | Tipe Peran | `blog:read_all` | `blog:create` | `blog:update` | `blog:delete` | `blog:manage` | Akses Admin Blog |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `Super Admin` | `GLOBAL` | Ya | Ya | Ya | Ya | Ya | Penuh (semua 7 route admin terjaga) |
| `Customer` | `GLOBAL` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Vendor Owner` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Vendor Staff` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Admin Toko` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Operasional Gudang` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Layanan Pelanggan` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |
| `Keuangan Toko` | `TENANT` | Tidak | Tidak | Tidak | Tidak | Tidak | Ditolak (`403 INSUFFICIENT_PERMISSION`) |

> [!TIP]
> **Rekomendasi Prinsip *Least Privilege* untuk Tim Editorial:**
> Saat membuat peran kustom global baru seperti `Content Editor` di Admin Panel (`user-module`), berikan hanya kombinasi izin granular (`blog:read_all`, `blog:create`, `blog:update`) tanpa `blog:delete` atau `blog:manage` agar penghapusan artikel permanen (*hard delete*) tetap dikontrol oleh Chief Editor atau `Super Admin`.

## 5. Catatan Segregasi Portal (*Portal Segregation*)

Ekosistem Larisin menerapkan **Strict Portal Segregation** (`src/core/auth/portal-policy.ts` dan `src/modules/auth/session/auth-claims.service.ts:164-170`):

- **Pemisahan Audience Token**: `JwtAuthGuard` memeriksa header `X-Client-App` (`b2c-storefront` → `aud: "larisin:storefront"`, `b2b-portal` → `aud: "larisin:portal"`). Token sesi B2C Storefront akan ditolak dengan `401 SESSION_AUDIENCE_MISMATCH` jika dipakai dengan header `X-Client-App: b2b-portal`.
- **Staf Platform vs Tenant Seller**: Staf platform (`SUPER_ADMIN`, `ADMIN`, atau peran dengan `global_permissions.length > 0`) selalu memiliki `tenant_permissions: {}` yang dikosongkan oleh `AuthClaimsService`, dan diblokir mengakses endpoint Seller Center yang menandai `isTenantSpecific: true`.

> [!WARNING] Implementation Note
> **Detail Tenant Fallback pada `PermissionsGuard` (`src/core/guards/permissions.guard.ts:108-110`):**
> Untuk route yang **tidak** menandai `isTenantSpecific: true` (termasuk seluruh route `/admin/blog/*`), apabila user tidak lolos pengecekan `isSuperAdminRole` maupun `global_permissions`, `PermissionsGuard` tetap mengeksekusi fallback berikut:
>
> ```typescript
> return Object.values(tenantPermissions).some((permissions) =>
>   permissions.includes(action) || (domain && permissions.includes(`${domain}:manage`)),
> );
> ```
>
> Saat ini risiko eksploitasinya **belum aktif** karena tidak ada peran tenant yang memiliki izin `blog:*` di `seed-user.ts`. Namun, tim *Platform Security* wajib memastikan API manajemen peran kustom tenant (`createTenantCustomRole` / `updateTenantCustomRole`) **tidak pernah mengizinkan** pemberian permission dengan prefix global seperti `blog:*`.

## Referensi Terkait

- [Kontrol Keamanan & Backlog Audit P0–P3](./security-controls.md)
- [Privasi Data (UU PDP), Observabilitas & Runbook Produksi](./data-privacy-and-operations.md)
- [Panduan Memproteksi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)
- [Arsitektur Otorisasi RBAC (`user-module`)](../../user-module/20-business-flows/rbac-authorization.md)
- [ADR-0005: Global RBAC Blog Permissions & Hard Delete Trade-offs](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md)
