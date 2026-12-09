---
title: Alur Single Sign-On (SSO Handoff B2C ke B2B)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/sso-auth.service.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/core/auth/portal-policy.ts
---

# Alur Single Sign-On (SSO Handoff B2C ke B2B)

Dokumen ini menjelaskan arsitektur **SSO Handoff** saat pengguna yang sudah terautentikasi di **B2C Storefront** berpindah ke **B2B Seller Center** tanpa perlu login ulang. Mekanisme ini memakai tiket sekali pakai (*one-time cryptographic ticket*) berumur 60 detik di Redis, terikat pada sesi sumber bila tersedia, pengiriman token lewat **URL hash fragment (`#token=`)**, *allowlist* tujuan redirect `next`, dan penegakan **Strict Portal Segregation** untuk memblokir akun Admin/Staf Platform.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mengikuti standar Shopee & Tokopedia, pembeli yang juga memiliki toko (atau ingin membuka toko via `/onboarding`) dapat berpindah dari Storefront B2C ke Seller Center B2B dalam 1 klik tanpa mengetik ulang kata sandi atau OTP, sambil tetap menjaga isolasi cookie dan audience JWT antar-domain/portal.
- **Aktor Terlibat**:
  - **Customer / Vendor Owner / Vendor Staff**: Pengguna sah yang diperbolehkan mengakses Seller Center.
  - **Platform Admin / Staf (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, atau pemilik permission admin platform)**: **Diblokir keras** oleh *Strict Portal Segregation* (`403 SELLER_CENTER_NOT_ELIGIBLE`).
  - **B2C Storefront & B2B Seller Center (Frontend Apps)**: Bertukar tiket SSO melalui URL fragment `#token=...&next=...`.
- **Prakondisi**:
  - Pengguna sudah login di B2C Storefront (memiliki Access Token dan sesi `sid` valid untuk `JwtAuthGuard` pada `POST /api/v1/auth/sso-handoff`).
  - Env `SELLER_CENTER_URL` atau `B2B_FRONTEND_URL` dikonfigurasi (fallback default: `'http://localhost:4000'`).
  - Endpoint `sso-handoff` hanya menerima konteks `b2c-storefront`; endpoint `sso-verify` memaksa penerbitan cookie untuk `b2b-portal` pada server.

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
        Auth->>Redis: SET sso:{token} { userId, target, sourceSessionJti, sessionGroupId } (TTL 60 detik)
        Auth->>Auth: Validasi next terhadap allowlist ["/", "/onboarding", "/settings/verification"]
        Auth-->>B2C: 200 OK { ssoToken, redirectUrl: "{SELLER_CENTER_URL}/sso#token={token}&next={safeNext}" }
    end

    B2C->>B2B: Redirect browser ke redirectUrl (token di URL hash #token=...)
    Note over B2B: Hash fragment TIDAK pernah dikirim ke server HTTP / access log / header Referer

    B2B->>B2B: Tolak ?token=; baca hash lalu bersihkan URL
    B2B->>Ctrl: POST /api/v1/auth/sso-verify { ssoToken } (server memaksa app b2b-portal)
    Ctrl->>Auth: ssoExchange(ssoToken)
    Auth->>Redis: Lua GET + DEL atomik untuk sso:{token}
    alt Tiket Tidak Ada / Kedaluwarsa (> 60s) / Sudah Dipakai
        Auth-->>B2B: 401 SSO_TOKEN_INVALID
    else Tiket Valid
        Auth->>Auth: Validasi sesi sumber (jika ada), muat claims terbaru & cek user aktif + Strict Portal Segregation
        Auth->>Auth: issueTokens(claims, "b2b-portal", sessionGroupId)
        Auth->>Auth: Record SSO_EXCHANGE_SUCCESS / SSO_EXCHANGE_FAILED
        Ctrl->>B2B: Set-Cookie lrs_b2b_at, lrs_b2b_rt, lrs_b2b_sid + 200 OK { user }
        B2B-->>User: Navigasi ke halaman safeNext (misal / atau /onboarding)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tahap 1: Pembuatan Tiket SSO (`POST /api/v1/auth/sso-handoff`)

1. Dilindungi `JwtAuthGuard`; controller menolak konteks app selain `b2c-storefront` dan memvalidasi `SsoHandoffDto`. Menerima body opsional `{ target?: 'seller-center', next?: string }`.
2. **Strict Portal Segregation**: Memuat claims terbaru via `claimsService.build(userId)` dan mengevaluasi `isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)`. Jika `true`, langsung melempar **`403 Forbidden`** dengan kode **`SELLER_CENTER_NOT_ELIGIBLE`**.
3. **Generasi Tiket Entropi Tinggi**:
   - `token = randomBytes(32).toString('base64url')` (256-bit CSPRNG, aman untuk URL tanpa karakter `+`, `/`, `=`).
   - Memastikan sesi sumber masih aktif bila tersedia, lalu menyimpan `userId`, `target`, `sourceSessionJti`, dan `sessionGroupId` pada key Redis `sso:{token}` dengan TTL **60 detik**.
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
2. Mengonsumsi payload Redis melalui skrip Lua yang membaca dan menghapus tiket secara atomik. Jika tidak ditemukan → **`401 Unauthorized`** dengan kode **`SSO_TOKEN_INVALID`**.
3. Jika tiket terikat sesi sumber, memvalidasi sesi itu masih aktif. Kemudian memuat ulang `claims` dan memeriksa status user. Sesi tidak valid menghasilkan `401 SSO_TOKEN_INVALID`; user tidak ditemukan/nonaktif menghasilkan `401 UNAUTHORIZED`.
4. **Pertahanan Berlapis (Defense-in-Depth)**: Mengecek kembali `isPlatformAdminOrStaff()` pada tahap penukaran (antisipasi jika peran akun diubah menjadi admin dalam jendela 60 detik) → `403 SELLER_CENTER_NOT_ELIGIBLE`.
5. Menerbitkan pasangan token baru dengan `app = 'b2b-portal'` (`aud: 'larisin:portal'`).
6. `AuthController` memaksa app `b2b-portal`, menulis 3 cookie sesi B2B, meredaksi access/refresh token dari JSON, dan mengembalikan `200 OK` berisi profil lengkap + claims user. Header `x-client-app` tidak menentukan target cookie pada endpoint ini.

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
| Tiket SSO kedaluwarsa (> 60 detik) atau sudah dipakai sebelumnya | Skrip konsumsi atomik tidak menemukan `sso:{token}` | `401 SSO_TOKEN_INVALID` | Frontend Seller Center mengarahkan user ke halaman login biasa |
| Payload JSON pada `sso:{token}` korup | Ditangkap oleh `try/catch` | `401 SSO_TOKEN_INVALID` | Key sudah dikonsumsi |
| User dinonaktifkan antara `sso-handoff` dan `sso-verify` | Pemeriksaan `!user || !user.isActive` menolak penukaran | `401 UNAUTHORIZED` | Sesi B2B tidak diterbitkan |
| Header `x-client-app` pada `sso-verify` hilang atau berbeda | Controller tetap memaksa `app = 'b2b-portal'`; header tidak menentukan prefix cookie | `200 OK` jika tiket sah | Frontend boleh menyertakan header untuk konsistensi, tetapi backend tidak bergantung padanya |

Tiket dikonsumsi oleh skrip Lua Redis yang menjalankan `GET` dan `DEL` dalam satu operasi atomik. Untuk tiket tidak ada, kedaluwarsa, rusak, atau sudah digunakan, kontrak runtime mengembalikan `401 SSO_TOKEN_INVALID`. Guard frontend terhadap double effect tetap disarankan untuk mencegah request duplikat dan UX error yang tidak perlu, tetapi jaminan sekali-pakai ditegakkan backend.

---

## 5. Concurrency & Race Conditions

1. **React StrictMode Double Effect pada Halaman `/sso`**:
   - Halaman host B2B berbagi satu promise module-scoped (`activeHandoffSession`) untuk tiket yang sama, sehingga invokasi effect ganda tidak menjalankan exchange dua kali.
   - Token query ditolak; token fragment dibersihkan melalui `history.replaceState` sebelum request exchange.
2. **Double-Redeem Paralel**:
   - Lua `GET` + `DEL` memastikan hanya satu request yang memperoleh payload tiket.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: `ssoHandoff` mencatat `SSO_HANDOFF_INITIATED`; exchange mencatat `SSO_EXCHANGE_SUCCESS` atau `SSO_EXCHANGE_FAILED`, termasuk metadata request.
- **Domain Events**: Tidak ada event `EventEmitter2` yang dipancarkan oleh alur SSO.
- **Sinyal Monitoring Produksi**:
  - Pantau tingkat error `401 SSO_TOKEN_INVALID` pada `/api/v1/auth/sso-verify` (lonjakan dapat menandakan replay, double-submit, atau latensi jaringan > 60 detik).
  - Pantau `403 SELLER_CENTER_NOT_ELIGIBLE` untuk memastikan kebijakan *Strict Portal Segregation* berjalan efektif.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Panduan Integrasi Frontend B2B SSO: [B2B SSO Handoff](../60-frontend-integration/b2b-sso-handoff.md)
- Dual Role Customer ↔ Vendor & Portal Segregation: [Dual-Role Customer & Vendor](./dual-role-customer-vendor.md)
- Keputusan Arsitektur SSO Ticket: [ADR-0007 SSO Ticket Handoff](../90-decisions/ADR-0007-sso-ticket-handoff.md)
