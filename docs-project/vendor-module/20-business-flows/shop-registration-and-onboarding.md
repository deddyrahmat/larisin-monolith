---
title: Alur Pendaftaran Toko & Onboarding Penjual (Shop Registration & Onboarding)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/service/vendor-role.reconciler.ts
  - src/modules/vendor/dto/register-shop.dto.ts
  - src/modules/vendor/presenter/shop.presenter.ts
---

# Alur Pendaftaran Toko & Onboarding Penjual (Shop Registration & Onboarding)

Dokumen ini menjelaskan alur lengkap bagaimana pengguna biasa (*Customer*) mendaftar menjadi penjual (*Vendor Owner*) pada Larisin Monolith, cara kerja *state machine* onboarding (`VendorOnboardingPolicy`), mekanisme *Idempotency-Key* 24 jam, kompensasi kegagalan sinkronisasi peran (*role sync*), serta *self-healing* peran lintas modul.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pelanggan yang sudah memiliki akun Larisin membuka toko secara mandiri (*self-service*) melalui model *Hybrid Onboarding*: toko langsung berstatus `ACTIVE_BASIC` dengan `SellerWallet` bertier `BASIC` (limit tarik dana Rp 5.000.000/bulan) sembari dokumen KTP masuk antrean tinjauan KYC Admin (`PENDING_REVIEW`).
- **Aktor Terlibat**:
  - **Customer (Calon Vendor Owner)**: Pengguna terdaftar yang ingin membuka toko.
  - **Vendor Staff (Aktif)**: Anggota staf toko yang memanggil `GET /api/v1/vendors/me/onboarding` untuk mewarisi status verifikasi toko tempat ia bekerja.
  - **Sistem (`VendorService`, `VendorRoleReconciler`, `USER_CONTRACT`, `NotificationListener`)**: Menjalankan validasi segregasi portal, pembuatan entitas toko & dompet, sinkronisasi peran tenant `Vendor Owner`, dan pengiriman notifikasi.
- **Prakondisi**:
  - Pengguna wajib memiliki Access Token JWT valid (`JwtAuthGuard`).
  - Pengguna **bukan** Platform Admin maupun Platform Staff (`userContract.isPlatformAdminOrStaff(userId) === false`). Aturan *Strict Portal Segregation* memblokir akun internal platform dari memiliki toko.
  - Pengguna belum memiliki toko (`Shop.userId` bersifat `@unique`, maksimal 1 toko per pemilik).
  - Pengguna sudah mengunggah foto KTP terlebih dahulu melalui endpoint media onboarding agar memperoleh URL penyimpanan yang sah (`ktpUrl`, `documentKtpUrl`, atau `documentUrl`).

---

## 2. Diagram Alur

### 2.1 State Machine Onboarding (`VendorOnboardingPolicy`)

Fungsi deterministik `resolveOnboarding(shop)` pada `src/modules/vendor/domain/vendor-onboarding.policy.ts` memetakan kombinasi `Shop.status` dan `Shop.verificationStatus` menjadi `state`, `nextAction`, dan flag `sellerCenterEligible`.

```mermaid
stateDiagram-v2
    [*] --> NOT_REGISTERED : "shop == null (nextAction: REGISTER_SHOP, eligible: false)"

    NOT_REGISTERED --> KYC_PENDING : "POST /vendors/register (ACTIVE_BASIC + PENDING_REVIEW)"
    NOT_REGISTERED --> KYC_REQUIRED : "Toko dibuat tanpa KTP / UNVERIFIED (nextAction: SUBMIT_KYC)"

    KYC_REQUIRED --> KYC_PENDING : "POST /vendors/me/verification (nextAction: WAIT_REVIEW)"
    KYC_PENDING --> VERIFIED : "Admin APPROVE via /verify atau /approve (nextAction: OPEN_SELLER_CENTER)"
    KYC_PENDING --> KYC_REJECTED : "Admin REJECT via /verify (nextAction: RESUBMIT_KYC)"

    KYC_REJECTED --> KYC_PENDING : "POST /vendors/me/verification (unggah ulang KTP/NPWP)"

    KYC_REQUIRED --> SUSPENDED : "Admin set status SUSPENDED"
    KYC_PENDING --> SUSPENDED : "Admin set status SUSPENDED"
    VERIFIED --> SUSPENDED : "Admin set status SUSPENDED (nextAction: CONTACT_SUPPORT)"
    KYC_REJECTED --> SUSPENDED : "Admin set status SUSPENDED"
```

### 2.2 Sequence Diagram Registrasi & Self-Healing Onboarding

```mermaid
sequenceDiagram
    autonumber
    actor User as Customer (JWT)
    participant Ctrl as VendorController
    participant Svc as VendorService
    participant Redis as Redis Store
    participant DB as PostgreSQL (Vendor DB)
    participant Rec as VendorRoleReconciler
    participant UserC as USER_CONTRACT (UserModule)
    participant Evt as EventEmitter2

    User->>Ctrl: POST /api/v1/vendors/register (Header: Idempotency-Key?)
    Ctrl->>Svc: registerShop(user.sub, dto, idempotencyKey)
    Svc->>UserC: isPlatformAdminOrStaff(ownerId)
    alt Akun Platform Admin / Staff
        Svc-->>User: 403 SELLER_CENTER_NOT_ELIGIBLE
    end

    opt Header Idempotency-Key disertakan
        Svc->>Redis: GET idem:vendor-register:{ownerId}:{key}
        alt Cache Hit
            Redis-->>Svc: JSON result tersimpan
            Svc-->>User: 201 Created (Respons idempoten identik)
        end
    end

    Svc->>DB: shop.findUnique({ where: { userId: ownerId } })
    alt Sudah memiliki toko
        Svc-->>User: 409 VENDOR_ALREADY_REGISTERED (+ onboarding payload)
    end

    Svc->>Svc: pickSafeStorageUrl(ktpUrl, documentKtpUrl, documentUrl, ktpFileId)
    alt Tidak ada URL KTP yang sah
        Svc-->>User: 400 KYC_DOCUMENT_REQUIRED
    end

    Svc->>DB: shop.create (ACTIVE_BASIC, PENDING_REVIEW) + nested wallet.create (BASIC, limit 5.000.000)
    Svc->>Rec: ensureOwnerRole(ownerId, shop.id)
    Rec->>UserC: hasTenantRole(ownerId, "Vendor Owner", shop.id)
    alt Belum punya peran Vendor Owner
        Rec->>UserC: assignTenantRole({ userId, roleName: "Vendor Owner", tenantId: shop.id })
        alt Gagal sinkronisasi peran
            Svc->>DB: Kompensasi: sellerWallet.delete + shop.delete
            Svc-->>User: 503 VENDOR_ROLE_SYNC_FAILED
        end
    end

    Svc->>UserC: getUserById(shop.userId)
    Svc->>Evt: emit("vendor.created") & emit("vendor.verification_requested")
    opt Header Idempotency-Key disertakan
        Svc->>Redis: SET idem:vendor-register:{ownerId}:{key} EX 86400
    end
    Svc-->>Ctrl: { shop: toOwnerShopSummary(shop), onboarding }
    Ctrl-->>User: 201 Created (ResponseInterceptor Envelope)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Validasi Input & Strict Portal Segregation

1. **Autentikasi**: Endpoint `POST /api/v1/vendors/register` dan `GET /api/v1/vendors/me/onboarding` dilindungi `JwtAuthGuard`. Identitas pemanggil diambil dari `user.sub` pada JWT payload.
2. **Strict Portal Segregation**: `VendorService.assertNotPlatformAdminOrStaff(ownerId)` memanggil `USER_CONTRACT.isPlatformAdminOrStaff(ownerId)`. Jika bernilai `true`, sistem menolak permintaan dengan `403 Forbidden` (`SELLER_CENTER_NOT_ELIGIBLE`) agar tidak terjadi pencampuran hak akses admin platform dan tenant penjual.
3. **Validasi DTO (`RegisterShopDto`)**:
   - `name`: string 3–60 karakter.
   - `description`: string 20–1000 karakter.
   - `category`: salah satu dari `ELECTRONICS`, `FASHION`, `FOOD`, `HOME`, `BEAUTY`, `OTHER`.
   - `bankCode`: salah satu dari `BCA`, `MANDIRI`, `BNI`, `BRI`, `BSI`, `PERMATA`, `CIMB`.
   - `bankAccountNumber`: 8–20 digit angka (`/^\d{8,20}$/`).
   - `bankAccountName`: string 3–100 karakter.
   - `addressCity`: string 2–100 karakter (`addressProvince`, `addressStreet` opsional; `addressPostalCode` 5 digit `/^\d{5}$/` opsional).
   - **URL Media Aman (`@IsSafeStorageUrl`)**: Menerima `ktpUrl`, `documentKtpUrl`, `documentUrl`, `logoUrl`, `bannerUrl` (dan field legacy `ktpFileId`, `logoFileId`, `bannerFileId` yang pada level DTO mengizinkan UUID, namun pada level service difilter ketat oleh `pickSafeStorageUrl(..., { allowUuid: false })` sehingga UUID mentah tidak pernah tersimpan di kolom URL publik).

### 3.2 Idempotency-Key 24 Jam

- Jika klien mengirimkan header `Idempotency-Key`, service memeriksa key Redis:
  - Format key: `idem:vendor-register:{ownerId}:{idempotencyKey}`
  - TTL: **86.400 detik (24 jam)** disimpan setelah seluruh proses registrasi dan *role sync* sukses.
- Jika key sudah ada di Redis, service langsung mengembalikan objek JSON hasil registrasi sebelumnya tanpa menyentuh database lagi.

### 3.3 Pembuatan Slug, Toko, dan Dompet

1. **Pemeriksaan Duplikasi Pemilik**: Mencari `prisma.shop.findUnique({ where: { userId: ownerId } })`. Jika ditemukan, melempar `409 Conflict` (`VENDOR_ALREADY_REGISTERED`) beserta detail `{ onboarding: resolveOnboarding(existingShop) }` agar frontend dapat langsung mengarahkan pengguna ke halaman status onboarding.
2. **Pembuatan Slug**:
   - `baseSlug`: huruf kecil dari `dto.name`, karakter non-alfanumerik diubah menjadi `-`, lalu `-` di awal/akhir dihapus.
   - Suffix acak: `Math.random().toString(36).substring(2, 6)` (4 karakter base-36).
   - Hasil akhir: `${baseSlug}-${suffix}` (contoh: `toko-elektronik-jaya-k8m2`).
3. **Mutasi Database (`prisma.shop.create`)**:
   - Membuat record `Shop` dengan `status: ShopStatus.ACTIVE_BASIC` dan `verificationStatus: VerificationStatus.PENDING_REVIEW` (otomatis `PENDING_REVIEW` karena KTP wajib ada saat registrasi).
   - Sekaligus membuat relasi nested `SellerWallet` dalam satu operasi atomik Prisma:
     - `tier: 'BASIC'`
     - `balance: 0`
     - `monthlyWithdrawalLimit: 5000000` (Rp 5.000.000/bulan).

> [!WARNING] Implementation Note
> Pada kode aktual `VendorService.registerShop()` (`src/modules/vendor/service/vendor.service.ts` baris 127–157), informasi rekening bank (`bankCode`, `bankAccountNumber`, `bankAccountName`) masih disimpan ke kolom legacy pada tabel `shops` (bukan otomatis membuat record di tabel `shop_bank_accounts`), dan proses registrasi **tidak** membuat baris di tabel `shop_members` dengan `isOwner: true`. Kepemilikan pemilik toko diverifikasi melalui `Shop.userId` dan penetapan peran tenant `Vendor Owner` di `UserModule`. Sebelum melakukan penarikan saldo (*withdrawal*), pemilik toko tetap harus mendaftarkan rekening terverifikasi OTP pada fitur `ShopBankAccount`.

### 3.4 Sinkronisasi Peran & Kompensasi Rollback (`VendorRoleReconciler`)

- Setelah `Shop` dan `SellerWallet` tercipta, `VendorService` memanggil `roleReconciler.ensureOwnerRole(ownerId, shop.id)`.
- `VendorRoleReconciler` mengecek `userContract.hasTenantRole(userId, 'Vendor Owner', shopId)`. Jika `false`, ia memanggil `userContract.assignTenantRole({ userId, roleName: 'Vendor Owner', tenantId: shopId })`.
- **Kompensasi Saga**: Jika `ensureOwnerRole` gagal (melempar error karena `result.success === false` atau gangguan lintas modul), blok `catch` di `registerShop` mengeksekusi kompensasi manual:
  1. `prisma.sellerWallet.delete({ where: { shopId: shop.id } })`
  2. `prisma.shop.delete({ where: { id: shop.id } })`
  3. Melempar `503 Service Unavailable` dengan `error.code = VENDOR_ROLE_SYNC_FAILED`.
- **Self-Healing pada `GET /api/v1/vendors/me/onboarding`**:
  - Jika pengguna adalah pemilik toko (`shop.findUnique({ where: { userId: ownerId } })`), endpoint memanggil kembali `roleReconciler.ensureOwnerRole(ownerId, shop.id)` untuk memulihkan peran `Vendor Owner` secara otomatis jika pernah hilang atau tidak sinkron.
  - Jika pengguna bukan pemilik, service mengecek `shopMember.findFirst({ where: { userId: ownerId, status: ShopMemberStatus.ACTIVE } })` sehingga **staf toko aktif mewarisi status onboarding & verifikasi toko** tempatnya bekerja.
  - Respons mengembalikan `{ state, nextAction, sellerCenterEligible, shop: toOwnerShopSummary(shop), checklist: [] }`.

> [!WARNING] Implementation Note
> Field `checklist` pada `GET /api/v1/vendors/me/onboarding` (`vendor.service.ts` baris 227) saat ini masih mengembalikan array kosong statis (`[]`) sebagai placeholder (`// Mock checklist`). Selain itu, `toOwnerShopSummary()` menyamarkan nomor rekening dengan format `••••1234` dari kolom legacy `shop.bankAccountNumber`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Admin / Staf Platform mencoba mendaftar atau cek onboarding | Diblokir oleh `assertNotPlatformAdminOrStaff()` | `403 SELLER_CENTER_NOT_ELIGIBLE` | Tidak ada perubahan state |
| Validasi field DTO gagal (nama < 3 char, bankCode tidak didukung, URL tidak aman) | Ditolak oleh `ValidationPipe` & `@IsSafeStorageUrl` | `400 VALIDATION_ERROR` | Tidak ada perubahan state |
| URL KTP kosong atau hanya mengirim raw UUID di `ktpFileId` | `pickSafeStorageUrl(..., { allowUuid: false })` mengembalikan `undefined` | `400 KYC_DOCUMENT_REQUIRED` | Tidak ada perubahan state |
| Pemilik sudah memiliki toko | `shop.findUnique({ where: { userId } })` menemukan record lama | `409 VENDOR_ALREADY_REGISTERED` (dengan `details.onboarding`) | Tidak ada perubahan state |
| Request ulang dengan `Idempotency-Key` sama dalam 24 jam | Mengembalikan respons JSON dari cache Redis | `201 Created` (respons asli) | Tidak membuat toko ganda |
| Gagal menetapkan role `Vendor Owner` di `UserModule` | `ensureOwnerRole` melempar exception; `catch` menghapus wallet & shop | `503 VENDOR_ROLE_SYNC_FAILED` | Kompensasi menghapus `SellerWallet` dan `Shop` |
| Tabrakan slug 4 karakter acak (sangat jarang) | Constraint `@unique` pada `shops.slug` menolak insert Prisma (`P2002`) | `409 CONFLICT` (dipetakan `GlobalExceptionFilter`) | Insert gagal; pengguna dapat mencoba ulang |
| Redis mati saat menyimpan/membaca `Idempotency-Key` | Exception Redis naik jika `idempotencyKey` dikirim | `500 INTERNAL_SERVER_ERROR` | Jika terjadi setelah `shop.create`, toko & role tetap ada tetapi cache idempotensi tidak tersimpan |

---

## 5. Concurrency & Race Conditions

- **Double-Click / Retry Jaringan dengan `Idempotency-Key`**:
  - `registerShop` membaca cache Redis di awal (`GET`) dan menulisnya di akhir (`SET`). **Tidak ada Redis distributed lock (`SET NX`)** selama proses sedang berlangsung (*in-flight*).
  - Jika dua request paralel tiba pada milidetik yang sama sebelum request pertama selesai menulis Redis:
    1. Keduanya lolos pengecekan `findUnique({ where: { userId } })`.
    2. Database PostgreSQL menjadi garda terakhir melalui constraint unik `shops_userId_key` (`@unique` pada `Shop.userId`).
    3. Request kedua gagal di level database (`P2002`) dan dikembalikan sebagai `409 CONFLICT` tanpa menciptakan toko ganda.
- **Race Condition Kompensasi**: Karena `sellerWallet.delete` dan `shop.delete` dijalankan berurutan tanpa `$transaction`, kegagalan jaringan tepat di antara kedua query berpotensi meninggalkan `Shop` tanpa `SellerWallet` (meski `onDelete: Cascade` ada di arah `Shop -> SellerWallet`, bukan sebaliknya).

---

## 6. Observability, Audit & Domain Events

- **Domain Events (`EventEmitter2`)**:
  - `vendor.created`: Dipancarkan setelah registrasi dan *role sync* sukses dengan payload `{ shopId, userId, userEmail, userName, shopName, tier: 'BASIC', timestamp }`. Didengarkan oleh `NotificationListener` (`src/modules/notification/service/notification.listener.ts`) untuk mengirim email selamat datang penjual.
  - `vendor.verification_requested`: Dipancarkan langsung setelah `vendor.created` dengan payload `{ shopId, userId, userEmail, userName, shopName, timestamp }`. Didengarkan oleh `NotificationListener` untuk memberi tahu bahwa dokumen KYC sedang dalam antrean review.
- **Audit Log**:
  - Registrasi toko baru belum memancarkan `ShopAuditPublisher` (`shop_activity_logs`), karena log aktivitas operasional baru relevan setelah toko aktif.
- **Sinyal Monitoring**:
  - Pantau log `VendorRoleReconciler`: `User {userId} is missing Vendor Owner role for shop {shopId}. Reconciling...` dan metrik log `vendor_role_reconciled_total: 1`. Lonjakan log ini menandakan masalah sinkronisasi antara `VendorModule` dan `UserModule`.
  - Pantau error `503 VENDOR_ROLE_SYNC_FAILED` sebagai indikator gangguan kontrak `USER_CONTRACT`.

---

## 7. Referensi Silang

- Alur lanjutan verifikasi KYC & Review Admin: [Alur Verifikasi KYC & Review Admin](./kyc-verification-and-admin-review.md)
- Alur unggah dokumen KTP/Logo/Banner sebelum registrasi: [Alur Profil Toko, Media & Kurir](./store-profile-media-and-couriers.md)
- Model Data & Redis Keys: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md) dan [Redis Keys](../10-data-model/redis-keys.md)
- Kontrak API Registrasi & Onboarding: [Referensi API Modul Vendor](../30-api-reference/README.md)
- Arsitektur Segregasi Portal pada Modul User: [SSO B2C ke B2B](../../user-module/20-business-flows/sso-b2c-to-b2b.md)
