---
title: Alur Undangan Staf Multi-Tenant & Tata Kelola Peran Kustom (Staff Invitations & Custom Roles)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/dto/vendor-staff.dto.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/notification/service/notification.listener.ts
---

# Alur Undangan Staf Multi-Tenant & Tata Kelola Peran Kustom (Staff Invitations & Custom Roles)

Dokumen ini menjelaskan arsitektur multi-tenant staf toko di Larisin: 5 peran bawaan (*Preset Roles*), batas kuota dinamis per toko, alur undangan dua jalur (*Dual-Path Invitation*: pengguna baru vs pengguna eksisting), dukungan kerja rangkap lintas toko (*multi-tenant double-job*), pewarisan status verifikasi toko, serta tata kelola peran kustom (*Custom Role Governance*) dengan isolasi namespace dan whitelist izin.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pemilik toko mendelegasikan operasional harian (gudang, layanan pelanggan, admin katalog, dan keuangan) kepada staf secara terukur tanpa membagikan akun utama pemilik toko. Hak paling sensitif—pengelolaan rekening bank (`wallet:bank:manage`) dan pengelolaan staf (`staff:manage`)—tetap eksklusif hanya dimiliki `Vendor Owner`.
- **Aktor Terlibat**:
  - **Vendor Owner**: Pemilik toko dengan izin `staff:manage` yang mengundang, mengubah peran/status, memberhentikan staf, serta mengelola peran kustom toko.
  - **Calon Staf Baru (Belum Punya Akun Larisin)**: Mengaktifkan akun dan mengatur kata sandi secara mandiri melalui Path A (`POST /api/v1/vendors/staff/invitations/activate`), lalu langsung masuk (*auto-login*) ke `b2b-portal`.
  - **Calon Staf Eksisting (Sudah Punya Akun Larisin)**: Login terlebih dahulu dan menerima undangan melalui Path B (`POST /api/v1/vendors/staff/invitations/accept`).
  - **Sistem (`VendorStaffService`, `USER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, `AuthClaimsService`, `TokenService`, `AuthCookieService`, `NotificationListener`)**: Menegakkan kuota, isolasi tenant, sinkronisasi RBAC, audit trail, dan pengiriman email undangan.
- **Prakondisi**:
  - Seluruh endpoint manajemen staf/role dilindungi `JwtAuthGuard` + `PermissionsGuard` dengan `@RequirePermissions({ action: 'staff:manage', isTenantSpecific: true })` (kecuali `GET :shopId/roles` yang memerlukan `shop:read` tenant-specific, dan `GET verify` / `POST activate` yang publik karena calon staf belum login).
  - *Strict Portal Segregation*: Akun Admin/Staf Platform dilarang diundang sebagai staf (`403 FORBIDDEN` pada `inviteStaff`), dilarang menerima undangan (`403 SELLER_CENTER_NOT_ELIGIBLE` pada `acceptInvitation`), dan dilarang mengakses `GET /api/v1/vendors/me/context` (`403 SELLER_CENTER_NOT_ELIGIBLE`).

### 5 Peran Bawaan Toko (`VENDOR_PRESET_ROLES`)

| Nama Peran | Kategori | Jumlah Izin | Daftar Hak Akses (`permissions`) | Catatan Keamanan |
|---|---|---|---|---|
| **Vendor Owner** | `OWNER` | 19 | Seluruh 17 izin operasional + `wallet:bank:manage` + `staff:manage` | Eksklusif pemilik; tidak dapat dibuat ulang sebagai custom role |
| **Admin Toko** | `ADMIN` | 15 | `shop:read`, `shop:update`, `shop:courier:manage`, `product:*` (4), `order:*` (4), `promotion:manage`, `chat:read`, `chat:reply`, `report:read` | Tanpa akses dompet/bank/staf |
| **Operasional Gudang** | `WAREHOUSE` | 6 | `shop:read`, `product:read`, `product:update`, `order:read`, `order:process`, `order:ship` | Fokus stok & pemenuhan pesanan |
| **Layanan Pelanggan** | `CS` | 5 | `shop:read`, `product:read`, `order:read`, `chat:read`, `chat:reply` | Baca katalog/order & balas chat |
| **Keuangan Toko** | `FINANCE` | 5 | `shop:read`, `order:read`, `wallet:read`, `wallet:withdrawal:request`, `report:read` | Bisa ajukan tarik dana, **tidak bisa** kelola rekening bank (`wallet:bank:manage`) |

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Vendor Owner
    actor Invitee as Calon Staf
    participant Ctrl as VendorStaffController
    participant Svc as VendorStaffService
    participant PSet as PLATFORM_SETTINGS_CONTRACT
    participant UserC as USER_CONTRACT
    participant DB as PostgreSQL (Vendor DB)
    participant Auth as AuthClaims / Token / Cookie
    participant Evt as EventEmitter2

    Note over Owner,Evt: Tahap 1 — Pembuatan Undangan
    Owner->>Ctrl: POST /api/v1/vendors/:shopId/staff/invitations { email, name?, roleName, jobTitle? }
    Ctrl->>Svc: inviteStaff(shopId, dto, actor)
    Svc->>PSet: getEffectiveShopLimits({ maxStaffQuota, maxCustomRolesQuota })
    Svc->>DB: Hitung activeStaff + pendingInvites < limits.maxStaff
    Svc->>Svc: Validasi roleName ada di getAvailableRoles(shopId) (isolasi tenant)
    Svc->>UserC: getUserByEmail(email) -> blokir jika Platform Admin/Staff atau Owner
    Svc->>DB: Batalkan undangan PENDING lama utk email tsb -> Buat ShopStaffInvitation (SHA-256 tokenHash)
    Svc->>Evt: emit("user.staff_invited") & ShopAuditPublisher("STAFF_INVITED")
    Ctrl-->>Owner: 201 Created { message, invitation }

    Note over Invitee,Evt: Tahap 2 — Verifikasi Token Publik
    Invitee->>Ctrl: GET /api/v1/vendors/staff/invitations/verify?token=RAW_TOKEN
    Ctrl->>Svc: verifyInvitationToken(token)
    Svc->>DB: Cari berdasarkan SHA-256(token), cek PENDING & expiresAt
    Svc->>UserC: getUserByEmail(invitation.email)
    Ctrl-->>Invitee: 200 OK { isValid: true, shop, email, name, roleName, expiresAt, userExists }

    alt Path A — userExists === false (Calon Staf Baru)
        Invitee->>Ctrl: POST /api/v1/vendors/staff/invitations/activate { token, password, name?, phoneNumber? }
        Ctrl->>Svc: activateInvitationAndRegister(dto, meta)
        Svc->>UserC: createStaffUser({ email, name, passwordHash (bcrypt 10), phoneNumber })
        Svc->>DB: $transaction -> Invitation ACCEPTED + shopMember.create(ACTIVE)
        Svc->>UserC: assignTenantRole({ userId, roleName, tenantId: shopId })
        Svc->>Auth: authClaimsService.build() -> tokenService.issueTokens(claims, "b2b-portal")
        Ctrl->>Auth: authCookieService.write(res, "b2b-portal", tokens)
        Ctrl-->>Invitee: 200 OK { message, user, tokens } + Set-Cookie b2b-portal
    else Path B — userExists === true (Pengguna Sudah Punya Akun, Login JWT)
        Invitee->>Ctrl: POST /api/v1/vendors/staff/invitations/accept { token } (JWT)
        Ctrl->>Svc: acceptInvitation(dto, actor)
        Svc->>Svc: assertNotPlatformAdminOrStaff & cek actor.email === invitation.email
        Svc->>DB: $transaction -> Invitation ACCEPTED + shopMember.upsert(ACTIVE)
        Svc->>UserC: assignTenantRole({ userId, roleName, tenantId: shopId })
        Ctrl-->>Invitee: 200 OK { message, shopId, roleName }
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Resolusi Kuota Dinamis (`getShopAndLimits`)

- Service membaca `Shop.maxStaffQuota` dan `Shop.maxCustomRolesQuota` dari tabel `shops`, lalu memanggil `PLATFORM_SETTINGS_CONTRACT.getEffectiveShopLimits({ maxStaffQuota, maxCustomRolesQuota })`.
- Jika nilai per-toko `null`, sistem otomatis *fallback* ke pengaturan global platform (`PlatformSettings`) beserta nilai `inviteExpiryHours` (misalnya 72 jam) dan `retentionDays` (default 180 hari).
- Kuota staf dihitung dari gabungan **staf `ACTIVE` + undangan `PENDING`**: `activeStaffCount + pendingInviteCount >= limits.maxStaff` akan ditolak `400 BAD_REQUEST`.

### 3.2 Pembuatan, Pengiriman Ulang & Pencabutan Undangan

1. **Isolasi Peran Multi-Tenant**: Sebelum membuat undangan, `inviteStaff()` memanggil `getAvailableRoles(shopId)` dan memastikan `dto.roleName` cocok dengan salah satu preset sistem atau peran kustom milik `shopId` tersebut. Peran kustom milik toko lain ditolak dengan `400 BAD_REQUEST`.
2. **Keamanan Token Kriptografis**:
   - Token mentah dihasilkan via `randomBytes(32).toString('hex')` (64 karakter heksadesimal / 256-bit entropi).
   - Hanya hash **SHA-256** (`createHash('sha256').update(rawToken).digest('hex')`) yang disimpan pada kolom `ShopStaffInvitation.tokenHash` (`@unique`).
   - Tautan undangan disusun sebagai `${B2B_FRONTEND_URL || 'http://localhost:4000'}/accept-invite?token=${rawToken}` dan dikirim melalui event `user.staff_invited` ke `NotificationListener`.
3. **Penggantian Undangan Lama**: Mengundang email yang sama kembali otomatis mengubah undangan `PENDING` sebelumnya untuk `(shopId, email)` menjadi `CANCELLED`.
4. **Resend (`POST :shopId/staff/invitations/:inviteId/resend`)**: Menolak jika status sudah `ACCEPTED`, menghasilkan `rawToken` dan `tokenHash` baru, mengatur ulang `expiresAt` berdasarkan `limits.inviteExpiryHours`, mereset status ke `PENDING`, dan memancarkan ulang `user.staff_invited`.
5. **Revoke (`DELETE :shopId/staff/invitations/:inviteId`)**: Hanya undangan berstatus `PENDING` yang dapat dibatalkan menjadi `CANCELLED`.

### 3.3 Dual-Path Acceptance, Multi-Tenant Double-Job & Pewarisan Status

- **Preview Publik (`GET /api/v1/vendors/staff/invitations/verify?token=...`)**: Memeriksa `tokenHash`, status `PENDING`, dan `expiresAt` (jika lewat waktu, langsung menandai `EXPIRED` di database). Mengembalikan flag `userExists` agar frontend tahu apakah harus menampilkan form pembuatan password (Path A) atau tombol login/terima undangan (Path B).
- **Path A (`POST /api/v1/vendors/staff/invitations/activate`)**:
  - Memastikan email belum terdaftar di `UserModule` (jika sudah terdaftar, melempar `409 CONFLICT` agar pengguna memakai Path B).
  - Meng-hash password dengan `bcryptjs.hash(dto.password, 10)` dan membuat akun via `USER_CONTRACT.createStaffUser(...)`.
  - Dalam `$transaction`, menandai undangan `ACCEPTED` dan membuat `ShopMember` berstatus `ACTIVE`.
  - Menyinkronkan tenant role via `USER_CONTRACT.assignTenantRole` (*best-effort*).
  - Membangun klaim sesi via `AuthClaimsService.build(newUser.id)`, menerbitkan pasangan token bertipe audiens **`b2b-portal`** via `TokenService.issueTokens(claims, 'b2b-portal')`, dan menulis cookie HttpOnly via `AuthCookieService.write(response, 'b2b-portal', ...)`.
- **Path B (`POST /api/v1/vendors/staff/invitations/accept`)**:
  - Membutuhkan JWT valid dan email akun login harus cocok *case-insensitive* dengan `invitation.email` (jika beda → `403 FORBIDDEN`).
  - Menggunakan `tx.shopMember.upsert` pada constraint `@@unique([shopId, userId])` (sehingga staf yang pernah diberhentikan/di-suspend dapat bergabung ulang) lalu menyinkronkan tenant role.
- **Multi-Tenant Double-Job**: Karena constraint unik adalah komposit `@@unique([shopId, userId])`, satu akun `userId` dapat menjadi staf aktif di beberapa toko berbeda sekaligus, atau menjadi pemilik di Toko A sekaligus staf di Toko B. Endpoint `GET /api/v1/vendors/me/context?shopId=...` mengembalikan daftar `accessibleShops` dan memilih `activeShop` sesuai parameter.
- **Pewarisan Status Verifikasi Toko**: Pada `VendorService.getMyOnboarding()` dan `VendorService.getShopByUserId()`, bila user tidak memiliki toko sendiri, sistem mencari `shopMember.findFirst({ where: { userId, status: ACTIVE } })` sehingga staf aktif mewarisi status `ACTIVE_VERIFIED` / `VERIFIED` dari toko tempatnya bekerja tanpa harus menjalani KYC pribadi.

### 3.4 Tata Kelola Peran Kustom (Custom Role Governance)

1. **Kuota Peran Kustom**: Dicek via `existingCustomRoles.length >= (shop.maxCustomRolesQuota ?? limits.maxCustomRoles)` sebelum membuat peran baru.
2. **Reserved System Roles (8 Nama Terlarang)**: `Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Admin`, `Customer` (pengecekan *case-insensitive*).
3. **Whitelist 17 Izin Vendor (`ALLOWED_VENDOR_PERMISSIONS`)**:
   - `shop:read`, `shop:update`, `shop:courier:manage`
   - `product:read`, `product:create`, `product:update`, `product:delete`
   - `order:read`, `order:process`, `order:ship`, `order:cancel`
   - `promotion:manage`, `chat:read`, `chat:reply`
   - `wallet:read`, `wallet:withdrawal:request`, `report:read`
   - **Dikecualikan secara ketat**: `wallet:bank:manage` dan `staff:manage` tidak pernah boleh masuk ke peran kustom mana pun.
4. **Isolasi Namespace & Cascade Rename**:
   - Peran kustom disimpan di `UserModule` dengan `tenantId = shopId` melalui `USER_CONTRACT.createTenantCustomRole` / `updateTenantCustomRole` / `deleteTenantCustomRole`.
   - Saat nama peran kustom diubah (`PATCH :shopId/roles/:roleId`), service otomatis menjalankan *cascade update* pada `shopMember.updateMany({ where: { shopId, roleNameSnapshot: previousName } })` dan `shopStaffInvitation.updateMany({ where: { shopId, roleId: previousName, status: PENDING } })`.
5. **Proteksi Penghapusan (`DELETE :shopId/roles/:roleId`)**: Ditolak `400 BAD_REQUEST` jika masih ada `ShopMember` berstatus `ACTIVE` atau `ShopStaffInvitation` berstatus `PENDING` yang menggunakan peran tersebut.

### 3.5 Pembaruan & Pemberhentian Staf

- `PATCH :shopId/staff/:memberId`: Mengubah `roleName` (divalidasi ulang terhadap `getAvailableRoles(shopId)`) atau `status` (`ACTIVE`, `SUSPENDED`, `REVOKED`). Bila `roleName` berubah, memanggil `revokeTenantRole` untuk peran lama lalu `assignTenantRole` untuk peran baru.
- `DELETE :shopId/staff/:memberId`: Menghapus baris `ShopMember` dari database dan mencabut tenant role melalui `userContract.revokeTenantRole`.

> [!WARNING] Implementation Note
> Beberapa detail penting pada implementasi kode berjalan (`src/modules/vendor/service/vendor-staff.service.ts`):
> 1. **Field DTO Tidak Terpakai**: `StaffQueryDto.search` didefinisikan di DTO tetapi **tidak digunakan** di `getStaffMembers()`. Begitu pula `permissionsList` pada `CreateStaffInvitationDto` dan `UpdateStaffMemberDto` diterima oleh `ValidationPipe` tetapi **diabaikan** oleh service (hak akses selalu ditentukan dari `roleName`).
> 2. **Token Mentah pada Respons HTTP**: `inviteStaff()` (baris 353–354) dan `resendStaffInvitation()` (baris 804–805) mengembalikan `token: rawToken` dan `inviteUrl` secara langsung di dalam JSON response (bermanfaat untuk QA/testing atau fitur *Copy Invite Link*, namun perlu perhatian keamanan agar tidak tercatat di log frontend/proxy).
> 3. **Resolusi Izin Custom Role pada `GET /vendors/me/context`**: Pada `getShopContext()` (baris 1134), izin staf dihitung dengan `resolvePermissionsForRole(membership.roleNameSnapshot)` tanpa mengirimkan argumen kedua `customPermissions`. Akibatnya, staf dengan *custom role* akan mendapatkan daftar fallback `['shop:read', 'product:read', 'order:read']` pada respons `/me/context`, meskipun otorisasi API aktual oleh `PermissionsGuard` tetap membaca izin penuh dari JWT `tenant_permissions`.
> 4. **Status `SUSPENDED` Tidak Mencabut Tenant Role di `UserModule`**: `updateStaffMember()` hanya memanggil `revokeTenantRole` ketika `roleName` berubah, bukan ketika `status` diubah menjadi `SUSPENDED` atau `REVOKED`. Untuk pencabutan izin instan pada `UserModule`, gunakan `DELETE :shopId/staff/:memberId`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Kuota staf (`ACTIVE` + `PENDING`) penuh | Ditolak sebelum membuat undangan | `400 BAD_REQUEST` | Tidak ada undangan tercipta |
| Mengundang dengan nama peran kustom milik toko lain | Tidak ditemukan di `getAvailableRoles(shopId)` | `400 BAD_REQUEST` | Isolasi multi-tenant terjaga |
| Mengundang akun Platform Admin/Staff | Ditolak di `inviteStaff` | `403 FORBIDDEN` | Tidak ada undangan tercipta |
| Mengundang email pemilik toko sendiri | `existingUser.id === shop.userId` | `400 BAD_REQUEST` | Tidak ada undangan tercipta |
| Mengundang staf yang sudah berstatus `ACTIVE` | Ditemukan di `shopMember` | `409 CONFLICT` | Tidak ada undangan tercipta |
| Token undangan tidak cocok SHA-256 di DB | `findUnique({ where: { tokenHash } })` null | `404 NOT_FOUND` | Tidak ada perubahan state |
| Token undangan kedaluwarsa (`now > expiresAt`) | Update status ke `EXPIRED`, lalu tolak | `400 BAD_REQUEST` | Status undangan menjadi `EXPIRED` |
| Pengguna login menerima undangan milik email lain (Path B) | `actor.email !== invitation.email` | `403 FORBIDDEN` | Undangan tetap `PENDING` |
| Pengguna eksisting memanggil Path A `/activate` | Email sudah ada di `UserModule` | `409 CONFLICT` | Akun tidak digandakan; diarahkan ke Path B |
| Custom role memakai nama terlarang atau izin `wallet:bank:manage` / `staff:manage` | Ditolak validator reserved names / whitelist | `400 BAD_REQUEST` | Role tidak dibuat/diubah |
| Menghapus custom role yang masih dipakai staf `ACTIVE` / undangan `PENDING` | Ditolak proteksi integritas | `400 BAD_REQUEST` | Role tetap ada |
| Kegagalan `assignTenantRole` setelah Path A/B | Ditangkap `try/catch` & dicatat `logger.warn` | `200 OK` | `ShopMember` tetap dibuat, tetapi izin di `UserModule` perlu sinkronisasi ulang |

---

## 5. Concurrency & Race Conditions

- **Penerimaan Undangan Ganda (Double-Click pada `/activate` atau `/accept`)**:
  - Validasi `invitation.status !== PENDING` dilakukan **sebelum** masuk `$transaction`.
  - Pada Path A, jika dua request datang bersamaan: request pertama membuat user di `UserModule`; request kedua gagal di `createStaffUser` atau di constraint unik `shop_members(shopId, userId)`.
  - Pada Path B, `tx.shopMember.upsert` membuat permintaan kedua bersifat idempoten pada `ShopMember`, namun keduanya dapat mengeksekusi transaksi jika tiba bersamaan sebelum commit pertama selesai.
- **Race Condition Kuota Staf / Custom Role**: Pengecekan kuota (`count`) dan insert (`create`) berada di luar transaksi penguncian baris (`Shop` tidak di-lock `FOR UPDATE`), sehingga dua request `inviteStaff` atau `createCustomRole` serentak di batas kuota (N-1) secara teoretis bisa melampaui kuota sebesar +1.

---

## 6. Observability, Audit & Domain Events

- **Domain Events (`EventEmitter2`)**:
  - `user.staff_invited`: Dipancarkan oleh `inviteStaff()` dan `resendStaffInvitation()`, didengarkan oleh `NotificationListener` (`src/modules/notification/service/notification.listener.ts` baris 283) untuk mengirimkan email aktivasi/undangan.
- **Audit Log Toko (`ShopAuditPublisher` → `vendor.activity.logged`, kategori `STAFF`)**:
  - `STAFF_INVITED`, `STAFF_INVITATION_RESENT`, `STAFF_INVITATION_REVOKED`, `STAFF_INVITATION_ACCEPTED`, `STAFF_UPDATED`, `STAFF_REMOVED`, `CUSTOM_ROLE_CREATED`, `CUSTOM_ROLE_UPDATED`, `CUSTOM_ROLE_DELETED`.
- **Sinyal Monitoring**:
  - Pantau log warning `Could not sync tenant role to user module:` / `Could not revoke tenant role from user module:` yang menandakan drift antara `VendorModule` dan `UserModule`.

---

## 7. Referensi Silang

- Penyimpanan log aktivitas staf & kedaluwarsa undangan otomatis: [Alur Audit Aktivitas Toko & Pemeliharaan Terjadwal](./shop-activity-audit-and-maintenance.md)
- Pewarisan onboarding staf pada status toko: [Alur Pendaftaran Toko & Onboarding Penjual](./shop-registration-and-onboarding.md)
- Arsitektur RBAC & Cookie `b2b-portal` pada Modul User: [Otorisasi RBAC](../../user-module/20-business-flows/rbac-authorization.md)
- Referensi API Staf & Peran Kustom: [Referensi API Modul Vendor](../30-api-reference/README.md)
