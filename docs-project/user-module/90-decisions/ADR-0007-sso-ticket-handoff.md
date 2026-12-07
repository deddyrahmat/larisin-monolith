---
title: "ADR-0007: Mekanisme Tiket Sekali Pakai via URL Hash Fragment untuk SSO B2C ke B2B"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/client-app.ts
  - src/core/auth/portal-policy.ts
  - src/core/exceptions/error-codes.ts
---

# ADR-0007: Mekanisme Tiket Sekali Pakai via URL Hash Fragment untuk SSO B2C ke B2B

## Context and Problem Statement

Storefront B2C (`b2c-storefront`) dan Seller Center B2B (`b2b-portal`) beroperasi pada origin/subdomain berbeda dan menggunakan kontainer cookie HttpOnly yang terisolasi (`lrs_b2c_*` vs `lrs_b2b_*`) dengan audiens JWT berbeda (`larisin:storefront` vs `larisin:portal`).

Ketika penjual yang sedang login di Storefront B2C mengklik menu *"Seller Center"* atau *"Toko Saya"*, sesi harus berpindah mulus ke Seller Center tanpa memaksa penjual mengetikkan ulang email dan kata sandi, namun tanpa membagi cookie lintas subdomain secara longgar dan tanpa membocorkan token ke server access log atau header HTTP `Referer`.

---

## Decision Drivers

- **Isolasi sesi antar-portal**: Logout atau pergantian akun di B2B tidak boleh merusak sesi B2C (dan sebaliknya).
- **Zero token leakage di log & Referer**: Tiket handoff tidak boleh muncul di query string (`?token=...`) yang terekam oleh Nginx/Cloudflare access log, analytics, atau header `Referer`.
- **Anti-Replay & Ephemeral**: Tiket harus berumur sangat pendek (60 detik) dan hanya dapat ditukar satu kali.
- **Penegakan Strict Portal Segregation & Anti Open Redirect**: Admin/Staf Platform harus ditolak di kedua ujung handoff, dan parameter tujuan `next` wajib dibatasi ke allowlist ketat.

---

## Considered Options

- **Opsi 1**: Berbagi satu cookie wildcard domain (`Domain=.larisin.com`) antara B2C dan B2B.
- **Opsi 2**: Mengirim Access Token / tiket melalui URL Query Parameter (`/auth/sso-callback?token=...`).
- **Opsi 3**: **One-Time Handoff Ticket** berbasis Redis (32-byte CSPRNG, TTL 60 detik) yang dikirim melalui **URL Hash Fragment** (`/sso#token=...&next=...`) dan ditukar via `POST /api/v1/auth/sso-verify`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 (One-Time Redis Ticket melalui URL Hash Fragment `/sso#token=...&next=...`)**.

### Alur Teknis Terverifikasi di Kode (`src/modules/auth/auth.service.ts`)

1. **Penerbitan Tiket (`POST /api/v1/auth/sso-handoff`, `JwtAuthGuard`)**:
   - Memeriksa `isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)`; jika benar, tolak `403 Forbidden` dengan `error.code = "SELLER_CENTER_NOT_ELIGIBLE"`.
   - Mengikat tiket ke `sourceSessionJti` dan `sessionGroupId`, menyimpannya di Redis sebagai `sso:{token}` dengan TTL **60 detik**, serta mencatat `SSO_HANDOFF_INITIATED`.
   - Memvalidasi parameter `next` terhadap `SSO_NEXT_ALLOWLIST = ['/', '/onboarding', '/settings/verification']` (fallback `'/'`).
   - Mengembalikan `redirectUrl` berformat `${SELLER_CENTER_URL || B2B_FRONTEND_URL || 'http://localhost:4000'}/sso#token=${token}&next=${encodeURIComponent(safeNext)}`.
2. **Penukaran Tiket (`POST /api/v1/auth/sso-verify` dengan `{ ssoToken }`)**:
   - Controller memaksa `app = 'b2b-portal'`; header `x-client-app` tidak menentukan target cookie.
   - `AuthService.ssoExchange()` mengonsumsi `sso:{token}` secara atomik menggunakan skrip Lua `GET` + `DEL`.
   - Tiket tidak valid, kedaluwarsa, malformed, atau sudah digunakan menghasilkan `401 Unauthorized` dengan `error.code = "SSO_TOKEN_INVALID"`.
   - Memvalidasi kembali `sourceSessionJti` masih aktif dan menolak akun platform dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.
   - Menerbitkan sesi B2B yang mengikat `sessionGroupId`, mencatat audit `SSO_EXCHANGE_SUCCESS` / `SSO_EXCHANGE_FAILED`, menulis cookie HttpOnly B2B, dan meredaksi token dari JSON response web.
3. **Pembersihan di Browser (`/sso`)**: Frontend menolak tiket di query string, mengambil tiket dari fragment lalu menghapus URL dengan `history.replaceState`, dan memakai module-scoped single-flight promise agar React StrictMode memakai exchange yang sama. Setelah sukses, `hydrateB2BSessionContext()` memuat konteks toko.

### Positive Consequences

- **Tidak terekam di server/proxy log**: Menurut RFC 3986, browser tidak pernah mengirimkan fragment `#...` ke server HTTP maupun ke header `Referer`.
- **Isolasi cookie `__Host-` tetap utuh**: Prefix cookie `__Host-` di produksi (yang mensyaratkan tidak ada atribut `Domain` dan `Path=/`) tetap bisa digunakan penuh pada masing-masing subdomain.
- **Anti Open Redirect & Anti Privilege Bleed**: Allowlist `SSO_NEXT_ALLOWLIST` mencegah penyalahgunaan redirect ke situs phishing, dan pengecekan `SELLER_CENTER_NOT_ELIGIBLE` menjaga isolasi Admin vs Seller.

### Negative Consequences

- **Sensitif terhadap eksekusi ganda di sisi klien**: Karena tiket bersifat sekali pakai, pemrosesan yang tidak idempoten dapat menghasilkan `401 SSO_TOKEN_INVALID`; module-scoped single-flight menghindari exchange ganda saat React StrictMode.
- **Memerlukan JavaScript aktif di halaman `/sso`**: Karena URL fragment hanya dapat dibaca di sisi browser (`window.location.hash`), halaman penerima `/sso` tidak bisa memproses penukaran tiket murni di *Server-Side Rendering (SSR)*.
- **Ketergantungan pada Redis**: Jika Redis tidak tersedia, transisi SSO gagal (meskipun login manual di Portal B2B tetap dapat dipakai sebagai fallback).

---

## Pros and Cons of the Options

### Opsi 1: Wildcard Cookie (`Domain=.larisin.com`)

- **Baik, karena** tidak memerlukan endpoint handoff maupun halaman `/sso`.
- **Buruk, karena** melanggar isolasi sesi B2C vs B2B (*cross-context session bleed*), menonaktifkan proteksi cookie `__Host-`, dan membuat login/logout di satu portal menimpa sesi portal lain.

### Opsi 2: Tiket di Query Parameter (`?token=...`)

- **Baik, karena** dapat dibaca oleh SSR maupun Next.js Server Component.
- **Buruk, karena** token langsung tercatat dalam plaintext di Nginx/Cloudflare access logs, APM traces, serta rawan bocor lewat header `Referer` jika halaman memuat aset eksternal.

### Opsi 3: One-Time Redis Ticket via URL Hash Fragment (Dipilih)

- **Baik, karena** menjaga kerahasiaan tiket dari log jaringan, mempertahankan isolasi cookie `__Host-` per origin, dan melindungi dari replay serta Open Redirect. Lua `GET`+`DEL` memastikan konsumsi tiket atomik.
- **Buruk, karena** membutuhkan penanganan khusus di klien (single-flight StrictMode + `history.replaceState`) dan JavaScript aktif pada halaman penerima.
