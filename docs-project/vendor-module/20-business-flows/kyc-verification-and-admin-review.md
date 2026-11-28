---
title: Alur Verifikasi KYC & Review Admin (KYC Verification & Admin Review)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/controller/admin-vendor.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/dto/submit-verification.dto.ts
  - src/modules/vendor/dto/vendor.dto.ts
  - src/modules/vendor/dto/admin-vendor-query.dto.ts
  - src/modules/notification/service/notification.listener.ts
---

# Alur Verifikasi KYC & Review Admin (KYC Verification & Admin Review)

Dokumen ini menjelaskan alur pengajuan ulang dokumen KYC (KTP & NPWP) oleh penjual, peninjauan antrean toko oleh Admin Platform, keputusan persetujuan/penolakan verifikasi, penangguhan (*suspend*) serta penghapusan toko, dan implikasinya terhadap upgrade tier dompet penjual (`BASIC` → `VERIFIED`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjaga kepatuhan (*Know Your Customer / KYC*) dan menekan risiko penipuan (*merchant fraud*) dengan membedakan kapabilitas toko baru (`ACTIVE_BASIC`) dan toko terverifikasi penuh (`ACTIVE_VERIFIED`). Setelah lolos tinjauan Admin, limit penarikan bulanan Rp 5.000.000 pada dompet penjual dihapus (tidak terbatas).
- **Aktor Terlibat**:
  - **Vendor Owner**: Mengajukan atau mengajukan ulang dokumen KTP/NPWP melalui `POST /api/v1/vendors/me/verification`.
  - **Platform Admin**: Melihat daftar toko (`vendor:read`), memverifikasi dokumen KYC (`vendor:verify`), mengubah status persetujuan/penangguhan toko (`vendor:approve`), atau menghapus toko (`vendor:delete`).
  - **Sistem (`VendorService`, `USER_CONTRACT`, `NotificationListener`)**: Menjalankan pembaruan status toko, upgrade tier `SellerWallet`, sinkronisasi peran `Vendor Owner`, dan memancarkan event notifikasi.
- **Prakondisi**:
  - Untuk pengajuan KYC: Pemilik toko sudah memiliki record `Shop` dan telah mengunggah dokumen KTP (serta NPWP opsional) ke penyimpanan media aman (`@IsSafeStorageUrl()`).
  - Untuk peninjauan Admin: Admin terautentikasi (`JwtAuthGuard`) dan memiliki permission platform yang sesuai (`PermissionsGuard` + `@RequirePermissions`).

### Perbandingan Kapabilitas `ACTIVE_BASIC` vs `ACTIVE_VERIFIED`

| Aspek | `ACTIVE_BASIC` (`WalletTier.BASIC`) | `ACTIVE_VERIFIED` (`WalletTier.VERIFIED`) |
|---|---|---|
| Status Verifikasi (`verificationStatus`) | `UNVERIFIED`, `PENDING_REVIEW`, atau `REJECTED` | `VERIFIED` (`verifiedAt` & `verifiedBy` terisi) |
| Badge Publik (`toPublicShop.isVerified`) | `false` | `true` |
| Limit Penarikan Bulanan (`monthlyWithdrawalLimit`) | **Rp 5.000.000 / bulan**\* | **`null` (Tidak Terbatas / Unlimited)**\* |
| Akses Seller Center (`sellerCenterEligible`) | `true` (bisa kelola profil & bersiap jualan) | `true` (`nextAction: OPEN_SELLER_CENTER`) |
| Buffer Saldo Wajib (`WithdrawalService`) | Tetap berlaku: Rp 600.000 | Tetap berlaku: Rp 600.000 |

\* *Catatan Implementasi Aktual*: Pada kode berjalan, upgrade `SellerWallet` dari `BASIC` ke `VERIFIED` bersifat **satu arah** (`verifyShop(REJECT)` maupun `approveShop(ACTIVE_BASIC/SUSPENDED)` tidak pernah menurunkan dompet kembali ke `BASIC` / Rp 5.000.000). Selain itu, `WithdrawalService` hanya mengecek `wallet.tier` (tidak mengecek `shop.verificationStatus`) dan belum meng-increment `monthlyWithdrawnAmount`. Lihat [Bagian 5 — Concurrency & Race Conditions](#5-concurrency--race-conditions) serta [Security Backlog](../40-security/security-controls.md).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Vendor Owner
    actor Admin as Platform Admin
    participant Ctrl as VendorController / AdminVendorController
    participant Svc as VendorService
    participant DB as PostgreSQL (Vendor DB)
    participant UserC as USER_CONTRACT (UserModule)
    participant Evt as EventEmitter2 (NotificationListener)

    Note over Owner,Evt: Alur A — Pengajuan / Pengajuan Ulang Dokumen KYC
    Owner->>Ctrl: POST /api/v1/vendors/me/verification { ktpUrl, npwpUrl? }
    Ctrl->>Svc: getShopByUserId(user.sub) lalu submitVerification(shop.id, ktpUrl, npwpUrl, user.sub)
    Svc->>Svc: Cek shop.userId === userId & ktpUrl wajib terisi
    Svc->>DB: UPDATE shops SET documentKtpUrl, documentNpwpUrl, verificationStatus = 'PENDING_REVIEW'
    Svc->>UserC: getUserById(shop.userId)
    Svc->>Evt: emit("vendor.verification_requested")
    Ctrl-->>Owner: 201 Created (Updated Shop)

    Note over Admin,Evt: Alur B — Antrean & Review KYC oleh Admin
    Admin->>Ctrl: GET /api/v1/admin/shops?verificationStatus=PENDING_REVIEW
    Ctrl->>Svc: getAllShops(query)
    Svc->>DB: findMany + 5 count agregasi (Promise.all)
    Ctrl-->>Admin: 200 OK { data, meta, summary }

    Admin->>Ctrl: PUT /api/v1/vendors/:shopId/verify { action: "APPROVE" | "REJECT", reason? }
    Ctrl->>Svc: verifyShop(shopId, action, reason, user.sub)
    Svc->>DB: BEGIN $transaction
    alt action === "APPROVE"
        Svc->>DB: UPDATE shops SET verificationStatus='VERIFIED', status='ACTIVE_VERIFIED', verifiedAt, verifiedBy, rejectionReason=null
        Svc->>DB: UPDATE seller_wallets SET tier='VERIFIED', monthlyWithdrawalLimit=null
        Svc->>Evt: emit("vendor.verified")
        Svc->>UserC: syncVendorOwnerRole (assignUserRoleToTenant)
    else action === "REJECT"
        Svc->>DB: UPDATE shops SET verificationStatus='REJECTED', status='ACTIVE_BASIC', rejectionReason=reason, verifiedAt=null, verifiedBy=null
        Svc->>Evt: emit("vendor.verification_rejected")
    end
    Svc->>DB: COMMIT $transaction
    Ctrl-->>Admin: 200 OK (Updated Shop)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Pengajuan Verifikasi oleh Penjual (`POST /api/v1/vendors/me/verification`)

1. **Resolusi Toko**: Controller memanggil `getShopByUserId(user.sub)` (yang juga memeriksa segregasi portal via `assertNotPlatformAdminOrStaff`), lalu memanggil `submitVerification(shop.id, body.ktpUrl, body.npwpUrl, user.sub)`.
2. **Validasi Kepemilikan Ketat**: Meskipun `getShopByUserId` dapat mengembalikan toko milik staf aktif, di dalam `submitVerification` terdapat pemeriksaan eksplisit `if (userId && shop.userId !== userId)` yang melempar `403 FORBIDDEN`. Dengan demikian, **hanya pemilik sah toko (`Shop.userId`)** yang dapat mengajukan dokumen KYC, bukan staf.
3. **Validasi Dokumen (`SubmitVerificationDto`)**:
   - `ktpUrl`: wajib (`@IsNotEmpty()`), maksimal 1000 karakter, lolos `@IsSafeStorageUrl()`.
   - `npwpUrl`: opsional, maksimal 1000 karakter, lolos `@IsSafeStorageUrl()`.
4. **Mutasi & Event**: Memperbarui `documentKtpUrl`, `documentNpwpUrl`, dan mengatur `verificationStatus = 'PENDING_REVIEW'`, lalu memancarkan event `vendor.verification_requested`.

> [!WARNING] Implementation Note
> Meskipun `ErrorCode.KYC_ALREADY_PENDING` dan `ErrorCode.VENDOR_ALREADY_VERIFIED` telah didefinisikan pada `src/core/exceptions/error-codes.ts`, method `VendorService.submitVerification()` saat ini **belum** memvalidasi status sebelumnya sebelum menimpa `verificationStatus` menjadi `PENDING_REVIEW`. Artinya, pemilik toko yang sudah `VERIFIED` atau sedang `PENDING_REVIEW` secara teknis masih dapat menimpa URL KTP/NPWP dan menurunkan `verificationStatus` kembali ke `PENDING_REVIEW`. Frontend wajib menyembunyikan tombol pengajuan ulang bila status sudah `PENDING_REVIEW` atau `VERIFIED`.

### 3.2 Antrean Review Admin (`GET /api/v1/admin/shops`)

- Dilindungi `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions({ action: 'vendor:read' })`.
- Mendukung filter `status`, `verificationStatus`, `search` (case-insensitive pada `name`, `slug`, `category`, `city`, `province`), `sortBy` (whitelist: `name`, `category`, `status`, `verificationStatus`, `createdAt`, `updatedAt`), `sortOrder` (`asc`/`desc`), `page`, dan `limit` (dibatasi 1–100).
- **Backward Compatibility Mapping**: Jika query `status` dikirim bernilai `PENDING_APPROVAL` atau `PENDING_REVIEW`, service memetakannya ke filter `whereClause.verificationStatus = VerificationStatus.PENDING_REVIEW`.
- **Respons Agregat**: Mengembalikan `{ data: shops, meta: paginationMeta, summary: { pendingReview, activeVerified, suspended, total } }`. Field `summary` diteruskan di level atas respons oleh `ResponseInterceptor`. Catatan: angka `summary.pendingReview` menghitung gabungan `PENDING_REVIEW` dan `UNVERIFIED`.

### 3.3 Verifikasi Dokumen KYC (`PUT /api/v1/vendors/:shopId/verify`)

- Dilindungi `@RequirePermissions({ action: 'vendor:verify' })`. Menerima `VerifyShopDto`: `action` (`'APPROVE' | 'REJECT'`) dan `reason` (opsional).
- Dijalankan di dalam `prisma.$transaction`:
  - **Jika `APPROVE`**:
    1. `Shop.verificationStatus = 'VERIFIED'`, `Shop.status = ACTIVE_VERIFIED`, `rejectionReason = null`, `verifiedAt = new Date()`, `verifiedBy = adminId`.
    2. `SellerWallet` di-upgrade: `tier = 'VERIFIED'` dan `monthlyWithdrawalLimit = null` (unlimited).
    3. Memancarkan `vendor.verified` dan memanggil `syncVendorOwnerRole(shop.userId, shop.id)` (`USER_CONTRACT.assignUserRoleToTenant(email, 'Vendor Owner', shopId)` secara *best-effort* dengan try/catch).
  - **Jika `REJECT`**:
    1. `Shop.verificationStatus = 'REJECTED'`, `Shop.status = ACTIVE_BASIC`, `rejectionReason = reason`, `verifiedAt = null`, `verifiedBy = null`.
    2. Memancarkan `vendor.verification_rejected` beserta `reason`.

### 3.4 Persetujuan Status & Penangguhan Toko (`PUT /api/v1/vendors/:shopId/approve`)

- Dilindungi `@RequirePermissions({ action: 'vendor:approve' })`. Menerima `ApproveShopDto`: `status` (`ShopStatus`), `approvalNotes?`, dan `adminId`.
- Dijalankan di dalam `prisma.$transaction`:
  - Memperbarui `Shop.status = status`, `verifiedBy = adminId`.
  - Jika `status === ShopStatus.ACTIVE_VERIFIED`: mengatur `verifiedAt = new Date()`, `verificationStatus = 'VERIFIED'`, dan meng-upgrade `SellerWallet` menjadi `tier: 'VERIFIED'`, `monthlyWithdrawalLimit: null`. Setelah transaksi commit, memancarkan `vendor.approved` dan menjalankan `syncVendorOwnerRole`.
  - Jika `status === ShopStatus.SUSPENDED`: menyimpan `rejectionReason = approvalNotes`. Setelah transaksi commit, memancarkan `vendor.suspended` dengan `reason: approvalNotes || 'Violation of terms'`.

> [!WARNING] Implementation Note
> Terdapat tiga hal teknis penting pada alur admin yang perlu diperhatikan developer:
>
> 1. Pada `ApproveShopDto` (`src/modules/vendor/dto/vendor.dto.ts` baris 138–140), field `adminId` memiliki dekorator `@IsString() @IsNotEmpty()`, padahal `VendorController.approveShop` selalu menimpanya dengan `approveShopDto.adminId = user.sub`. Karena `ValidationPipe` berjalan sebelum method controller, klien tetap wajib menyertakan string `adminId` tidak kosong pada request body agar tidak ditolak `400 VALIDATION_ERROR`.
> 2. Pada `VendorService.verifyShop()` (`vendor.service.ts` baris 596–650), panggilan `getUserInfo()`, `eventEmitter.emit()`, dan `syncVendorOwnerRole()` berada **di dalam** callback `prisma.$transaction()`. Jika commit transaksi gagal di akhir, notifikasi email/event berpotensi sudah terlanjur terkirim.
> 3. **Asimetri Upgrade `SellerWallet` Satu Arah & Tanpa *Optimistic Locking***: Baik `verifyShop()` maupun `approveShop()` belum memeriksa kondisi status sebelumnya (*status transition guard* / *optimistic locking*), dan sama seperti `verifyShop('REJECT')`, `approveShop()` ketika menyetel status ke `ACTIVE_BASIC` atau `SUSPENDED` **tidak pernah** menurunkan `SellerWallet` kembali ke tier `BASIC` (`monthlyWithdrawalLimit: 5000000`). Dampaknya pada race condition paralel dijelaskan di [Bagian 5 — Concurrency & Race Conditions](#5-concurrency--race-conditions) dan [Alur Penarikan Dana](./withdrawals-and-iris-payout.md).

### 3.5 Penghapusan Toko (`DELETE /api/v1/vendors/:shopId`)

- Dilindungi `@RequirePermissions({ action: 'vendor:delete' })`.
- Memanggil `getShopById(shopId)` lalu langsung mengeksekusi `prisma.shop.delete({ where: { id: shopId } })`.

> [!WARNING] Implementation Note
> `deleteShop()` melakukan **hard delete** permanen pada tabel `shops`. Karena seluruh tabel anak (`seller_wallets`, `wallet_transactions`, `withdrawals`, `shop_bank_accounts`, `shop_members`, `shop_activity_logs`) dikonfigurasi `onDelete: Cascade` di `src/prisma/vendor/schema.prisma`, penghapusan toko akan menghapus seluruh jejak buku besar keuangan dan audit toko secara permanen. Untuk penonaktifan operasional, gunakan `PUT /api/v1/vendors/:shopId/approve` dengan status `SUSPENDED` atau `INACTIVE`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Staf toko (bukan owner) memanggil `POST /vendors/me/verification` | `shop.userId !== userId` menolak akses | `403 FORBIDDEN` | Tidak ada perubahan state |
| `ktpUrl` kosong atau URL di luar domain storage sah | Ditolak oleh `SubmitVerificationDto` (`@IsSafeStorageUrl`) | `400 VALIDATION_ERROR` | Tidak ada perubahan state |
| Pemanggil `GET /admin/shops` atau `PUT /vendors/:shopId/verify` tanpa permission | Diblokir oleh `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada perubahan state |
| `shopId` tidak ditemukan pada `/approve`, `/verify`, atau `DELETE` | `getShopById()` melempar exception | `404 SHOP_NOT_FOUND` | Tidak ada perubahan state |
| `ApproveShopDto` tidak menyertakan `adminId` pada JSON body | Ditolak `ValidationPipe` sebelum masuk controller | `400 VALIDATION_ERROR` | Tidak ada perubahan state |
| `syncVendorOwnerRole()` gagal saat admin menyetujui toko | Error ditangkap & di-log (`logger.error`); transaksi verifikasi tetap sukses | `200 OK` | Status toko & dompet tetap `VERIFIED`; role akan dipulihkan otomatis saat pemilik membuka `GET /vendors/me/onboarding` |
| `sellerWallet` tidak ada saat `APPROVE` | `tx.sellerWallet.update` gagal karena record tidak ditemukan (`P2025`) | `404 NOT_FOUND` (atau `500`) | Seluruh `$transaction` di-rollback atomik |

---

## 5. Concurrency & Race Conditions

- **Review Admin Ganda (Dua Admin Meninjau Toko yang Sama)**:
  - Baik `verifyShop()` maupun `approveShop()` belum menggunakan *optimistic concurrency check* (misalnya memeriksa `where: { id: shopId, verificationStatus: 'PENDING_REVIEW' }`).
  - Jika Admin A menekan `APPROVE` dan Admin B menekan `REJECT` hampir bersamaan, berlaku kebijakan *last-write-wins* pada status `Shop`, **namun** perhatikan asimetri pada `SellerWallet`: `APPROVE` menaikkan `SellerWallet.tier` menjadi `VERIFIED` dan `monthlyWithdrawalLimit = null`, sedangkan cabang `REJECT` tidak mengembalikan `SellerWallet` ke tier `BASIC`.
- **Mitigasi Operasional**: Panel Admin sebaiknya menonaktifkan tombol verifikasi bagi toko yang `verificationStatus`-nya sudah bukan `PENDING_REVIEW`, dan tim backend disarankan menambahkan guard status transisi di masa depan.

---

## 6. Observability, Audit & Domain Events

- **Domain Events (`EventEmitter2` → `NotificationListener`)**:
  - `vendor.verification_requested`: `{ shopId, userId, userEmail, userName, shopName, timestamp }` (dipicu oleh `registerShop` & `submitVerification`).
  - `vendor.verified`: `{ shopId, userId, userEmail, userName, shopName, verifiedAt, timestamp }` (dipicu oleh `verifyShop` saat `APPROVE`).
  - `vendor.verification_rejected`: `{ shopId, userId, userEmail, userName, shopName, reason, timestamp }` (dipicu oleh `verifyShop` saat `REJECT`).
  - `vendor.approved`: `{ shopId, userId, userEmail, userName, shopName, timestamp }` (dipicu oleh `approveShop` saat `ACTIVE_VERIFIED`).
  - `vendor.suspended`: `{ shopId, userId, userEmail, shopName, reason, timestamp }` (dipicu oleh `approveShop` saat `SUSPENDED`).
- **Audit Trail Database**:
  - Field `Shop.verifiedAt`, `Shop.verifiedBy`, dan `Shop.rejectionReason` merekam jejak keputusan verifikasi terakhir pada tabel `shops`.
  - Aksi admin di atas belum memancarkan event ke `ShopActivityLog` (`shop_activity_logs` dikhususkan untuk aktivitas internal tenant toko).
- **Sinyal Monitoring**:
  - Pantau metrik `summary.pendingReview` dari `GET /api/v1/admin/shops` untuk menjaga SLA tinjauan KYC.
  - Pantau log error `Failed to sync Vendor Owner role:` pada `VendorService`.

---

## 7. Referensi Silang

- Tahap sebelum verifikasi (registrasi & state machine): [Alur Pendaftaran Toko & Onboarding Penjual](./shop-registration-and-onboarding.md)
- Dampak upgrade tier `BASIC` → `VERIFIED` pada limit tarik dana: [Alur Penarikan Dana & Midtrans IRIS](./withdrawals-and-iris-payout.md)
- Model Data `Shop` & `SellerWallet`: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- Referensi Endpoint Admin & Vendor: [Referensi API Modul Vendor](../30-api-reference/README.md)
