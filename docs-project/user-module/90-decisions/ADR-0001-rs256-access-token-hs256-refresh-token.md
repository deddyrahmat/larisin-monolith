---
title: "ADR-0001: Strategi Penandatanganan JWT HS256 (Access & Refresh) dengan Refresh Token Rotation di Monolith"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.module.ts
  - src/modules/auth/service/token.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/auth-cookie.service.ts
---

# ADR-0001: Strategi Penandatanganan JWT HS256 (Access & Refresh) dengan Refresh Token Rotation di Monolith

> [!NOTE] Evolusi dari Rancangan Era Microservices
> Nama file ADR ini (`ADR-0001-rs256-access-token-hs256-refresh-token.md`) dipertahankan agar seluruh tautan historis tetap valid. Pada era *polyrepo microservices* awal, Access Token dirancang menggunakan kunci asimetris **RS256** agar service eksternal dapat memverifikasi token cukup dengan Public Key. Setelah konsolidasi menjadi **Modular Monolith** (satu proses Node.js dengan `AuthModule` terpusat), implementasi produksi saat ini menggunakan **HS256 dengan dua secret terpisah (`JWT_SECRET` untuk Access Token 15 menit dan `JWT_REFRESH_SECRET` untuk Refresh Token 30 hari)** dipadukan dengan **Refresh Token Rotation (RTR) stateful di Redis**.

---

## Context and Problem Statement

Larisin Monolith memproses ribuan request terautentikasi per menit lintas dua portal web (`b2c-storefront` dan `b2b-portal`) serta klien mobile. Sistem memerlukan mekanisme autentikasi yang:

- Memverifikasi Access Token secara *stateless* (< 0.1 ms, zero database lookup) di setiap request HTTP.
- Mampu mencabut sesi pengguna secara paksa saat logout, ganti kata sandi, atau indikasi pencurian token (*token theft*).
- Mudah dikelola secret-nya pada deployment modular monolith tanpa kompleksitas manajemen rotasi pasangan file PEM RSA (private/public key) dan distribusi JWKS di awal pertumbuhan tim.

---

## Decision Drivers

- **Latensi verifikasi sangat rendah**: Tidak ada query PostgreSQL atau Redis pada validasi Access Token normal.
- **Deteksi pencurian Refresh Token**: Refresh token yang sudah dipakai tidak boleh bisa diputar ulang oleh penyerang.
- **Toleransi *race condition* multi-tab**: Request refresh paralel dari beberapa tab browser dalam selisih beberapa detik tidak boleh secara keliru mengunci pengguna sah.
- **Kesederhanaan operasional di Modular Monolith**: Semua modul berada dalam satu *trust boundary* dan satu proses runtime sehingga verifikasi token terpusat di `JwtAuthGuard` milik `AuthModule`.

---

## Considered Options

- **Opsi 1**: Simetris HS256 dengan dua secret terpisah (`JWT_SECRET` 15m + `JWT_REFRESH_SECRET` 30d) + Refresh Token Rotation (`jti` di Redis + 30s grace window).
- **Opsi 2**: Asimetris RS256 untuk Access Token (15m) + Simetris HS256 untuk Refresh Token (30d).
- **Opsi 3**: Opaque Session ID stateful di Redis untuk setiap request HTTP (tanpa JWT).

---

## Decision Outcome

Opsi terpilih untuk implementasi berjalan di Larisin Monolith: **Opsi 1 (HS256 Dual-Secret + Refresh Token Rotation berbasis Redis)**.

### Detail Implementasi Berjalan (`src/modules/auth/`)

1. **Access Token (HS256, 15 menit)**:
   - Ditandatangani via `JwtModule.registerAsync` menggunakan `JWT_SECRET`.
   - Payload: `{ sub, email, primaryRole, global_permissions, tenant_permissions, aud, typ: 'access' }`.
   - Nilai `aud` dibedakan tegas: `larisin:storefront` (B2C) vs `larisin:portal` (B2B).
2. **Refresh Token (HS256, 30 hari)**:
   - Ditandatangani menggunakan secret terpisah `JWT_REFRESH_SECRET`.
   - Payload: `{ sub, aud, typ: 'refresh', jti }` dengan `jti` acak 16-byte hex (`randomBytes(16).toString('hex')`).
3. **Refresh Token Rotation (RTR) dan Deteksi Reuse (`AuthSessionStore`)**:
   - Sesi aktif disimpan di Redis pada `auth:session:{userId}:{jti}` (TTL 30 hari) dan didaftarkan ke Redis Set `auth:user_sessions:{userId}`.
   - Saat rotasi (`validateAndRotateRefreshToken`), `oldJti` dihapus, `newJti` disimpan, dan `oldJti` ditandai pada `auth:session:rotated:{userId}:{oldJti}` selama **30 detik** (*grace window* untuk toleransi *race condition* multi-tab).
   - Jika `oldJti` dipakai lagi **di luar grace window 30 detik**, sistem menganggap terjadi *Token Theft* dan langsung mencabut **seluruh sesi** pengguna (`revokeAllUserSessions`).

### Positive Consequences

- **Kinerja optimal & ukuran token ringkas**: Signature HS256 jauh lebih kecil (~200–350 bytes) dan lebih cepat dihitung dibanding RS256 (~800+ bytes), menjaga ukuran header cookie tetap ringan.
- **Keamanan anti-replay kuat**: Refresh Token Rotation + reuse detection otomatis menutup kebocoran Refresh Token secara seketika, sementara grace window 30 detik mencegah *false-positive logout* saat dua tab menyegarkan token bersamaan.
- **Konfigurasi CI/CD & lokal sederhana**: Cukup mengelola dua environment variable (`JWT_SECRET`, `JWT_REFRESH_SECRET`) tanpa manajemen file PEM atau endpoint JWKS.

### Negative Consequences

- **Jendela staleness Access Token hingga 15 menit**: Karena Access Token diverifikasi *stateless*, pencabutan sesi di Redis baru menghentikan perpanjangan token setelah Access Token 15 menit kedaluwarsa (kecuali digabungkan dengan *access token denylist* di masa depan).
- **Shared secret trust boundary**: Siapa pun yang memegang `JWT_SECRET` dapat menandatangani sekaligus memverifikasi Access Token. Ini aman di dalam satu proses monolith, tetapi **tidak aman** jika di masa depan ada microservice eksternal atau Edge Worker pihak ketiga yang hanya boleh memverifikasi token.
- **Fallback secret di kode default**: `auth.module.ts` dan `token.service.ts` masih menyediakan default string fallback jika env var tidak diisi; di produksi, CI/CD wajib memvalidasi bahwa `JWT_SECRET` dan `JWT_REFRESH_SECRET` terisi dengan entropi tinggi (≥ 32 byte acak).

### Revisit Triggers (Kapan Harus Migrasi Kembali ke RS256 / EdDSA)

Keputusan ini **wajib ditinjau ulang** dan di-upgrade ke asimetris **RS256 atau EdDSA (Ed25519)** dengan endpoint `/.well-known/jwks.json` apabila salah satu kondisi berikut terpenuhi:

1. Ada service independen di luar `larisin-monolith` (misalnya Cloudflare Worker, API Gateway mandiri, atau microservice Go/Python baru) yang perlu memverifikasi Access Token tanpa membagi *signing secret*.
2. Kepatuhan audit eksternal (ISO 27001 / PCI-DSS) mewajibkan rotasi kunci berkala berbasis `kid` (Key ID) dan pemisahan peran *signer* vs *verifier*.

---

## Pros and Cons of the Options

### Opsi 1: HS256 Dual-Secret + Refresh Token Rotation (Dipilih)

- **Baik, karena** sangat cepat, ukuran cookie kecil, dan tidak memerlukan manajemen file kunci asimetris di fase modular monolith.
- **Baik, karena** pemisahan `JWT_SECRET` dan `JWT_REFRESH_SECRET` membatasi dampak jika salah satu secret perlu dirotasi.
- **Baik, karena** RTR dengan grace window 30 detik memberi perlindungan anti-pencurian token sekaligus pengalaman multi-tab yang mulus.
- **Buruk, karena** tidak cocok untuk verifikasi *zero-trust* oleh layanan eksternal di luar monolith.

### Opsi 2: Asimetris RS256 Access Token + HS256 Refresh Token

- **Baik, karena** kunci publik dapat dibagikan bebas tanpa risiko pemalsuan token, standar OIDC/JWKS.
- **Buruk, karena** di dalam satu proses monolith yang seluruh guard-nya mengimpor `AuthModule`, kompleksitas manajemen pasangan kunci PEM, rotasi `kid`, dan ukuran cookie yang lebih besar belum memberikan manfaat sepadan.

### Opsi 3: Opaque Session ID Stateful di Redis

- **Baik, karena** pencabutan sesi instan (0 detik *staleness*) dan ukuran cookie minimal.
- **Buruk, karena** setiap request API (termasuk katalog dan baca profil) wajib melakukan network round-trip ke Redis, menjadikan Redis *hard dependency* pada jalur panas (*hot path*) seluruh endpoint.
