---
title: Arsitektur Sistem & Topologi Modul User
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-09
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/modules/auth/auth.module.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/password-management.service.ts
  - src/modules/auth/service/sso-auth.service.ts
  - src/modules/auth/service/session-logout.service.ts
  - src/modules/auth/session/auth-http.helper.ts
  - src/modules/auth/utils/password-policy.util.ts
  - src/modules/user/user.module.ts
  - src/modules/user/contract/user.contract.ts
  - src/modules/auth/contract/auth.contract.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Arsitektur Sistem & Topologi Modul User

Dokumen ini menjelaskan filosofi desain, *mental model* untuk junior developer, batasan konteks (*bounded context*), diagram C4 (Container & Component), siklus hidup HTTP request (*request lifecycle*), matriks integrasi antar-modul, serta perilaku batas kegagalan (*failure-mode boundaries*) pada **User & Identity Access Management (IAM) Module** di **Larisin Monolith**.

---

## 1. Mental Model untuk Junior Developer ("Mengapa Dirancang Seperti Ini?")

Sebelum menyentuh kode, pahami 5 keputusan desain utama yang menjaga modul User tetap aman, cepat, dan mudah dirawat:

1. **Database-per-Module (Dedicated DB `larisin_users`)**: Meskipun berjalan di dalam satu aplikasi monolith, modul User memiliki database PostgreSQL terpisah (`USER_DATABASE_URL`) dan Prisma Client terpisah (`@prisma/client-user`). Modul lain **DILARANG** melakukan `JOIN` SQL langsung ke tabel `users` — mereka wajib memanggil `USER_CONTRACT` *(catatan transparansi lintas monolith: seluruh modul patuh pada aturan ini kecuali 1 tech-debt legacy di `OrderModule` yang masih mengekspor `OrderPrismaService` untuk `ChatModule`, tercatat di [Order Internal Contracts](../../order-module/30-api-reference/internal-contract-and-events.md))*. Tujuannya agar batas kepemilikan data tegas (*Clean Architecture*) dan modul siap dipisah bila skala trafik menuntut di masa depan.
2. **HS256 JWT + Refresh Token Rotation (RTR) di Monolith**: Karena verifikasi token terjadi di dalam satu proses monolith (termasuk WebSocket `SocketAuthService`), Access Token di produksi monolith 100% menggunakan kriptografi simetris **HS256** (`JWT_SECRET`, berumur 15 menit) untuk latensi sub-milidetik dan konfigurasi sederhana, dipadukan dengan Refresh Token **HS256** (`JWT_REFRESH_SECRET`, berumur 30 hari) yang dirotasi setiap pembaruan (*RTR*) dengan *30-second multi-tab grace window* di Redis. Lihat detail keputusan di [ADR-0001: Strategi Penandatanganan JWT HS256 (Access & Refresh) & RTR](../90-decisions/ADR-0001-rs256-access-token-hs256-refresh-token.md) *(nama berkas historis `rs256` dipertahankan sesuai aturan immutable filename ADR agar tautan lama tidak rusak)*.
3. **3-Cookie Model + Isolasi Portal (`b2c-storefront` vs `b2b-portal`)**: Satu pengguna bisa berbelanja di B2C sekaligus mengelola toko di B2B Seller Center tanpa sesi saling menimpa. Backend memisahkan nama cookie (`lrs_b2c_*` vs `lrs_b2b_*`) dan memvalidasi klaim audiens (`aud`: `larisin:storefront` vs `larisin:portal`). Cookie ke-3 (`_sid`) bertindak sebagai penanda sesi ringan bagi Next.js Edge Middleware.
4. **Hybrid Multi-Tenant RBAC + Strict Portal Segregation**: Seorang `Customer` boleh merangkap peran `Vendor Owner` atau `Vendor Staff` pada satu atau beberapa toko (`tenant_permissions[shopId]`). Namun, **Platform Admin/Staff** (`Super Admin`, `Admin`, `CS`, dll.) **DILARANG KERAS** mengakses endpoint tenant (`isTenantSpecific: true`). Izin tenant hanya dievaluasi pada requirement tenant-specific dan berdasarkan toko target yang eksplisit atau konteks satu toko yang tidak ambigu; requirement global hanya menggunakan `global_permissions`.
5. **In-Process Contract Invocation (`USER_CONTRACT` & `AUTH_CONTRACT`)**: Komunikasi sinkron antar-modul dilakukan melalui antarmuka TypeScript via NestJS Dependency Injection (menggantikan gRPC legacy) tanpa overhead serialisasi jaringan.

---

## 2. Diagram C4 Container

Visualisasi interaksi klien eksternal, batas modul monolith, dan infrastruktur penyimpanan:

```mermaid
flowchart TD
    subgraph Clients ["Klien Eksternal"]
        B2C["Storefront Web (B2C)<br/>Next.js 16 :3000"]
        B2B["Seller & Admin Portal (B2B)<br/>:4000 / :4001 / :4002"]
        MOB["Mobile App<br/>(X-Client-Type: mobile)"]
    end

    subgraph MonolithApp ["Larisin Monolith (NestJS 12 + Fastify : PORT 8010 / fallback 8000)"]
        direction TB
        subgraph CoreLayer ["Core Cross-Cutting Layer (/api/v1)"]
            RateLimit["ApiRateLimitGuard (APP_GUARD)"]
            RespInt["ResponseInterceptor (Envelope + x-trace-id)"]
            ExcFilter["GlobalExceptionFilter (Error + Retry-After)"]
        end

        subgraph UserContext ["User & IAM Bounded Context"]
            AuthMod["AuthModule<br/>(HS256, RTR, OTP, SSO, Step-Up, SocketAuth)"]
            UserMod["UserModule<br/>(Users, Admin, Profile, Roles, Permissions)"]
            AddrMod["AddressModule<br/>(Buku Alamat Pengiriman)"]
            RegMod["RegionsModule<br/>(Wilayah RI + In-Memory Cache)"]
            WishMod["WishlistModule<br/>(Customer Wishlist)"]
            MediaCtrl["MediaModule<br/>(/media/upload/profile-avatar)"]
            Contracts["In-Process Contracts<br/>(USER_CONTRACT & AUTH_CONTRACT)"]
        end

        subgraph OtherModules ["Modul Domain Lain"]
            VendorMod["Vendor Module"]
            NotifMod["Notification Module (OtpService)"]
            ProdMod["Product Catalog Module"]
            OrderMod["Order / Payment / Review / Chat"]
        end
    end

    subgraph Infra ["Infrastruktur Penyimpanan"]
        PG[("PostgreSQL 16<br/>DB: larisin_users (Pool Max: 3)")]
        REDIS[("Redis DB 0<br/>RTR Sessions, OTP, Lockout, Rate Limit")]
        FG["File Gateway Service :8001<br/>(MinIO / S3 + WebP Optimization)"]
    end

    Clients -->|"HTTPS + JSON / Cookie / Bearer"| CoreLayer
    CoreLayer --> UserContext
    AuthMod -->|"Direct Service Call (OtpService)"| NotifMod
    UserMod -->|"EventEmitter2 (user.registered, user.staff_invited)"| NotifMod
    WishMod -->|"In-Process DI (PRODUCT_CONTRACT)"| ProdMod
    OtherModules -->|"In-Process DI"| Contracts
    UserContext -->|"Prisma 7 (@prisma/adapter-pg)"| PG
    UserContext -->|"ioredis"| REDIS
    MediaCtrl -->|"HTTP + USER_FILE_GATEWAY_TOKEN"| FG
```

---

## 3. Diagram C4 Component (Clean Architecture Layering)

Setiap sub-domain di dalam `user-module` memisahkan lapisan transport HTTP, logika bisnis, dan akses data:

```mermaid
flowchart LR
    REQ["HTTP Request"] --> CTRL["Controller Layer<br/>(AuthController, UserController,<br/>ProfileController, RolesController,<br/>AddressController, RegionsController,<br/>WishlistController)"]
    CTRL --> DTO["ValidationPipe<br/>(whitelist: true, transform: true)<br/>DTOs & @IsSafeStorageUrl"]
    DTO --> SVC["Domain Service Layer<br/>(AuthService Facade, RegisterService,<br/>PasswordAuthService, OtpAuthService,<br/>PasswordManagementService, SsoAuthService,<br/>SessionLogoutService, TokenService,<br/>UserService, ProfileService,<br/>RolesService, AddressService, WishlistService)"]
    SVC --> SESSION["Session & Policy Helpers<br/>(AuthClaimsService, AuthCookieService,<br/>AuthHttpHelper, PasswordPolicyUtil,<br/>AuthSessionStore, TrustedDeviceService,<br/>BruteForceProtectionService, SecurityAuditService)"]
    SVC --> REPO["Data & Integration Layer<br/>(UserPrismaService, RedisService,<br/>FileUploaderService, PRODUCT_CONTRACT)"]
    SVC --> OUT["Outbound<br/>(EventEmitter2 &<br/>USER_CONTRACT / AUTH_CONTRACT)"]
```

---

## 4. Siklus Hidup Request HTTP (Request Lifecycle Pipeline)

Memahami urutan eksekusi middleware, guard, pipe, interceptor, dan filter membantu junior developer melacak asal error dengan cepat:

```mermaid
flowchart LR
    A["1. Fastify Adapter<br/>(trustProxy, Cookie, Multipart 50MB)"] --> B["2. CORS Middleware<br/>(credentials: true, allowedHeaders)"]
    B --> C["3. ApiRateLimitGuard<br/>(APP_GUARD: 429 + Retry-After)"]
    C --> D["4. Route Auth Guard<br/>(JwtAuthGuard / OptionalJwtAuthGuard<br/>verifikasi HS256 + aud)"]
    D --> E["5. PermissionsGuard<br/>(Portal Segregation → Tenant-scoped OR Global-only)"]
    E --> F["6. ValidationPipe<br/>(whitelist + transform -> 400 VALIDATION_ERROR)"]
    F --> G["7. Controller & Service<br/>(Eksekusi Logika Bisnis)"]
    G -->|"Sukses"| H["8a. ResponseInterceptor<br/>(Envelope + x-trace-id + x-response-time)"]
    G -->|"Exception"| I["8b. GlobalExceptionFilter<br/>(Error Envelope + x-trace-id + Retry-After)"]
```

> **Tips Debugging Cepat**: Jika request Anda gagal dengan `401`, cek langkah 4 (`JwtAuthGuard` & header `x-client-app`). Jika gagal dengan `403 INSUFFICIENT_PERMISSION`, cek langkah 5 (`PermissionsGuard`), `isTenantSpecific`, permission global/tenant yang diminta, dan sumber `shopId` (`params.shopId`, `body.shopId`, atau `x-shop-id`). Requirement tenant tanpa konteks toko yang aman ditolak; izin tenant tidak pernah menjadi fallback untuk requirement global. Jika field body Anda tiba-tiba hilang di service, cek langkah 6 (`ValidationPipe` dengan `whitelist: true` otomatis membuang properti yang tidak punya dekorator `class-validator` di DTO!).

---

## 5. Matriks Komunikasi Inter-Modul

### A. Komunikasi Sinkron (In-Process Contracts via Dependency Injection)

Modul lain berinteraksi secara sinkron melalui 2 token kontrak resmi (lihat signature lengkap 25 method di [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)):

| Token Kontrak | Antarmuka & File | Jumlah Method | Contoh Pemanggil & Kegunaan |
|---|---|:---:|---|
| `USER_CONTRACT` | `IUserContract` (`src/modules/user/contract/user.contract.ts`) | 20 | `OrderModule` (`getUserById`, `getUserDefaultAddress`, `validateUserPermissions`, `countUsers`), `VendorModule` (`assignTenantRole`, `createStaffUser`, custom tenant roles, `isPlatformAdminOrStaff`), `ReviewModule` (`getUser`), dan [`ChatModule`](../../chat-module/30-api-reference/internal-contract-and-events.md) (`getUserById`, `validateUserPermissions` — tidak pernah memanggil `getUser()`) |
| `AUTH_CONTRACT` | `IAuthContract` (`src/modules/auth/contract/auth.contract.ts`) | 5 | `VendorModule` / internal flows (`issueTokens`, `verifyAccessToken`, `revokeUserSessions`, `isAccountLocked`, `registerCustomer`) |

> **Catatan**: `PermissionsGuard` bersifat **stateless** dan membaca klaim izin langsung dari payload JWT di `request.user` — guard ini **tidak** memanggil `USER_CONTRACT` pada setiap request HTTP.

### B. Komunikasi Asinkron & Integrasi Notifikasi

| Mekanisme / Event Name | Pemicu | Modul Pendengar Aktual | Efek yang Terjadi |
|---|---|---|---|
| **Direct Call** (`OtpService.sendOtp`) | `RegisterService`, `PasswordAuthService`, `OtpAuthService`, `AuthService` | `NotificationService.createAndDispatch()` ([Siklus Hidup OTP](../../notification-module/20-business-flows/otp-lifecycle-and-rate-limiting.md)) | Pengiriman OTP registrasi, login, reset password, dan step-up secara langsung |
| `user.registered` | `RegisterService` | `NotificationListener` (`notification.listener.ts`) | Mengirim *Welcome Email* ke pengguna baru |
| `user.staff_invited` | `UserContractImpl.assignUserRoleToTenant()` (`user-contract.impl.ts:238`) & `VendorStaffService` | `NotificationListener` (`notification.listener.ts`) | Mengirim email undangan aktivasi staff toko |
| `security.alert` | `SecurityAuditService.recordEvent()` (saat `BLOCKED` / lockout dicatat) | `NotificationListener` | Mengirim peringatan keamanan akun ke email pengguna |
| `user.created`, `user.updated` | `UserService` & `RegisterService` | Belum ada listener auth lifecycle | Disediakan sebagai hook event domain untuk ekstensi modul masa depan |
| `user.status_updated`, `user.deleted` | `UserService` | `AuthLifecycleListener` | Menunggu revokasi seluruh sesi Redis dan trusted device untuk akun nonaktif/dihapus, lalu memancarkan `auth.sessions_revoked` |

> [!WARNING] Implementation Note
> 1. Event `auth.otp_requested` masih memiliki listener `@OnEvent('auth.otp_requested')` yang bersifat *dormant* di `NotificationListener`, namun **tidak pernah dipancarkan** oleh kode Auth saat ini karena `OtpService` memanggil `NotificationService` secara langsung (lihat [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md)).
> 2. Revokasi dari `AuthLifecycleListener` berjalan sinkron terhadap operasi service melalui `emitAsync`; karena `EventEmitter2` bersifat in-process dan tidak durable, proses crash sebelum listener selesai tetap memerlukan observability dan penanganan operasional.

---

## 6. Batas Kegagalan Infrastruktur (Failure-Mode Boundaries)

| Komponen Infrastruktur | Perilaku Saat Mengalami Gangguan | Dampak Operasional |
|---|---|---|
| **PostgreSQL (`larisin_users`)** | **Fail-Closed**: Login, registrasi, `/auth/me`, profil, alamat, dan wishlist mengembalikan `500 INTERNAL_SERVER_ERROR`. | Endpoint wilayah (`GET /regions/*`) tetap melayani request dari *In-Memory Master Cache* selama cache sudah terisi (*warm*). |
| **Redis DB 0** | **Hybrid Fail-Safe**: Validasi sesi Access/Refresh Token bersifat **fail-closed**; sesi aktif tidak dapat diverifikasi saat Redis gagal. `ApiRateLimitGuard` & `MediaUploadRateLimiter` otomatis **fallback ke bounded FIFO in-memory store**. Cek lockout & audit log bersifat *best-effort* dengan log warning. | Endpoint terlindungi yang membutuhkan sesi menolak akses hingga Redis pulih; OTP dan pembaruan sesi juga tertahan. |
| **File Gateway (`:8001`)** | **Fail-Closed untuk Upload**: `POST /media/upload/profile-avatar` mengembalikan error, namun `PATCH /profile/me` tetap berjalan normal untuk update teks biodata. | Pengguna tidak kehilangan foto lama saat unggahan gagal (*orphan-safe*). |

---

## 7. Karakteristik Runtime & Konfigurasi Pool

```yaml
Runtime Engine: Node.js LTS (20.x / 22.x / 24.x)
HTTP Framework: NestJS 12 + Fastify Adapter (trustProxy: true, Multipart Max 50MB)
Unified Port: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Route Prefix: /api/v1
PostgreSQL Driver: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-user)
Connection Pool: DB_POOL_MAX_USER=3, DB_POOL_MIN_DEFAULT=1, Idle 30s, Slow Query >= 150ms
Redis Client: ioredis v6 (Database 0 dengan isolasi prefix key)
Auth Guards Tambahan: JwtAuthGuard, OptionalJwtAuthGuard, InternalAuthGuard, SocketAuthService
Password Hashing: bcryptjs (Salt Rounds: 10)
```
