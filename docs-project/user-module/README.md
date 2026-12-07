---
title: User Module & Identity Access Management (IAM)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/modules/auth/auth.module.ts
  - src/modules/user/user.module.ts
  - src/modules/address/address.module.ts
  - src/modules/regions/regions.module.ts
  - src/modules/wishlist/wishlist.module.ts
  - src/modules/media/media.controller.ts
  - src/prisma/user/schema.prisma
---

# User Module & Identity Access Management (IAM)

> **Versi Dokumen**: 2026.2-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Zero-Trust IAM)
> **Subsystem**: `src/modules/{auth, user, address, regions, wishlist}` + Avatar Gateway di `src/modules/media`
> **Base Rute**: `/api/v1/` | **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_users` (`USER_DATABASE_URL`, Prisma Schema `src/prisma/user/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**User Module** adalah fondasi keamanan dan pusat pengelolaan identitas (*Single Source of Truth*) pada platform **Larisin Monolith**. Modul ini bertanggung jawab atas seluruh siklus hidup akun pengguna, autentikasi sesi web dan mobile, kontrol akses *Hybrid Multi-Tenant Role-Based Access Control* (RBAC) dengan *Strict Portal Segregation*, pengelolaan profil dan avatar, buku alamat pengiriman terstruktur berbasis kode wilayah Indonesia (Kemendagri), daftar favorit (*wishlist*), *SSO Handoff* dari B2C Storefront ke B2B Seller Center, serta antarmuka sinkron antar-modul (`USER_CONTRACT` dan `AUTH_CONTRACT`).

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini hanya mengelola identitas, kredensial, hak akses, dan preferensi dasar akun. Urusan katalog produk, keranjang, pesanan, pembayaran, dompet toko, dan notifikasi sepenuhnya dimiliki oleh modul domain masing-masing.

---

## 2. Cakupan Sub-Domain (Bounded Context)

Modul ini memayungi 6 sub-domain utama (ditambah titik unggah kanonik avatar di `MediaModule`):

```mermaid
flowchart TD
    subgraph UserModule ["User Module (IAM Bounded Context)"]
        AUTH["Auth Sub-Domain<br/>(HS256 JWT + RTR, OTP, 3-Cookie, SSO, Step-Up)"]
        USER["User & Profile Sub-Domain<br/>(User CRUD, Admin Staff, Biodata, Avatar)"]
        RBAC["RBAC Sub-Domain<br/>(56 Permissions, 8 System Roles, Custom Tenant Roles)"]
        ADDR["Address Sub-Domain<br/>(Buku Alamat Pengiriman & Alamat Utama)"]
        REG["Regions Sub-Domain<br/>(Wilayah Administrasi RI + In-Memory Cache)"]
        WISH["Wishlist Sub-Domain<br/>(Favorit Produk + Batch Hydration)"]
    end

    CLIENT["Storefront B2C / Portal B2B / Mobile App"] -->|"HTTPS /api/v1/*"| UserModule
    AUTH -->|"Direct Call OtpService"| NOTIF["Notification Module"]
    USER -->|"EventEmitter2 (user.registered, user.staff_invited)"| NOTIF
    VENDOR["Vendor / Order / Payment / Review / Chat"] -->|"In-Process DI (USER_CONTRACT & AUTH_CONTRACT)"| UserModule
    WISH -->|"In-Process DI (PRODUCT_CONTRACT)"| PROD["Product Catalog Module"]
    UserModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_users")]
    UserModule -->|"ioredis (Session, RTR, OTP, Lockout, Rate Limit)"| REDIS[("Redis DB 0")]
```

| Sub-Domain | Path Kode Sumber | Tanggung Jawab Utama |
|---|---|---|
| **Auth & Session** | `src/modules/auth/` | Registrasi, Dual-Login (Password & OTP), HS256 JWT + Refresh Token Rotation (RTR), 3-Cookie Model, Silent Session Probe (`/auth/session`), SSO Handoff, Step-Up OTP, Trusted Device, Audit Keamanan, `AUTH_CONTRACT`, `SocketAuthService` |
| **User & Profile** | `src/modules/user/` & `src/modules/media/` | Manajemen akun pengguna & staff admin, biodata profil (`/profile/me`), upload avatar kanonik (`/media/upload/profile-avatar`), dan `USER_CONTRACT` |
| **RBAC** | `src/modules/user/controller/roles.controller.ts` & `src/core/guards/permissions.guard.ts` | Taksonomi 56 permission, 8 system roles, custom tenant roles, dan *Strict Portal Segregation* |
| **Address** | `src/modules/address/` | Buku alamat pengiriman pengguna, manajemen `isDefault`, dan validasi kepemilikan |
| **Regions** | `src/modules/regions/` | Master data Provinsi, Kabupaten/Kota, Kecamatan, Desa/Kelurahan + In-Memory Cache |
| **Wishlist** | `src/modules/wishlist/` | Daftar produk favorit pengguna (maks 500 item, idempoten) dengan *batch hydration* dari `PRODUCT_CONTRACT` |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: User Module & IAM
Framework: NestJS 12 (Fastify Adapter) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx tsx --test, node:test + node:assert/strict)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Database: PostgreSQL 16 (Dedicated DB: larisin_users, Schema: public)
Database Env & Pool: USER_DATABASE_URL (DB_POOL_MAX_USER=3, DB_SLOW_QUERY_THRESHOLD_MS=150)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-user)
In-Memory Store: Redis DB 0 (RTR Sessions, OTP, Brute-Force Lockout, Rate Limit, SSO, Trusted Device, Audit)
Cryptography:
  - Access Token: HS256 (JWT_SECRET) - TTL 15 Menit
  - Refresh Token: HS256 (JWT_REFRESH_SECRET) - TTL 30 Hari + Rotation (30s Multi-Tab Grace)
  - Password Hashing: bcryptjs (10 salt rounds)
  - OTP & Reset/Device Tokens: SHA-256 + crypto.timingSafeEqual
Inter-Module Communication:
  - Synchronous: USER_CONTRACT (20 methods) & AUTH_CONTRACT (5 methods)
  - Asynchronous (EventEmitter2 — Aktif dengan Listener): user.registered, user.staff_invited, user.status_updated (nonaktif), user.deleted, security.alert, auth.sessions_revoked
  - Asynchronous (EventEmitter2 — [Orphan — Belum Ada Listener]): user.created, user.updated
Standard Response: ResponseInterceptor & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Jika Anda baru bergabung dan ingin menjalankan modul User secara lokal:

1. Salin `.env.example` ke `.env`, pastikan PostgreSQL (`localhost:5433`) dan Redis (`localhost:6379`) aktif, lalu isi `JWT_SECRET`, `JWT_REFRESH_SECRET`, dan `COOKIE_SECRET`.
2. Jalankan instalasi, generate Prisma Client, dan seeding master data:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm run seed
pnpm run start:dev
```

3. Verifikasi server berjalan dengan memanggil endpoint master wilayah publik:

```bash
curl -s http://localhost:8010/api/v1/regions/provinces | head -c 300
```

Panduan konfigurasi lengkap (termasuk perintah Windows PowerShell, daftar akun QA siap pakai, dan troubleshooting) tersedia di [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md).

---

## 5. Panduan Jalur Membaca (Reader Pathways)

Pilih jalur baca sesuai peran Anda agar efisien:

- **Backend & Junior Developer**:
  1. [00-overview/architecture.md](./00-overview/architecture.md) dan [00-overview/glossary.md](./00-overview/glossary.md) untuk memahami arsitektur & istilah inti.
  2. [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) dan [10-data-model/redis-keys.md](./10-data-model/redis-keys.md) untuk struktur tabel & key Redis.
  3. [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) → [50-guides/protecting-an-endpoint.md](./50-guides/protecting-an-endpoint.md) → [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md).

- **Frontend & Mobile Developer**:
  1. [30-api-reference/README.md](./30-api-reference/README.md) untuk amplop respons aktual, 3-Cookie Model, dan headers.
  2. [30-api-reference/auth.md](./30-api-reference/auth.md), [30-api-reference/profile-and-media.md](./30-api-reference/profile-and-media.md), dan [30-api-reference/error-codes.md](./30-api-reference/error-codes.md).
  3. Seluruh panduan di [60-frontend-integration/](./60-frontend-integration/) (termasuk *Single-Flight Refresh Queue*, *SSO StrictMode-Safe*, dan *Step-Up Modal*).

- **QA & Automated Tester**:
  1. [20-business-flows/](./20-business-flows/) untuk skenario happy path, edge cases, dan race conditions.
  2. [40-security/security-controls.md](./40-security/security-controls.md) untuk rate limit dan brute-force lockout.
  3. [50-guides/testing.md](./50-guides/testing.md) untuk menjalankan test `node:test` dan matriks pengujian.

- **Security Engineer, SRE & Tech Lead**:
  1. [40-security/permission-catalog.md](./40-security/permission-catalog.md) dan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) (UU PDP, SLO, & Runbooks).
  2. [90-decisions/README.md](./90-decisions/README.md) untuk keputusan arsitektur (ADR).
  3. [99-history/README.md](./99-history/README.md) untuk riwayat audit dan perbaikan masa lalu.

---

## 6. Indeks Dokumen Lengkap

```text
user-module/
├── README.md                                  # Halaman ini
├── CHANGELOG.md                               # Log perubahan spesifikasi modul
├── MIGRATION-MAP.md                           # Peta audit pemindahan dari folder docs/ lama
├── 00-overview/                               # [Explanation] Arsitektur konseptual & istilah
│   ├── architecture.md
│   └── glossary.md
├── 10-data-model/                             # [Reference] Prisma ERD, Kamus Data, & Redis Keys
│   ├── erd-and-data-dictionary.md
│   └── redis-keys.md
├── 20-business-flows/                         # [Explanation] 12 Alur Bisnis & Sequence Diagrams
│   ├── registration-and-email-verification.md
│   ├── login-password-and-otp.md
│   ├── session-token-refresh-logout.md
│   ├── password-recovery.md
│   ├── step-up-authentication.md
│   ├── trusted-device.md
│   ├── sso-b2c-to-b2b.md
│   ├── dual-role-customer-vendor.md
│   ├── rbac-authorization.md
│   ├── profile-and-avatar.md
│   ├── address-book-and-regions.md
│   └── wishlist.md
├── 30-api-reference/                          # [Reference] Kontrak REST API, Errors & Contracts
│   ├── README.md
│   ├── auth.md
│   ├── profile-and-media.md
│   ├── users-and-admin.md
│   ├── roles-and-permissions.md
│   ├── address-and-regions.md
│   ├── wishlist.md
│   ├── error-codes.md
│   └── internal-contract-and-events.md
├── 40-security/                               # [Reference] RBAC, Kontrol Keamanan, UU PDP & Ops
│   ├── permission-catalog.md
│   ├── security-controls.md
│   └── data-privacy-and-operations.md
├── 50-guides/                                 # [How-To] Panduan Praktis Developer Junior/Mid
│   ├── local-setup-and-configuration.md
│   ├── protecting-an-endpoint.md
│   ├── adding-a-new-permission.md
│   ├── testing.md
│   └── common-pitfalls.md
├── 60-frontend-integration/                   # [How-To] Kontrak Integrasi UI/UX B2C & B2B
│   ├── b2c-login-experience.md
│   ├── b2b-sso-handoff.md
│   ├── optimistic-auth-and-cart-sync.md
│   ├── token-lifecycle-and-refresh-queue.md
│   └── step-up-and-rbac-ui-patterns.md
├── 90-decisions/                              # [ADR] 8 Architectural Decision Records (MADR 4.0)
│   ├── README.md
│   └── ADR-0001..0008
└── 99-history/                                # [History] Catatan Audit & Perbaikan Lampau
    ├── README.md
    └── 2026-*.md
```
