---
title: Internal In-Process Contracts & Domain Events (User & Auth Module)
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/user/contract/user.contract.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/user/user.module.ts
  - src/modules/auth/contract/auth.contract.ts
  - src/modules/auth/contract/auth-contract.impl.ts
  - src/modules/auth/auth.module.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/user/service/user.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
---

# Internal Contracts & Domain Events (User & Auth Module)

Dalam arsitektur Modular Monolith Larisin (*Database-per-Module Rule*), modul lain (`order`, `vendor`, `chat`, `review`, `notification`, `product-catalog`) **dilarang keras** mengimpor `UserPrismaService` atau mengakses tabel di database `larisin_users` secara langsung *(catatan transparansi lintas monolith: seluruh modul mematuhi aturan ini dengan 1 pengecualian legacy tech-debt pada `OrderModule` yang masih mengekspor `OrderPrismaService` untuk `ChatModule`, dilacak di [Order Module Internal Contracts](../../order-module/30-api-reference/internal-contract-and-events.md))*.

Seluruh komunikasi lintas-modul wajib melalui dua mekanisme resmi:

1. **Sinkron (In-Process Contract / DI Token)**: `USER_CONTRACT` (`IUserContract`) dan `AUTH_CONTRACT` (`IAuthContract`).
2. **Asinkron (Event-Driven)**: `EventEmitter2` (*Domain Events*).

---

## 1. Kontrak `USER_CONTRACT` (`IUserContract` — 20 Method)

- **Injection Token**: `USER_CONTRACT` (`'USER_CONTRACT'`)
- **Implementasi**: `UserContractImpl` (`src/modules/user/contract/user-contract.impl.ts`)
- **Exported By**: `UserModule` (`src/modules/user/user.module.ts`)

### Contoh Dependency Injection di Modul Lain

```ts
import { Inject, Injectable } from '@nestjs/common';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';

@Injectable()
export class ExampleConsumerService {
  constructor(
    @Inject(USER_CONTRACT)
    private readonly userContract: IUserContract,
  ) {}

  async loadBuyerSummary(userId: string) {
    return this.userContract.getUserById(userId);
  }
}
```

### Definisi Tipe Return Utama

```ts
export interface ValidateUserResult {
  exists: boolean;
  user_id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
}

export interface GetUserResult {
  user_id: string;
  email: string;
  name: string;
  role: string;
  avatar: string;
  phone: string;
  created_at: number; // epoch milliseconds
  updated_at: number; // epoch milliseconds
}

export interface CheckEmailResult {
  exists: boolean;
  user_id: string;
  name: string;
}

export interface UserRoleResult {
  user_id: string;
  role: string;
  permissions: string[];
}

export interface TenantCustomRoleResult {
  id: string;
  name: string;
  previousName?: string;
  description?: string;
  type: string;
  tenantId: string;
  isSystem: boolean;
  permissions: string[];
}
```

### Katalog Lengkap 20 Method `IUserContract`

| No | Signature Method | Perilaku & Catatan Penting | Caller Aktif di Codebase |
| :--- | :--- | :--- | :--- |
| 1 | `getUserById(id: string): Promise<UserEntity \| null>` | Mengambil data user aktif (`deletedAt: null`) tanpa password. | [`ChatModule`](../../chat-module/30-api-reference/internal-contract-and-events.md) (`RoomService`, `MessageService`, legacy `ChatService`), `OrderService`, `VendorStaffService`, `VendorService` |
| 2 | `getUserByEmail(email: string): Promise<UserEntity \| null>` | Mencari user aktif berdasarkan email (dinormalisasi via `normalizeEmail`). | `VendorStaffService` |
| 3 | `getUserDefaultAddress(userId: string): Promise<any \| null>` | Mengambil satu baris `Address` dengan `isDefault: true`. | `OrderService` |
| 4 | `validateUser(userId: string): Promise<ValidateUserResult>` | Cek eksistensi & status aktif user (format kompatibel eks-gRPC). | Tersedia di kontrak *(belum ada caller aktif)* |
| 5 | `getUser(userId: string): Promise<GetUserResult>` | Mengambil user + `profile.profileImage` (`avatar`) & `phoneNumber` (`phone`) + timestamp epoch ms. | `ReviewService` |
| 6 | `checkEmailExists(email: string): Promise<CheckEmailResult>` | Mengecek apakah email aktif terdaftar dan mengembalikan `{ exists, user_id, name }`. | `VendorService` |
| 7 | `getUserRole(userId: string): Promise<UserRoleResult>` | Mengembalikan `role` dan gabungan seluruh nama permission milik user dari DB. | Tersedia di kontrak *(belum ada caller aktif)* |
| 8 | `validateUserPermissions(userId: string, requiredPermissions: string[], tenantId?: string): Promise<{ is_authorized: boolean }>` | Memeriksa langsung ke PostgreSQL apakah user memiliki **seluruh** (`every`) `requiredPermissions` untuk global atau `tenantId` tertentu (isolasi multi-tenant). | [`RoomService`](../../chat-module/30-api-reference/internal-contract-and-events.md) (`chat`), `ParentOrderService` (`order`) |
| 9 | `assignUserRoleToTenant(email: string, roleName: string, tenantId: string): Promise<{ success: boolean; message: string }>` | Menetapkan role `TENANT` (prioritas custom role tenant, fallback system tenant role). Memblokir Platform Admin/Staff. Jika email belum terdaftar, otomatis membuat akun baru + memancarkan `user.staff_invited`. | `VendorService` |
| 10 | `assignTenantRole(data: { userId: string; roleName: string; tenantId: string }): Promise<{ success: boolean; reason?: string }>` | Menetapkan role `TENANT` ke `userId` eksisting via `upsert`. Menolak Platform Admin/Staff (`reason: 'PLATFORM_ADMIN_FORBIDDEN'`). | `VendorRoleReconciler`, `VendorStaffService` |
| 11 | `hasTenantRole(userId: string, roleName: string, tenantId: string): Promise<boolean>` | Mengecek apakah user memiliki role `TENANT` tertentu di `tenantId`. | `VendorRoleReconciler` |
| 12 | `revokeTenantRole(userId: string, roleName: string, tenantId: string): Promise<{ success: boolean; reason?: string }>` | Mencabut role `TENANT` milik user pada `tenantId`. | `VendorStaffService` |
| 13 | `getTenantCustomRoles(tenantId: string): Promise<TenantCustomRoleResult[]>` | Mengambil seluruh role kustom (`type: 'TENANT'`, `isSystem: false`) yang **ketat** milik `tenantId`. | `VendorStaffService` |
| 14 | `createTenantCustomRole(data: { tenantId: string; name: string; description?: string; permissions: string[] }): Promise<TenantCustomRoleResult>` | Membuat custom role milik `tenantId`. Menolak nama *reserved* sistem (`Vendor Owner`, `Super Admin`, `Customer`, dll.) dan duplikasi dalam tenant yang sama (`409 CONFLICT`). | `VendorStaffService` |
| 15 | `updateTenantCustomRole(tenantId: string, roleIdOrName: string, data: { name?: string; description?: string; permissions?: string[] }): Promise<TenantCustomRoleResult>` | Memperbarui nama dan/atau daftar permission custom role milik `tenantId` (`isSystem: false`). Mengembalikan `previousName` untuk sinkronisasi snapshot di modul Vendor. | `VendorStaffService` |
| 16 | `deleteTenantCustomRole(tenantId: string, roleIdOrName: string): Promise<{ success: boolean; reason?: string }>` | Menghapus custom role milik `tenantId` (`isSystem: false`). | `VendorStaffService` |
| 17 | `validateTenantRole(tenantId: string, roleName: string): Promise<{ valid: boolean; permissions: string[]; isCustom: boolean }>` | Memvalidasi apakah `roleName` sah dipakai oleh `tenantId` (custom role tenant atau system tenant role) beserta daftar permission-nya. | Tersedia di kontrak *(siap dipakai validasi staf)* |
| 18 | `createStaffUser(data: { email: string; name: string; passwordHash: string; phoneNumber?: string }): Promise<UserEntity>` | Membuat akun staf baru saat undangan staf toko diterima (`role: 'CUSTOMER'`, mapping role `Customer`, plus `Profile.phoneNumber` opsional). Melempar `409 ConflictAppException` jika email sudah ada. | `VendorStaffService` |
| 19 | `isPlatformAdminOrStaff(userId: string): Promise<boolean>` | Pengecekan *Strict Portal Segregation* langsung ke DB untuk memblokir Admin/Staf Platform membuka toko atau diundang sebagai staf toko. | `VendorService`, `VendorStaffService` |
| 20 | `countUsers(): Promise<number>` | Menghitung total pengguna aktif (`deletedAt: null`) untuk KPI dashboard admin. | `ParentOrderService` |

> [!IMPORTANT] Klarifikasi `PermissionsGuard` vs `validateUserPermissions`
> `PermissionsGuard` (`src/core/guards/permissions.guard.ts`) **TIDAK** memanggil `USER_CONTRACT.validateUserPermissions()`. `PermissionsGuard` bekerja murni secara *stateless* membaca klaim `primaryRole`, `global_permissions`, dan `tenant_permissions` yang sudah disematkan di dalam Access Token JWT. Method `validateUserPermissions()` digunakan oleh service bisnis seperti `RoomService` dan `ParentOrderService` ketika perlu verifikasi izin real-time langsung ke database di luar siklus HTTP guard (misal pada WebSocket atau operasi sub-order lintas-tenant).

---

## 2. Kontrak `AUTH_CONTRACT` (`IAuthContract` — 5 Method)

- **Injection Token**: `AUTH_CONTRACT` (`'AUTH_CONTRACT'`)
- **Implementasi**: `AuthContractImpl` (`src/modules/auth/contract/auth-contract.impl.ts`)
- **Exported By**: `AuthModule` (`src/modules/auth/auth.module.ts`)

### Definisi Tipe Return

```ts
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface LockoutStatus {
  isLocked: boolean;
  remainingSeconds: number;
}
```

### Katalog Lengkap 5 Method `IAuthContract`

| No | Signature Method | Delegasi Internal | Kegunaan |
| :--- | :--- | :--- | :--- |
| 1 | `issueTokens(claims: SessionClaims, app: ClientAppId): Promise<TokenPair>` | `TokenService.issueTokens()` | Menerbitkan pasangan HS256 Access Token (15m) & Refresh Token (30d) sekaligus menyimpan `jti` di Redis. |
| 2 | `verifyAccessToken(token: string, app: ClientAppId): Promise<SessionClaims>` | `TokenService.verifyAccessToken()` | Memverifikasi tanda tangan JWT, `typ === 'access'`, dan kesesuaian `aud` untuk `app`. |
| 3 | `revokeUserSessions(userId: string): Promise<void>` | `TokenService.revokeAllSessions()` | Menghapus seluruh sesi refresh token aktif milik `userId` di Redis (`auth:session:{userId}:*` & `auth:user_sessions:{userId}`). |
| 4 | `isAccountLocked(email: string): Promise<LockoutStatus>` | `BruteForceProtectionService.checkLockout()` | Mengecek apakah email sedang terkena lockout brute-force login beserta sisa detik TTL. |
| 5 | `registerCustomer(dto: RegisterDto, meta?: ClientRequestMeta): Promise<RegisterResult>` | `RegisterService.register()` | Mendaftarkan akun pelanggan baru secara programatik dengan seluruh proteksi rate-limit dan transaksi atomik. |

> [!NOTE] Status Pemakaian `AUTH_CONTRACT`
> `AUTH_CONTRACT` diekspor oleh `AuthModule` untuk pemanggilan antar-modul. Revokasi akses lifecycle akun saat ini ditangani langsung oleh `AuthLifecycleListener`, bukan melalui `AUTH_CONTRACT`.

---

## 3. Katalog Domain Events (`EventEmitter2`)

### Ringkasan Event yang Dipancarkan

| Nama Event | Sumber Emitter | Payload Aktual | Listener Aktif di Codebase |
| :--- | :--- | :--- | :--- |
| `user.registered` | `RegisterService.emitUserRegisteredEvents()` | `{ userId, email, name, firstName, role: 'CUSTOMER', timestamp }` | `NotificationListener.handleUserRegistered` → kirim `USER_WELCOME` (`EMAIL` + `IN_APP`, lihat [DI & Events Notification](../../notification-module/30-api-reference/internal-di-and-events.md)) |
| `user.staff_invited` | `UserContractImpl.assignUserRoleToTenant()` & `VendorStaffService` | Lihat skema di bawah (dua variasi payload) | `NotificationListener.handleStaffInvited` → kirim `USER_STAFF_INVITATION` (`EMAIL`) |
| `user.created` `[Orphan — Belum Ada Listener]` | `RegisterService` & `UserService` (`create`, `createVerifiedUser`, `createStaff`) | `{ userId, email, name, timestamp }` *(plus `firstName`, `role` bila dari `RegisterService`)* | Belum ada listener aktif ([Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md)) |
| `user.updated` `[Orphan — Belum Ada Listener]` | `UserService.update()` | `{ userId, email, name, timestamp }` | Belum ada listener aktif |
| `user.deleted` | `UserService.remove()` | `{ userId, timestamp }` | `AuthLifecycleListener.handleUserDeleted` mencabut sesi dan trusted device, lalu memancarkan `auth.sessions_revoked` |
| `user.status_updated` | `UserService.updateStatus()` | `{ userId, isActive, timestamp }` | `AuthLifecycleListener.handleUserStatusUpdated` mencabut akses saat `isActive === false`, lalu memancarkan `auth.sessions_revoked` |
| `auth.sessions_revoked` | `AuthService` dan `AuthLifecycleListener` | `{ userId, reason, revokedApps, timestamp }` | `ChatGateway.handleAuthSessionsRevoked` mengirim `auth:session_revoked` ke room app terkait dan memutus socket setelah 100 ms |
| `security.alert` | `SecurityAuditService.recordEvent()` *(saat `ACCOUNT_LOCKED_OUT`, `LOGIN_PASSWORD_LOCKED`, atau `status === 'BLOCKED'`)* | `{ type: 'ACCOUNT_SECURITY_ALERT', email, userId, action, reason, ipAddress, userAgent, timestamp }` | `NotificationListener.handleSecurityAlert` → kirim `USER_SECURITY_ALERT` (`EMAIL` + `IN_APP`, prioritas `CRITICAL`) |

### Payload `auth.sessions_revoked`

```ts
export interface AuthSessionsRevokedEvent {
  userId: string;
  reason:
    | 'VENDOR_LOGOUT'
    | 'GLOBAL_LOGOUT'
    | 'PASSWORD_CHANGED'
    | 'PASSWORD_RESET'
    | 'USER_DISABLED'
    | 'USER_DELETED';
  revokedApps: Array<'b2c-storefront' | 'b2b-portal'>;
  timestamp: string;
}
```

`ChatGateway` hanya mengirim event ke room `user:{userId}:app:{app}` yang tercantum pada `revokedApps`, kemudian memutus socket room tersebut. Operasi user nonaktif/hapus menunggu listener lifecycle (`emitAsync`) agar kegagalan pencabutan tidak disamarkan sebagai sukses.

### Skema Payload Terverifikasi

#### `user.registered`

```ts
export interface UserRegisteredEventPayload {
  userId: string;
  email: string;
  name: string;
  firstName: string;
  role: 'CUSTOMER';
  timestamp: string; // ISO-8601
}
```

#### `user.staff_invited`

Dipancarkan dari dua tempat:

1. **Dari `VendorStaffService`** (alur undangan staf lengkap dari Seller Center — menyertakan tautan aktivasi):

```ts
{
  userId: string;       // existingUser.id atau 'pending'
  email: string;
  shopId: string;
  shopName: string;
  roleName: string;
  firstName: string;
  inviteUrl: string;    // `${B2B_FRONTEND_URL}/accept-invite?token=${rawToken}`
  expiresAt: string;    // ISO-8601
  inviterName: string;
  inviteId: string;
  timestamp: string;    // ISO-8601
}
```

2. **Dari `UserContractImpl.assignUserRoleToTenant()`** (saat membuat akun baru otomatis pada penetapan role tenant):

```ts
{
  userId: string;
  email: string;
  roleName: string;
  shopId: string;
  timestamp: string; // ISO-8601
}
```

#### `user.created`, `user.updated`, `user.deleted`, `user.status_updated`

```ts
// user.created (UserService)
{ userId: string; email: string; name: string; timestamp: string }

// user.updated (UserService)
{ userId: string; email: string; name: string; timestamp: string }

// user.deleted (UserService)
{ userId: string; timestamp: string }

// user.status_updated (UserService)
{ userId: string; isActive: boolean; timestamp: string }
```

#### `security.alert`

```ts
{
  type: 'ACCOUNT_SECURITY_ALERT';
  email: string;
  userId?: string;
  action: 'ACCOUNT_LOCKED_OUT' | 'LOGIN_PASSWORD_LOCKED' | SecurityAuditAction;
  reason: string;
  ipAddress: string;
  userAgent: string;
  timestamp: string; // ISO-8601
}
```

### Status Event Dormant & Catatan Implementasi

> [!WARNING] Implementation Note
> 1. **Event `auth.otp_requested` bersifat DORMANT**: Listener `@OnEvent('auth.otp_requested')` masih terdaftar di `NotificationListener` (`src/modules/notification/service/notification.listener.ts`), tetapi **tidak ada satupun kode di `src/` yang memancarkannya**. Pengiriman seluruh OTP pada runtime saat ini dilakukan melalui **pemanggilan langsung (direct call)** dari `OtpService.sendOtp()` → `NotificationService.createAndDispatch()` agar kesalahan pengiriman langsung tertangkap dan tercatat secara deterministik. Hal serupa berlaku untuk listener `user.password_reset` / `user.password_reset_requested` karena alur lupa kata sandi telah bermigrasi ke OTP 6 digit.
> 2. **Belum Ada Listener Revokasi Sesi Redis untuk `user.status_updated` dan `user.deleted`**: Memblokir atau menghapus pengguna di panel admin saat ini memancarkan event, namun belum mencabut Refresh Token Redis secara proaktif via `AUTH_CONTRACT.revokeUserSessions(userId)`.

---

## 4. Panduan Menulis `@OnEvent` Listener yang Aman

Saat menambahkan listener baru untuk mengonsumsi event dari User Module, patuhi 4 aturan wajib berikut:

1. **Selalu gunakan `{ async: true }`** agar proses I/O listener (email, audit, sinkronisasi) tidak memperlambat latency respons HTTP utama.
2. **Wajib bungkus dengan `try / catch`** — unhandled rejection di dalam listener async dapat mengguncang proses Node.js.
3. **Pastikan Idempotent** — gunakan `idempotencyKey` atau operasi `upsert` karena event bisa dikirim ulang pada skenario retry/reconcile.
4. **Hormati Database-per-Module** — listener di modul lain hanya boleh menulis ke database miliknya sendiri; bila membutuhkan aksi pada domain Auth/User, gunakan `AUTH_CONTRACT` atau `USER_CONTRACT`.

```ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AUTH_CONTRACT } from '../../auth/contract/auth.contract.js';
import type { IAuthContract } from '../../auth/contract/auth.contract.js';

@Injectable()
export class UserSessionRevocationListener {
  private readonly logger = new Logger(UserSessionRevocationListener.name);

  constructor(
    @Inject(AUTH_CONTRACT)
    private readonly authContract: IAuthContract,
  ) {}

  @OnEvent('user.status_updated', { async: true })
  async handleUserStatusUpdated(event: {
    userId: string;
    isActive: boolean;
    timestamp: string;
  }): Promise<void> {
    if (event.isActive) return;

    try {
      await this.authContract.revokeUserSessions(event.userId);
      this.logger.log(
        `Revoked all active Redis sessions for suspended user=${event.userId}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to revoke sessions for user=${event.userId}: ${msg}`,
      );
    }
  }
}
```

---

## Dokumen Terkait

- [Arsitektur User Module](../00-overview/architecture.md)
- [ADR-0003: In-Process Contract Menggantikan gRPC](../90-decisions/ADR-0003-in-process-contract-replaces-grpc.md)
- [ADR-0004: EventEmitter2 Menggantikan Kafka](../90-decisions/ADR-0004-eventemitter2-replaces-kafka.md)
- [ADR-0005: Pengiriman OTP Didelegasikan ke Notification](../90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
- [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md)
- [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md)
