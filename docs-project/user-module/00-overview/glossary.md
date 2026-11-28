---
title: Glosarium Istilah Domain User & IAM
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/validators/safe-storage-url.validator.ts
---

# Glosarium Istilah Domain User & IAM

Kamus ini menjelaskan 22 istilah inti yang digunakan di seluruh dokumentasi dan codebase **User Module** agar developer junior, frontend, QA, maupun product manager memiliki bahasa bersama (*ubiquitous language*).

---

## 1. Istilah Identitas, Sesi & Autentikasi

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **Bounded Context** | Batasan tanggung jawab domain. User Module hanya menangani identitas, autentikasi, RBAC, profil, alamat, wilayah, dan wishlist — tidak mengelola produk, pesanan, atau dompet. | `src/modules/user/user.module.ts` |
| **Access Token (HS256)** | Token JWT jangka pendek (15 menit) yang ditandatangani dengan `JWT_SECRET` (algoritma HS256). Memuat klaim `{ sub, email, primaryRole, global_permissions, tenant_permissions, aud, typ: 'access' }`. | `src/modules/auth/service/token.service.ts` |
| **Refresh Token Rotation (RTR)** | Mekanisme keamanan di mana setiap kali `POST /auth/refresh` dipanggil, Refresh Token lama (`oldJti`) dicabut dan diganti token baru (`newJti`). Jika token lama dipakai ulang di luar grace window, semua sesi user dicabut (*reuse detection*). | `src/modules/auth/session/auth-session.store.ts` |
| **30-Second Multi-Tab Grace Window** | Masa tenggang 30 detik (`auth:session:rotated:{userId}:{oldJti}`) saat dua tab browser bersamaan memicu refresh dengan token lama yang sama, sehingga tidak salah dianggap sebagai pencurian token. | `src/modules/auth/session/auth-session.store.ts` |
| **3-Cookie Model (`_at`, `_rt`, `_sid`)** | Strategi 3 cookie `HttpOnly` (`SameSite=Lax`) per aplikasi: `_at` (Access Token 15m, `Path=/`), `_rt` (Refresh Token 30d, `Path=/api/v1/auth`, prefix `__Secure-` di prod), dan `_sid` (Session Hint `'1'` 30d, `Path=/`, tanpa PII untuk Edge Middleware). | `src/modules/auth/session/auth-cookie.service.ts` |
| **Audience Claim (`aud`)** | Klaim JWT yang mengikat token ke aplikasi klien tertentu (`larisin:storefront` untuk B2C atau `larisin:portal` untuk B2B). Mencegah token Storefront dipakai memanggil API Seller Portal (`SESSION_AUDIENCE_MISMATCH`). | `src/modules/auth/jwt-auth.guard.ts` |
| **Silent Session Probe** | Endpoint `GET /api/v1/auth/session` yang selalu mengembalikan `200 OK` `{ authenticated, user }` (tanpa noise error `401` di browser console) dan otomatis melakukan refresh transparan jika cookie `_rt` masih valid. | `src/modules/auth/auth.controller.ts` |
| **Pre-Auth Session (`preAuth`)** | Sesi sementara 5 menit di Redis (`preAuth:{email}`) yang dibuat setelah password akun privileged (Merchant/Admin) terverifikasi namun masih menunggu verifikasi OTP 2FA (`ENFORCE_PRIVILEGED_2FA=true`). | `src/modules/auth/session/auth-session.store.ts` |
| **Trusted Device** | Perangkat yang diberi izin oleh pengguna (`trustDevice: true`) selama 30 hari *sliding window*. Disimpan sebagai hash SHA-256 di Redis dan cookie `trusted_device` (`${deviceId}:${rawToken}`) untuk melewati tantangan 2FA berulang. | `src/modules/auth/session/trusted-device.service.ts` |
| **Step-Up OTP** | Verifikasi tambahan berupa OTP 6 digit (`purpose: CRITICAL_OPERATION`) sebelum mengeksekusi aksi sensitif (ubah password, ubah rekening bank toko, penarikan saldo), meskipun user sudah login. | `src/modules/auth/auth.service.ts` |
| **SSO Handoff Ticket** | Tiket sekali pakai acak 32-byte (`base64url`, TTL 60 detik di `sso:{ticket}`) untuk transisi login mulus dari B2C Storefront ke B2B Seller Center melalui URL hash fragment `/sso#token=...&next=...`, ditukar via `POST /api/v1/auth/sso-verify` (`{ ssoToken }`) lalu dihapus dari Redis (`redis.get` + `redis.del`). | `src/modules/auth/auth.service.ts` |
| **Anti-Account Enumeration** | Praktik keamanan untuk mencegah penyerang menebak apakah suatu alamat email terdaftar di sistem (misalnya menyamarkan pesan gagal login atau menyensor email menjadi `bu***@example.com`). | `src/modules/auth/service/password-auth.service.ts` |

---

## 2. Istilah Otorisasi (RBAC), Integrasi & Kepatuhan

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **Primary Role** | Peran utama dengan prioritas tertinggi milik seorang pengguna (`SUPER_ADMIN` > `ADMIN` > `VENDOR_OWNER` > `VENDOR_STAFF` > `CUSTOMER`), dihitung dinamis oleh `AuthClaimsService`. | `src/modules/auth/session/auth-claims.service.ts` |
| **Tenant / `tenantId` / `shopId`** | Identitas unik entitas toko milik penjual (berformat ID toko `shp_...`, **bukan** `userId`). Digunakan sebagai kunci peta `tenant_permissions[shopId]` dan header `x-shop-id`. | `src/core/guards/permissions.guard.ts` |
| **Strict Portal Segregation** | Kebijakan *Anti-Conflict-of-Interest*: Platform Admin/Staff (`SUPER_ADMIN`, `ADMIN`, `CS`, atau akun dengan `global_permissions > 0`) **dilarang keras** memiliki toko, menerima undangan staff toko, melakukan SSO ke Seller Center (`403 SELLER_CENTER_NOT_ELIGIBLE`), atau mengakses endpoint `isTenantSpecific: true`. | `src/core/auth/portal-policy.ts`, `src/core/guards/permissions.guard.ts` |
| **Super-Permission Domain** | Permission tingkat manajemen (`{domain}:manage`, `{domain}:manage_all`, atau `shop:manage` untuk tenant) yang secara otomatis memenuhi seluruh sub-izin dalam domain yang sama di `PermissionsGuard`. | `src/core/guards/permissions.guard.ts` |
| **`ActorContext` (`@CurrentActor`)** | Dekorator parameter controller yang menyusun konteks aktor terstruktur (`userId`, `email`, `name`, `roleName`, `shopId`, `isOwner`, `ipAddress`, `userAgent`, `traceId`) untuk audit trail dan logika bisnis. | `src/core/decorators/current-actor.decorator.ts` |
| **In-Process Contract** | Antarmuka TypeScript sinkron (`USER_CONTRACT` & `AUTH_CONTRACT`) yang diinjeksi via NestJS DI agar modul lain memanggil layanan User/Auth di dalam memori tanpa gRPC/HTTP internal. | `src/modules/user/contract/user.contract.ts`, `src/modules/auth/contract/auth.contract.ts` |
| **Batch Hydration** | Pola pengambilan detail data lintas database dalam 1 panggilan batch (contoh: `WishlistService` mengambil daftar `productId` dari DB User, lalu memanggil `PRODUCT_CONTRACT.getPublicProductsBatch()` sekali saja untuk menghindari *N+1 query*). | `src/modules/wishlist/wishlist.service.ts` |
| **Safe Storage URL (`@IsSafeStorageUrl`)** | Validator custom DTO yang membatasi nilai `profileImage`/`avatar` hanya pada path penyimpanan terpercaya (`/files/`, `/uploads/`, `/storage/`) atau URL origin yang diizinkan guna mencegah serangan SSRF dan injeksi URL berbahaya. | `src/core/validators/safe-storage-url.validator.ts` |
| **Soft Delete (`deletedAt`)** | Penanda penghapusan akun non-destruktif dengan mengisi timestamp `users.deletedAt` dan `isActive = false` agar integritas histori transaksi/invoice di modul lain tetap terjaga. | `src/modules/user/service/user.service.ts` |
| **UU PDP & PII** | **Undang-Undang Perlindungan Data Pribadi (UU No. 27 Tahun 2022)** di Indonesia yang mengatur pengolahan *Personally Identifiable Information* (email, nomor telepon, tanggal lahir, alamat pengiriman, IP/User-Agent), kewajiban redaksi log, serta hak penghapusan/anonimisasi data. | [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md) |
| **Trace ID / Request ID** | Pengenal unik setiap permintaan HTTP (`meta.requestId` dan header `x-trace-id`) untuk melacak log dan profiling latensi (`x-response-time`, `meta.durationMs`) secara end-to-end. | `src/core/interceptors/ResponseInterceptor.ts` |
