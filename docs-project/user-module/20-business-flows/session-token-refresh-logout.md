---
title: Alur Manajemen Sesi, Token Refresh & Logout
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/auth/service/token.service.ts
  - src/modules/auth/service/session-logout.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/optional-jwt-auth.guard.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
---

# Alur Manajemen Sesi, Token Refresh & Logout

Dokumen ini menjelaskan arsitektur manajemen sesi pada Larisin: struktur **Dual-Token HS256**, pemisahan sesi antar-portal menggunakan **3-Cookie Model**, pengecekan sesi senyap tanpa error 401 (**Zero-401 Silent Session Probe**), **Refresh Token Rotation (RTR)** dengan *grace window* 30 detik dan deteksi pencurian token, hingga mekanisme **Logout** (`current` vs `all`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjaga pengalaman pengguna tetap mulus (*stay logged in* hingga 30 hari tanpa sering login ulang), melindungi kredensial web dari serangan XSS melalui cookie `HttpOnly`, memisahkan sesi B2C Storefront dan B2B Seller/Admin Portal secara ketat, serta mendeteksi penyalahgunaan refresh token curian secara otomatis.
- **Aktor Terlibat**:
  - **Klien Web (`b2c-storefront` / `b2b-portal`)**: Mengandalkan cookie `HttpOnly` otomatis + header `x-client-app`.
  - **Klien Mobile (`x-client-type: mobile`)**: Mengirim Access Token via header `Authorization: Bearer <token>` dan Refresh Token melalui body `{ "refreshToken": "..." }`.
  - **Edge Middleware / Frontend Router**: Memanfaatkan cookie penanda `_sid` dan endpoint `GET /api/v1/auth/session` untuk mengetahui status login tanpa menghasilkan noise HTTP 401 di konsol browser.
- **Prakondisi**:
  - Pengguna telah terautentikasi (melalui login kata sandi, login OTP, atau SSO exchange).
  - Secret penandatanganan dikonfigurasi di environment:
    - `JWT_SECRET` untuk Access Token.
    - `JWT_REFRESH_SECRET` untuk Refresh Token.
    - Di production, keduanya wajib tersedia, berbeda, dan masing-masing minimal 32 byte; aplikasi gagal saat startup bila konfigurasi tidak valid. Fallback pengembangan hanya tersedia di luar production.
  - Header `x-client-app` menentukan konteks aplikasi (`resolveClientApp`):
    - `'b2c-storefront'` (default): `aud = 'larisin:storefront'`, prefix cookie `lrs_b2c`.
    - `'b2b-portal'`: `aud = 'larisin:portal'`, prefix cookie `lrs_b2b`.

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Zero-401 Silent Session Probe (`GET /api/v1/auth/session`)

```mermaid
sequenceDiagram
    autonumber
    actor Browser as Browser / Frontend App
    participant Guard as OptionalJwtAuthGuard
    participant Ctrl as AuthController
    participant Auth as AuthService / TokenService
    participant Cookie as AuthCookieService

    Browser->>Guard: GET /api/v1/auth/session (Cookies otomatis)
    Guard->>Guard: Verifikasi Bearer atau Access Cookie (tanpa lempar 401)
    Guard->>Ctrl: request.user (ada atau undefined)
    Note right of Ctrl: Set Cache-Control: no-store & Vary: Cookie

    alt Access Token Valid dan sesi sid masih aktif (request.user ada)
        Ctrl->>Auth: getCurrentUser(user.sub)
        opt Cookie _sid hilang
            Ctrl->>Cookie: writeSessionHint(res, app)
        end
        Ctrl-->>Browser: 200 OK { authenticated: true, user }
    else Access Token Tidak Ada / Kedaluwarsa / sid Dicabut
        Ctrl->>Cookie: readRefresh(req, app) || cookies["refresh_token"]
        alt Refresh Cookie Tidak Ada (Pengunjung Guest)
            opt Stale _sid masih ada
                Ctrl->>Cookie: clear(res, app)
            end
            Ctrl-->>Browser: 200 OK { authenticated: false, user: null } (0 Query DB)
        else Refresh Cookie Ada
            Ctrl->>Auth: refreshSessionWithUser(refreshToken, app)
            alt Rotasi Sukses
                Ctrl->>Cookie: write(res, app, newTokens)
                Ctrl-->>Browser: 200 OK { authenticated: true, user }
            else Rotasi Gagal / Token Dicabut
                Ctrl->>Cookie: clear(res, app)
                Ctrl-->>Browser: 200 OK { authenticated: false, user: null }
            end
        end
    end
```

### 2.2 Refresh Token Rotation & Deteksi Pencurian Token (`POST /api/v1/auth/refresh`)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Frontend / Mobile
    participant Ctrl as AuthController
    participant Tok as TokenService
    participant Store as AuthSessionStore (Redis)
    participant Claims as AuthClaimsService (DB)
    participant Cookie as AuthCookieService

    Client->>Ctrl: POST /api/v1/auth/refresh (Cookie _rt atau body.refreshToken)
    Ctrl->>Tok: refreshAccessToken(refreshToken, app)
    Tok->>Tok: jwtService.verifyAsync(refreshToken, JWT_REFRESH_SECRET)
    Tok->>Tok: Cek typ === "refresh", aud === CLIENT_APPS[app].aud, jti ada
    Tok->>Tok: Generate newJti = randomBytes(16).toString("hex")
    Tok->>Store: validateAndRotateRefreshToken(sub, oldJti, newJti)

    alt auth:session:{userId}:{oldJti} ADA (Rotasi Normal)
        Store->>Store: Rotasi atomik: DEL oldKey, SET rotatedKey (TTL 30s), SADD rotated index, SET predecessor, SET newKey (30d), SADD newJti
        Store-->>Tok: true
        Tok->>Claims: loadUserWithClaims(sub)
        Tok-->>Ctrl: { accessToken, refreshToken } (baru)
        alt Web
            Ctrl->>Cookie: write(res, app, tokens)
            Ctrl-->>Client: 200 OK { message: "Token berhasil diperbarui" }
        else Mobile
            Ctrl-->>Client: 200 OK { accessToken, refreshToken, expiresIn: 900 }
        end
    else oldKey HILANG tetapi mapping grace ada dan target sesi masih aktif
        Store-->>Tok: true (sesi grace baru disimpan)
        Tok->>Claims: loadUserWithClaims(sub)
        Tok-->>Client: 200 OK (Token baru)
    else Keduanya TIDAK ADA (Reuse / Pencurian Token Terdeteksi)
        Store->>Store: revokeAllUserSessions(userId) (Cabut SEMUA sesi!)
        Store-->>Tok: false
        Tok-->>Ctrl: Throw 401 INVALID_TOKEN
        Ctrl->>Cookie: clear(res, app) (Cegah zombie replay loop)
        Ctrl-->>Client: 401 INVALID_TOKEN
    end
```

---

### 2.3 Vendor Single Logout B2B → B2C

```mermaid
sequenceDiagram
    autonumber
    actor Vendor as Vendor
    participant B2B as VendorHeader / B2B Portal
    participant API as AuthController
    participant Store as AuthSessionStore (Redis)
    participant Events as EventEmitter2 / ChatGateway
    participant B2C as Storefront SessionGuardian

    Vendor->>B2B: Klik Logout
    B2B->>API: POST /api/v1/auth/logout { scope: "current" } (b2b-portal)
    API->>Store: Revoke sesi B2B & sesi grup terkait
    API->>Store: Jika vendor web, revoke sesi B2C web (mobile tidak dicabut)
    API-->>B2B: Clear cookie B2B + B2C; hasil revokedB2cSessions
    API->>Events: Emit auth.sessions_revoked (VENDOR_LOGOUT)
    Events-->>B2C: Socket.IO auth:session_revoked
    B2C->>API: GET /api/v1/auth/session untuk konfirmasi/revokasi cookie
    B2C->>B2C: Reset auth state, hancurkan socket, BroadcastChannel logout
    B2C-->>Vendor: Redirect route privat ke /login?logged_out=vendor
```

Server logout adalah sumber otoritatif pencabutan; Socket.IO mempercepat pembaruan UI. Jika event tidak diterima, revalidasi sesi saat aplikasi aktif tetap mengoreksi state.

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Struktur Token HS256

Saat ini **baik Access Token maupun Refresh Token ditandatangani dengan HS256** menggunakan `JwtService` (`src/modules/auth/auth.module.ts` & `src/modules/auth/service/token.service.ts`).

| Jenis Token | Algoritma & Secret | Masa Hidup (TTL) | Payload JWT | Sifat Verifikasi |
|---|---|---|---|---|
| **Access Token** | HS256 (`JWT_SECRET`) | `15m` (900 detik) | `{ sub, email, primaryRole, global_permissions, tenant_permissions, aud, typ: 'access', sid }` | Verifikasi signature, `typ`, `aud`, serta status sesi Redis melalui `sid` di guard REST, guard opsional, `TokenService`, dan WebSocket |
| **Refresh Token** | HS256 (`JWT_REFRESH_SECRET`) | `30d` (2.592.000 detik) | `{ sub, aud, typ: 'refresh', jti }` (`jti` = 16-byte random hex) | Stateful di Redis melalui `auth:session:{userId}:{jti}` dan set `auth:user_sessions:{userId}` |

> [!NOTE] Catatan Transisi RS256 vs HS256
> Meskipun rencana jangka panjang mencakup pemisahan kunci asimetris RS256 (lihat [ADR-0001](../90-decisions/ADR-0001-rs256-access-token-hs256-refresh-token.md)), implementasi runtime saat ini di `AuthModule` dan `TokenService` menggunakan **HS256** untuk Access Token (`JWT_SECRET`) dan Refresh Token (`JWT_REFRESH_SECRET`).

### 3.2 Arsitektur 3-Cookie Model (`AuthCookieService`)

Semua cookie sesi menggunakan atribut `httpOnly: true`, `sameSite: 'lax'`, dan `secure: process.env.NODE_ENV === 'production'`. Prefix nama cookie otomatis mengikuti `NODE_ENV` dan `x-client-app`:

| Peran Cookie | Nama di Development | Nama di Production | `Path` | `Max-Age` | Tujuan |
|---|---|---|---|---|---|
| **Access Token** | `lrs_b2c_at` / `lrs_b2b_at` | `__Host-lrs_b2c_at` / `__Host-lrs_b2b_at` | `/` | 15 menit (`900s`) | Dikirim ke endpoint API; signature, audience, dan sesi Redis `sid` diverifikasi |
| **Refresh Token** | `lrs_b2c_rt` / `lrs_b2b_rt` | `__Secure-lrs_b2c_rt` / `__Secure-lrs_b2b_rt` | `/api/v1/auth` | 30 hari (`2592000s`) | Ruang lingkup path dipersempit agar refresh token **tidak** terkirim ke endpoint bisnis non-auth |
| **Session Hint** | `lrs_b2c_sid` / `lrs_b2b_sid` | `__Host-lrs_b2c_sid` / `__Host-lrs_b2b_sid` | `/` | 30 hari (`2592000s`) | Nilai opaque `'1'`. Memberi sinyal ke Edge Middleware bahwa pengguna masih punya sesi yang bisa di-refresh meski `_at` sudah kedaluwarsa |

### 3.3 Validasi pada `JwtAuthGuard`

Urutan ekstraksi token pada endpoint terproteksi:

1. Header `Authorization: Bearer <token>` (prioritas utama — Mobile / API client).
2. Cookie akses sesuai `x-client-app` (`AuthCookieService.readAccess(req, app)`).
3. Jika tidak ada token sama sekali → `401 UNAUTHORIZED`.
4. Jika signature salah atau token kedaluwarsa → `401 INVALID_TOKEN`.
5. Jika `payload.typ` ada dan bukan `'access'` → `401 INVALID_TOKEN`.
6. Jika `payload.aud` tidak cocok dengan `CLIENT_APPS[app].aud` (misalnya token B2C dipakai ke portal B2B) → `401 SESSION_AUDIENCE_MISMATCH`.
7. Jika token memiliki `sid`, Redis harus menunjukkan sesi aktif atau target rotasi grace yang masih aktif; marker global tidak menolak sesi `sid` baru yang dibuat setelah revokasi. Token legacy tanpa `sid` diblokir bila `iat` berada pada/sebelum `auth:revoked_before:{userId}`.

### 3.4 Alur Logout (`POST /api/v1/auth/logout`)

Endpoint menggunakan `OptionalJwtAuthGuard`; cookie aplikasi tetap dibersihkan untuk logout `current` idempoten dan probe sesi yang sudah tidak terautentikasi tetap mengembalikan `200 OK`.

- Body opsional divalidasi oleh `LogoutDto`: `{ "scope": "current" | "all", "refreshToken"?: string }`; `refreshToken` maksimal 2048 karakter.
- Identitas refresh token hanya dipakai jika signature/audience valid dan cocok dengan Access Token (bila ada). `scope: 'current'` mencabut sesi `jti` serta seluruh anggota `sessionGroupId` B2C↔B2B Vendor secara atomik, termasuk key grace rotasi. Untuk logout dari sesi web B2B milik vendor, backend juga mencabut sesi B2C **web** (bukan sesi mobile); tanpa sesi teridentifikasi, tetap membersihkan cookie aktif dan memberi respons idempoten.
- Saat browser memiliki cookie aplikasi pasangan, backend hanya memasukkan `jti` pasangan setelah token terverifikasi memiliki `userId` yang sama. Cookie aplikasi pasangan dibersihkan hanya bila identitasnya cocok; sesi akun berbeda dan sesi Mobile tidak ikut terpengaruh.
- `scope: 'all'` memerlukan Access Token valid dengan sesi aktif atau refresh token terverifikasi yang masih aktif. Tanpa salah satu bukti itu, endpoint mengembalikan `401 UNAUTHORIZED`, tidak mengubah cookie, dan tidak mengklaim logout berhasil.
- Logout semua mencabut seluruh sesi Redis dan trusted-device records, menetapkan `auth:revoked_before:{userId}` selama 30 hari, serta menghapus cookie B2C, B2B, dan `trusted_device`.
- Respons sukses memakai envelope umum: `{ success: true, message, data: { scope, ... } }`. Scope `current` menyertakan `{ scope: "current", revokedSession, revokedLinkedSessions, revokedB2cSessions }`; scope `all` menyertakan `{ scope: "all", revokedAllSessions: true, revokedTrustedDevices: true }`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Request ke endpoint terproteksi tanpa token | Ditolak oleh `JwtAuthGuard` | `401 UNAUTHORIZED` | Tidak ada mutasi |
| Access Token kedaluwarsa (> 15 menit) atau rusak | Ditolak oleh `JwtAuthGuard` | `401 INVALID_TOKEN` | Klien memicu `POST /auth/refresh` atau `GET /auth/session` |
| Token B2C Storefront dikirim dengan header `x-client-app: b2b-portal` | Ditolak oleh `JwtAuthGuard` (cek `aud`) | `401 SESSION_AUDIENCE_MISMATCH` | Isolasi lintas portal terjaga |
| `POST /auth/refresh` tanpa refresh cookie / `body.refreshToken` | Ditolak `TokenService`, lalu `AuthController` menghapus cookie sesi | `401 INVALID_TOKEN` | Cookie sesi dibersihkan untuk mencegah loop |
| Refresh Token kedaluwarsa (> 30 hari) atau signature salah | Ditolak `TokenService` | `401 INVALID_TOKEN` | Cookie sesi dihapus (`AuthCookieService.clear`) |
| Refresh Token dipakai ulang di luar grace window 30 detik (indikasi pencurian) | `validateAndRotateRefreshToken` mencabut **seluruh sesi** user di Redis | `401 INVALID_TOKEN` | Seluruh perangkat user harus login ulang; cookie dibersihkan |
| User dinonaktifkan/dihapus sebelum `POST /auth/refresh` | `loadUserWithClaims(sub)` mengembalikan `null` | `401 UNAUTHORIZED` | Cookie dibersihkan |
| Pengunjung anonim memanggil `GET /auth/session` | Tidak ada query DB; jika cookie `_sid` yatim ada, langsung dibersihkan | `200 OK` (`authenticated: false`) | Nol error 401 di browser / Lighthouse |
| `GET /auth/session` dengan refresh cookie kadaluwarsa/dicabut | Menangkap error secara senyap, menghapus 3 cookie sesi | `200 OK` (`authenticated: false`) | Klien otomatis masuk mode guest bersih |
| `SESSION_EXPIRED` pada katalog error | Terdaftar di `ErrorCode.SESSION_EXPIRED`, namun alur refresh & guard saat ini melempar `INVALID_TOKEN` / `UNAUTHORIZED` | `401 INVALID_TOKEN` | Klien frontend hendaknya menangani baik `INVALID_TOKEN` maupun `SESSION_EXPIRED` pada interceptor 401 |

---

## 5. Concurrency & Race Conditions

1. **Multi-Tab Concurrent Refresh (Grace Window 30 Detik)**:
   - Skenario klasik: pengguna membuka 3 tab browser bersamaan setelah Access Token berumur > 15 menit. Ketiga tab mengirim `POST /api/v1/auth/refresh` secara bersamaan dengan `oldJti` yang sama.
   - Tab ke-1 memproses rotasi atomik: menghapus `auth:session:{userId}:{oldJti}`, menulis `auth:session:rotated:{userId}:{oldJti} = newJti` (TTL 30 detik), menambahkan `oldJti` ke `auth:user_rotated:{userId}` (TTL 35 detik), mencatat predecessor sesi, dan menyimpan `newJti`.
   - Tab ke-2 dan ke-3 hanya diterima jika target rotasi pertama masih aktif. JTI baru tiap tab juga disimpan sebagai sesi aktif dan dikaitkan ke predecessor, sehingga logout mencabut hubungan grace yang terkait.
   - Jika target rotasi sudah dicabut, mapping grace dan indeksnya dibersihkan dan replay ditolak. Rotasi, `revokeSession`, dan `revokeAllUserSessions` dijalankan secara atomik agar tidak ada sesi yang dibangkitkan ulang oleh race logout.
2. **Race Condition Setelah Login Langsung Refresh**:
   - `TokenService.issueTokens()` secara eksplisit melakukan `await this.sessionStore.storeRefreshToken(claims.sub, jti)` sebelum mengembalikan token, sehingga key Redis dijamin sudah ada ketika klien segera melakukan refresh.
3. **Same-Second Re-Login**:
   - Sesi bertanda `sid` divalidasi dari key sesi aktif/target grace yang diambil atomik dari Redis. Karena itu sesi baru tetap valid walaupun `iat` sama dengan marker revokasi global; hanya token legacy tanpa `sid` yang dibandingkan dengan `auth:revoked_before:{userId}`.
4. **Linked SSO Logout & Rotation Grace-Window**:
   - SSO handoff mengikat sesi B2C aktif ke `sessionGroupId`; sesi B2B yang diterbitkan saat exchange dan setiap JTI hasil refresh rotation tetap berada pada grup tersebut. Logout `current` mencabut seluruh anggota grup dalam satu Lua script.
   - Jika tab B2C merotasi token dalam jendela grace 30 detik saat handoff/exchange berlangsung, `ENSURE_SESSION_GROUP_SCRIPT` meresolusi `auth:session:rotated:{userId}:{jti}` ke JTI pengganti aktif dan `ssoExchange` memverifikasi via `isAccessSessionValid(...)` agar transisi B2C → B2B tidak gagal `401` palsu.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`)**:
  - `LOGOUT` (`SUCCESS`): Dicatat saat `POST /api/v1/auth/logout` dengan scope, app, sesi terkait yang dicabut, dan jumlah sesi B2C web yang dicabut.
  - `VENDOR_CROSS_APP_LOGOUT` (`SUCCESS`): Dicatat ketika vendor logout dari sesi web B2B dan sesi B2C web ikut dicabut.
- **Log Aplikasi Penting (`Logger`)**:
  - `[TOKEN ROTATION GRACE]` (`debug`): Menandakan permintaan refresh konkuren ditangani oleh grace window 30 detik.
  - `[TOKEN THEFT DETECTION]` (`warn`): Menandakan refresh token lama dipakai ulang di luar grace window dan memicu pencabutan seluruh sesi user.
- **Domain Events**:
  - `auth.sessions_revoked` dipancarkan saat global logout, vendor cross-app logout, perubahan/reset password, atau lifecycle akun; `ChatGateway` meneruskannya sebagai `auth:session_revoked` ke sesi Socket.IO terkait.
  - Rotasi token normal tidak memancarkan event revocation.
- **Frontend synchronization**:
  - B2C `SessionGuardian` menangani event revocation, memanggil `GET /api/v1/auth/session`, membersihkan auth state, menghentikan socket, dan broadcast logout ke tab lain. Untuk `VENDOR_LOGOUT`, route privat diarahkan ke `/login?logged_out=vendor`.
  - B2B `performB2BLogout()` mengirim logout ke server sebelum membersihkan state, lalu mengirim `logout` melalui `BroadcastChannel('larisin-b2b-auth')` dengan `senderId` agar tab pengirim tidak memproses event-nya sendiri.
  - B2C Edge Middleware memanggil `GET /api/v1/auth/session` tanpa cache ketika sesi potensial mengakses auth route, meneruskan cookie hasil refresh, serta menggunakan 204 untuk prefetch agar redirect auth tidak masuk router cache.
- **Sinyal Monitoring Produksi**:
  - Alert pada log `[TOKEN THEFT DETECTION]` untuk investigasi potensi pencurian token atau bug *single-flight refresh* di frontend.
  - Tingkat error `401 SESSION_AUDIENCE_MISMATCH` untuk mendeteksi salah konfigurasi header `x-client-app` pada BFF / reverse proxy.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys & TTL: [Redis Keys](../10-data-model/redis-keys.md)
- Kontrol Keamanan Sesi & Cookie: [Security Controls](../40-security/security-controls.md)
- Keputusan Arsitektur Token: [ADR-0001: Strategi Penandatanganan JWT HS256 (Access & Refresh) & RTR](../90-decisions/ADR-0001-rs256-access-token-hs256-refresh-token.md)
- Integrasi Optimistic Auth Frontend: [Optimistic Auth & Cart Sync](../60-frontend-integration/optimistic-auth-and-cart-sync.md)
