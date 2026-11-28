---
title: Alur Single Sign-On (SSO Handoff B2C ke B2B)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.service.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/core/auth/portal-policy.ts
---

# Alur Single Sign-On (SSO Handoff B2C ke B2B)

Dokumen ini menjelaskan arsitektur **SSO Handoff** saat pengguna yang sudah terautentikasi di **B2C Storefront** berpindah ke **B2B Seller Center** tanpa perlu login ulang. Mekanisme ini memakai tiket sekali pakai (*one-time cryptographic ticket*) berumur 60 detik di Redis, pengiriman token lewat **URL hash fragment (`#token=`)**, *allowlist* tujuan redirect `next`, dan penegakan **Strict Portal Segregation** untuk memblokir akun Admin/Staf Platform.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mengikuti standar Shopee & Tokopedia, pembeli yang juga memiliki toko (atau ingin membuka toko via `/onboarding`) dapat berpindah dari Storefront B2C ke Seller Center B2B dalam 1 klik tanpa mengetik ulang kata sandi atau OTP, sambil tetap menjaga isolasi cookie dan audience JWT antar-domain/portal.
- **Aktor Terlibat**:
  - **Customer / Vendor Owner / Vendor Staff**: Pengguna sah yang diperbolehkan mengakses Seller Center.
  - **Platform Admin / Staf (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, atau pemilik permission admin platform)**: **Diblokir keras** oleh *Strict Portal Segregation* (`403 SELLER_CENTER_NOT_ELIGIBLE`).
  - **B2C Storefront & B2B Seller Center (Frontend Apps)**: Bertukar tiket SSO melalui URL fragment `#token=...&next=...`.
- **Prakondisi**:
  - Pengguna sudah login di B2C Storefront (memiliki Access Token valid untuk `JwtAuthGuard` pada `POST /api/v1/auth/sso-handoff`).
  - Env `SELLER_CENTER_URL` atau `B2B_FRONTEND_URL` dikonfigurasi (fallback default: `'http://localhost:4000'`).
  - Pada tahap `POST /api/v1/auth/sso-verify`, Seller Center mengirim header `x-client-app: b2b-portal` agar cookie yang ditulis adalah cookie portal B2B (`lrs_b2b_*` / `__Host-lrs_b2b_*`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Customer / Seller (di B2C Storefront)
    participant B2C as Web Storefront (B2C)
    participant Ctrl as AuthController
    participant Auth as AuthService
    participant Redis as Redis DB 0
    participant B2B as Seller Center (B2B Portal)

    User->>B2C: Klik "Seller Center" / "Buka Toko"
    B2C->>Ctrl: POST /api/v1/auth/sso-handoff { target: "seller-center", next?: "/onboarding" }
    Note right of Ctrl: Dilindungi JwtAuthGuard (Sesi B2C)
    Ctrl->>Auth: ssoHandoff(userId, target, next)
    Auth->>Auth: claimsService.build(userId)
    alt isPlatformAdminOrStaff(primaryRole, global_permissions) === true
        Auth-->>B2C: 403 SELLER_CENTER_NOT_ELIGIBLE
    else Eligible (Customer / Vendor)
        Auth->>Auth: token = randomBytes(32).toString("base64url")
        Auth->>Redis: SET sso:{token} { userId, target } (TTL 60 detik)
        Auth->>Auth: Validasi next terhadap allowlist ["/", "/onboarding", "/settings/verification"]
        Auth-->>B2C: 200 OK { ssoToken, redirectUrl: "{SELLER_CENTER_URL}/sso#token={token}&next={safeNext}" }
    end

    B2C->>B2B: Redirect browser ke redirectUrl (token di URL hash #token=...)
    Note over B2B: Hash fragment TIDAK pernah dikirim ke server HTTP / access log / header Referer

    B2B->>B2B: Baca token & next dari window.location.hash, lalu hapus hash via history.replaceState
    B2B->>Ctrl: POST /api/v1/auth/sso-verify { ssoToken } (Header x-client-app: b2b-portal)
    Ctrl->>Auth: ssoExchange(ssoToken)
    Auth->>Redis: GET sso:{token} & DEL sso:{token}
    alt Tiket Tidak Ada / Kedaluwarsa (> 60s) / Sudah Dipakai
        Auth-->>B2B: 401 INVALID_TOKEN
    else Tiket Valid
        Auth->>Auth: claimsService.build(userId) & cek user.isActive + Strict Portal Segregation
        Auth->>Auth: issueTokens(claims, "b2b-portal") (aud: "larisin:portal")
        Ctrl->>B2B: Set-Cookie lrs_b2b_at, lrs_b2b_rt, lrs_b2b_sid + 200 OK { user }
        B2B-->>User: Navigasi ke halaman safeNext (misal / atau /onboarding)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tahap 1: Pembuatan Tiket SSO (`POST /api/v1/auth/sso-handoff`)

1. Dilindungi `JwtAuthGuard`. Menerima body opsional `{ target?: 'seller-center', next?: string }`.
2. **Strict Portal Segregation**: Memuat claims terbaru via `claimsService.build(userId)` dan mengevaluasi `isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)`. Jika `true`, langsung melempar **`403 Forbidden`** dengan kode **`SELLER_CENTER_NOT_ELIGIBLE`**.
3. **Generasi Tiket Entropi Tinggi**:
   - `token = randomBytes(32).toString('base64url')` (256-bit CSPRNG, aman untuk URL tanpa karakter `+`, `/`, `=`).
   - Disimpan di Redis pada key `sso:{token}` dengan nilai `JSON.stringify({ userId, target })` dan TTL **60 detik**.
4. **Perlindungan Open Redirect (`SSO_NEXT_ALLOWLIST`)**:
   - Hanya path yang terdaftar di allowlist yang diterima:

     ```ts
     const SSO_NEXT_ALLOWLIST = ['/', '/onboarding', '/settings/verification'];
     ```

   - Jika `next` tidak ada dalam daftar (termasuk URL eksternal seperti `https://evil.com`), sistem otomatis menormalkannya ke `'/'`.
5. **Konstruksi URL Hash Fragment**:
   - Base URL diambil dari `process.env.SELLER_CENTER_URL || process.env.B2B_FRONTEND_URL || 'http://localhost:4000'` (trailing slash dihapus).
   - Format `redirectUrl`:

     ```text
     ${sellerCenterBaseUrl}/sso#token=${token}&next=${encodeURIComponent(safeNext)}
     ```

   - **Mengapa `#token=` (Hash Fragment), bukan `?token=` (Query String)?** Menurut RFC 3986, bagian setelah `#` hanya diproses oleh browser di sisi klien dan **tidak pernah dikirim** ke server CDN, proxy, access log Nginx/Cloudflare, maupun header `Referer` pihak ketiga — mencegah kebocoran tiket SSO secara tidak sengaja.

### 3.2 Tahap 2: Penukaran Tiket SSO (`POST /api/v1/auth/sso-verify`)

1. Endpoint publik (tanpa `JwtAuthGuard`, karena pengguna belum punya sesi B2B). Menerima `{ ssoToken: string }`.
2. Mengambil payload dari Redis `sso:{token}` dan segera menghapusnya agar tiket hanya berlaku satu kali. Jika tidak ditemukan → **`401 Unauthorized`** dengan kode **`INVALID_TOKEN`**.
3. Memuat ulang `claims` dan memeriksa status user di PostgreSQL (`user && user.isActive`). Jika nonaktif → `401 UNAUTHORIZED`.
4. **Pertahanan Berlapis (Defense-in-Depth)**: Mengecek kembali `isPlatformAdminOrStaff()` pada tahap penukaran (antisipasi jika peran akun diubah menjadi admin dalam jendela 60 detik) → `403 SELLER_CENTER_NOT_ELIGIBLE`.
5. Menerbitkan pasangan token baru dengan `app = 'b2b-portal'` (`aud: 'larisin:portal'`).
6. `AuthController` menulis 3 cookie sesi berdasarkan `resolveClientApp(request)` (pastikan Seller Center mengirim `x-client-app: b2b-portal`), menghapus `accessToken` & `refreshToken` dari JSON body, dan mengembalikan `200 OK` berisi profil + claims user.

> [!NOTE] Contoh Respons `POST /api/v1/auth/sso-handoff`
> ```json
> {
>   "success": true,
>   "statusCode": 200,
>   "message": "SSO Handoff URL generated",
>   "data": {
>     "ssoToken": "k9Xf2...43-char-base64url",
>     "redirectUrl": "http://localhost:4000/sso#token=k9Xf2...43-char-base64url&next=%2Fonboarding"
>   },
>   "error": null,
>   "meta": {
>     "timestamp": "2026-11-23T16:30:00.000Z",
>     "path": "/api/v1/auth/sso-handoff",
>     "requestId": "req-sso-1",
>     "durationMs": 14
>   }
> }
> ```

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Admin/Staf Platform memanggil `POST /auth/sso-handoff` | Ditolak oleh `isPlatformAdminOrStaff()` sebelum membuat tiket | `403 SELLER_CENTER_NOT_ELIGIBLE` | Tidak ada tiket di Redis |
| Nilai `next` di luar allowlist (misal `https://phishing.site` atau `/admin`) | Diabaikan dan jatuh kembali ke `safeNext = '/'` | `200 OK` (`next=%2F`) | Serangan *Open Redirect* dicegah |
| Tiket SSO kedaluwarsa (> 60 detik) atau sudah dipakai sebelumnya | Lookup `sso:{token}` mengembalikan `null` | `401 INVALID_TOKEN` | Frontend Seller Center mengarahkan user ke halaman login biasa |
| Payload JSON pada `sso:{token}` korup | Ditangkap oleh `try/catch` | `401 INVALID_TOKEN` | Key sudah dihapus |
| User dinonaktifkan antara `sso-handoff` dan `sso-verify` | Pemeriksaan `!user || !user.isActive` menolak penukaran | `401 UNAUTHORIZED` | Sesi B2B tidak diterbitkan |
| Seller Center lupa mengirim header `x-client-app: b2b-portal` saat `sso-verify` | `issueTokens` tetap memakai `aud: 'larisin:portal'`, tetapi `AuthController` menulis cookie ke prefix default `lrs_b2c_*`! | `200 OK` lalu request B2B berikutnya gagal `401` | Frontend Seller Center **wajib** menyertakan header `x-client-app: b2b-portal` |

> [!WARNING] Implementation Note: Konsumsi Tiket Masih Sekuensial (`GET` + `DEL`), Belum Atomik `GETDEL`
> Pada `AuthService.ssoExchange()` (`src/modules/auth/auth.service.ts` baris 375–376), kode saat ini menjalankan:
> ```ts
> const raw = await this.redis.get(`sso:${token}`);
> if (raw) await this.redis.del(`sso:${token}`);
> ```
> Meskipun dalam praktik normal tiket langsung hangus dalam hitungan milidetik, dua request paralel yang tiba bersamaan (*double-mount* React StrictMode atau serangan replay serentak) secara teoritis bisa sama-sama membaca nilai sebelum `DEL` selesai. Rekomendasi perbaikan teknis adalah menggantinya menjadi perintah atomik Redis `GETDEL` (`client.getdel(...)`) agar jaminan *strictly one-time use* bersifat atomik di level Redis. Selain itu, meskipun `ErrorCode.SSO_TOKEN_INVALID` tersedia di enum, kode runtime saat ini melempar `ErrorCode.INVALID_TOKEN` (`401`).

---

## 5. Concurrency & Race Conditions

1. **React StrictMode Double Effect pada Halaman `/sso`**:
   - Di mode development React/Next.js, `useEffect` pada halaman `/sso` bisa terpanggil 2 kali berturut-turut. Panggilan pertama menukar tiket dan menghapus `sso:{token}`; panggilan kedua menerima `401 INVALID_TOKEN`.
   - **Mitigasi Frontend**: Gunakan `useRef` guard (`hasExchangedRef.current`) pada halaman `/sso` dan segera bersihkan hash URL (`window.history.replaceState(null, '', '/sso')`) sebelum memanggil `POST /api/v1/auth/sso-verify`.
2. **Double-Redeem Paralel**:
   - Lihat *Implementation Note* di atas mengenai rencana peningkatan `GET` + `DEL` menjadi atomik `GETDEL`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Saat ini `ssoHandoff` dan `ssoExchange` belum mencatat entri khusus di `SecurityAuditService`.
- **Domain Events**: Tidak ada event `EventEmitter2` yang dipancarkan oleh alur SSO.
- **Sinyal Monitoring Produksi**:
  - Pantau tingkat error `401 INVALID_TOKEN` pada `/api/v1/auth/sso-verify` (lonjakan dapat menandakan masalah React double-submit atau latensi jaringan > 60 detik).
  - Pantau `403 SELLER_CENTER_NOT_ELIGIBLE` untuk memastikan kebijakan *Strict Portal Segregation* berjalan efektif.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Panduan Integrasi Frontend B2B SSO: [B2B SSO Handoff](../60-frontend-integration/b2b-sso-handoff.md)
- Dual Role Customer ↔ Vendor & Portal Segregation: [Dual-Role Customer & Vendor](./dual-role-customer-vendor.md)
- Keputusan Arsitektur SSO Ticket: [ADR-0007 SSO Ticket Handoff](../90-decisions/ADR-0007-sso-ticket-handoff.md)
