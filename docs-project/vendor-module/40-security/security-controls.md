---
title: Kontrol Keamanan, Anti-Fraud & Security Backlog
module: vendor-module
doc_type: reference
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/vendor-media.controller.ts
  - src/modules/vendor/controller/product-stock.controller.ts
---

# Kontrol Keamanan, Anti-Fraud & Security Backlog

Dokumen ini memetakan seluruh kontrol keamanan aplikasi dan anti-fraud finansial yang aktif di `VendorModule`, sekaligus mendokumentasikan secara transparan celah keamanan (*security backlog*) yang terverifikasi pada kode berjalan agar dapat diprioritaskan untuk remediasi.

Untuk kontrol keamanan autentikasi inti (HS256 JWT, cookie session, brute-force login, step-up OTP), rujuk [Security Controls (User Module)](../../user-module/40-security/security-controls.md).

## 1. Rate Limiting Berjenjang (API & Media Upload)

`VendorModule` dilindungi oleh dua lapis pembatas trafik (*rate limiter*) berbasis **Redis atomic `INCR`/`EXPIRE`** dengan mekanisme *fail-closed fallback* in-memory berbasis **bounded FIFO** (tidak pernah memanggil `.clear()` sehingga penyerang tidak dapat mereset kuota global dengan membanjiri kunci acak).

### 1.1 Global Tiered `ApiRateLimitGuard`

Terdaftar sebagai `APP_GUARD` di `src/core/security/api-rate-limit.guard.ts` dengan jendela default `API_RATE_LIMIT_WINDOW_SEC=60` detik. Kunci Redis memakai format `ratelimit:api:<tier>:ip:<clientIp>` (atau `ratelimit:api:<tier>:u:<userId>:<clientIp>` bila `request.user` sudah terisi di upstream).

| Tier | Default Limit / Menit | Env Override | Endpoint Vendor yang Tercakup |
| --- | :---: | --- | --- |
| `transactional_write` | **30 req/menit** | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Seluruh `POST`/`PUT`/`PATCH`/`DELETE` yang mengandung `/vendors/register` atau `/withdrawals` (pengajuan penarikan, OTP penarikan, approve/reject/cancel) |
| `mutation` | **90 req/menit** | `API_RATE_LIMIT_MUTATION_MAX` | Mutasi lain di `VendorModule`: `PATCH /vendors/:shopId`, `POST /vendors/:shopId/couriers`, `POST /vendors/me/verification`, manajemen staf/peran kustom, manajemen rekening bank |
| `public_read` | **240 req/menit** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Seluruh endpoint `GET` (profil publik toko, `/me/onboarding`, `/me/context`, mutasi dompet, daftar penarikan, log aktivitas) |
| `auth_sensitive` | **25 req/menit** | `API_RATE_LIMIT_AUTH_MAX` | Endpoint autentikasi `/auth/*` (dikelola `AuthModule`) |

Respons saat batas terlampaui:

- HTTP Status: **`429 Too Many Requests`**
- Error Code: **`RATE_LIMIT_EXCEEDED`**
- Response Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, dan `Retry-After` (RFC 9110).
- In-Memory Fallback: kapasitas maksimal `FALLBACK_MAX_KEYS = 20_000` dengan eviksi entri kedaluwarsa terlebih dahulu, lalu FIFO 10% tertua.

### 1.2 Per-User `MediaUploadRateLimiter`

Diterapkan eksplisit pada `POST /api/v1/media/upload/:context`, `POST /api/v1/vendors/onboarding/media/:kind`, dan `POST /api/v1/vendors/:shopId/media/:kind` melalui `src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts`:

- **Batas**: **`15` request per `60` detik per `userId`** (`UPLOAD_RATE_LIMIT_MAX = 15`, `UPLOAD_RATE_LIMIT_WINDOW_SEC = 60`).
- **Redis Key**: `ratelimit:media-upload:<userId>`.
- **In-Memory Fallback**: kapasitas maksimal `FALLBACK_MAX_KEYS = 10_000` dengan eviksi entri kedaluwarsa dan FIFO entry tertua bila penuh.
- **Error Response**: HTTP `429`, `error.code: "RATE_LIMIT_EXCEEDED"`, `error.details: { retryAfterSeconds }`.

## 2. Mesin Anti-Fraud Penarikan Dana 4-Lapis (Withdrawal Engine)

Seluruh pengajuan penarikan dana di `WithdrawalService.createWithdrawal()` (`src/modules/vendor/service/withdrawal.service.ts`) wajib melewati **4 lapis pertahanan berurutan** sebelum saldo dibekukan atau instruksi transfer Midtrans IRIS dipancarkan:

```mermaid
flowchart TD
    S["POST /api/v1/wallets/withdrawals"] --> L1["Lapis 1: Verifikasi Step-Up Email OTP (OtpPurpose.WITHDRAWAL)"]
    L1 --> L2["Lapis 2: Single Active Ticket (Tolak jika ada PENDING_REVIEW / PROCESSING)"]
    L2 --> BA["Validasi Rekening Bank (milik shopId, status READY, isBlocked = false)"]
    BA --> MIN["Validasi Minimal Rp 100.000 & Biaya IRIS Rp 5.000 (netAmount > 0)"]
    MIN --> TX["PostgreSQL $transaction + SELECT ... FOR UPDATE pada seller_wallets"]
    TX --> L3["Lapis 3: Buffer Balance >= Rp 600.000 & Limit Bulanan wallet.tier BASIC <= Rp 5.000.000"]
    L3 --> L4["Lapis 4: Akumulasi Harian Anti-Smurfing (Today SUM amount + request)"]
    L4 --> DEC{"Akumulasi Harian <= Rp 10.000.000?"}
    DEC -- "Ya (Jalur Ekspres)" --> EXP["Status = PROCESSING; Deduct balance -> frozenBalance; Emit payout.initiate setelah commit"]
    DEC -- "Tidak (Jalur Reguler)" --> REG["Status = PENDING_REVIEW; Deduct balance -> frozenBalance; Tunggu Review Finance SLA 1x24 Jam"]
```

Rincian aturan finansial yang terverifikasi di kode:

| Lapis | Kontrol Keamanan | Parameter Kode Aktual | Perilaku Saat Gagal |
| --- | --- | --- | --- |
| **Lapis 1** | **Step-Up OTP Gatekeeper** | `otpService.verifyOtp({ identifier: ownerEmail, otp, purpose: OtpPurpose.WITHDRAWAL })` | `400 BAD_REQUEST` (OTP salah / kedaluwarsa) |
| **Lapis 2** | **Single Active Ticket** | Cek `withdrawals` dengan `status IN ('PENDING_REVIEW', 'PROCESSING')` untuk `shopId` | `400 BAD_REQUEST` (mencegah penarikan paralel / *double-spend* tiket) |
| **Validasi Rekening & Nominal** | **Status Rekening & Minimum** | Rekening wajib milik `shopId`, `status === 'READY'`, `isBlocked === false`; `amount >= Rp 100.000`; biaya transfer `MIDTRANS_IRIS_DISBURSEMENT_FEE` (default `Rp 5.000`) ditanggung vendor (`netAmount = grossAmount - fee > 0`) | `400 BAD_REQUEST` |
| **Lapis 3** | **Pessimistic Row Lock + Mandatory Buffer + Tier Cap** | `SELECT * FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE`; `balance >= Rp 600.000` dan `amount <= balance - 600.000`; untuk tier `BASIC`, `monthlyWithdrawnAmount + amount <= Rp 5.000.000` (tier `VERIFIED`: `null` / tanpa batas bulanan). *Catatan Kode Aktual*: hanya mengecek `wallet.tier` (tidak mengecek `shop.verificationStatus`), rentan terhadap asimetri upgrade KYC satu arah, dan belum meng-increment `monthlyWithdrawnAmount` (lihat Bagian 6) | `400 BAD_REQUEST` atau `404 WALLET_NOT_FOUND` |
| **Lapis 4** | **Anti-Smurfing Daily Accumulation Routing** | Jumlahkan seluruh penarikan hari ini (`>= 00:00` waktu server) berstatus `SUCCESS`, `PROCESSING`, `PENDING_REVIEW` + nominal baru. `<= Rp 10.000.000` → auto `PROCESSING` + event `payout.initiate` (pasca-commit DB); `> Rp 10.000.000` → `PENDING_REVIEW` untuk review manual Admin Finance | Routing otomatis tanpa menolak pengajuan yang sah |

> [!IMPORTANT] Jaminan Atomisitas & Anti-Race Condition
> Event `vendor.withdrawal_requested` dan `payout.initiate` **selalu dipancarkan setelah blok `this.prisma.$transaction()` berhasil commit**. Hal ini mencegah listener Midtrans IRIS membaca baris `withdrawals` yang belum terlihat (*uncommitted*) di database. Jika transfer IRIS gagal (`payout.failed`), handler mengembalikan **100% `grossAmount`** dari `frozenBalance` ke `balance` dan mencatat entri `CREDIT` baru pada `wallet_transactions` dengan `referenceId: payout-failed-<withdrawalId>`.

## 3. Pengamanan Rekening Bank (48h Cooling-Off & Audit Log)

Pengelolaan rekening bank pencairan dana pada `BankAccountService` (`src/modules/vendor/service/bank-account.service.ts`) menerapkan siklus hidup bertahap guna mencegah penyerang menguras saldo segera setelah mengambil alih akun:

1. **Kuota & Anti-Duplikasi**: Maksimal **3 rekening bank aktif** (`status NOT IN ('INACTIVE', 'BLOCKED')`) per toko dan tidak boleh ada duplikasi kombinasi `(shopId, bankCode, bankAccountNumber)` yang masih aktif (`409 CONFLICT`).
2. **Step-Up OTP Saat Pendaftaran**: Rekening baru masuk ke status `PENDING_VERIFICATION` dan sistem memanggil `otpService.sendOtp({ identifier: ownerEmail, purpose: OtpPurpose.WITHDRAWAL })` (berlaku 5 menit).
3. **Masa Pengamanan 48 Jam (*Cooling-Off Period*)**:
   - **Production (`NODE_ENV === 'production'`)**: Setelah `verifyOtp()` berhasil, status berubah ke `ACTIVE` dengan `activeAt = now + 48 jam` (`freezePeriodHours: 48`). Selama 48 jam, rekening **belum dapat dipakai menarik dana** dan **belum dapat dijadikan rekening utama (`setPrimary`)**.
   - **Development / Staging (`NODE_ENV !== 'production'`)**: Status langsung dipromosikan ke `READY` (`freezePeriodHours: 0`) untuk mempermudah pengujian QA.
   - **Lazy Promotion**: Setiap pemanggilan `getBankAccounts(shopId)` menjalankan `promoteActiveToReady()` untuk mempromosikan seluruh rekening `ACTIVE` yang `activeAt <= now` menjadi `READY`.
4. **Masking Nomor Rekening**: Endpoint seller (`GET /api/v1/vendors/:shopId/bank-accounts`) selalu memasking nomor rekening menjadi `***XXXX` (4 digit terakhir).
5. **Proteksi Nonaktifasi**: Rekening yang berstatus `PENDING_VERIFICATION` atau sedang digunakan oleh penarikan aktif (`PENDING`, `PENDING_REVIEW`, `APPROVED`, `PROCESSING`) tidak dapat dinonaktifkan (`400` / `409`).
6. **Jejak Audit Rekening (`BankAccountChangeLog`)**: Setiap aksi (`ADDED`, `OTP_VERIFIED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`) direkam ke tabel `bank_account_change_logs` beserta `ipAddress`, `performedBy`, `performedByRole`, dan `metadata`.

## 4. Validasi Media Upload & Anti-SSRF / Anti-XSS URL

Pipeline unggah berkas KYC dan aset toko (`FileUploaderService.uploadWithPolicy()` + `media-upload.policy.ts`) menjalankan pertahanan berlapis sebelum meneruskan byte ke File Gateway / MinIO:

| Kontrol | Implementasi Kode | Detail Perlindungan |
| --- | --- | --- |
| **Stream Size Limit** | `req.file({ limits: { fileSize: maxBytes, files: 1 } })` + cek `data.file?.truncated` | Menolak payload kebesaran sejak layer stream (`413 MEDIA_TOO_LARGE`): `logo` maks **2 MB**; `ktp`, `npwp`, `banner`, `document` maks **5 MB** |
| **Magic-Bytes Verification** | `verifyFileMagicBytes()` & `detectBufferMimeType()` | Membaca header biner asli (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WEBP `RIFF....WEBP`, PDF `%PDF-`). Memblokir spoofing ekstensi/MIME dan serangan *image-vs-PDF polyglot* (`400 MEDIA_TYPE_NOT_ALLOWED`) |
| **Anti-Decompression Bomb** | `parseImageDimensions()` (PNG IHDR, JPEG SOF, WEBP VP8/VP8L/VP8X) | Memastikan lebar dan tinggi gambar `> 0` dan `<= 4096 x 4096 px` sebelum diproses lebih lanjut (`415 MEDIA_TYPE_NOT_ALLOWED`) |
| **Filename Sanitization** | `.replace(/[^\w.-]+/g, '_').slice(0, 120)` | Menghilangkan karakter path traversal / shell injection pada nama berkas |
| **PII Audit Logging** | Flag `isSensitivePii: true` pada policy `ktp`, `npwp`, `document` | Menulis log terstruktur `[PII_MEDIA_UPLOAD]` dengan `context`, `userId`, `shopId`, dan `fileId` tanpa mencetak isi file |
| **Safe Storage URL Validator** | `@IsSafeStorageUrl()` (`src/core/validators/safe-storage-url.validator.ts`) | Diterapkan pada `RegisterShopDto` dan `SubmitVerificationDto`. Memblokir skema berbahaya (`javascript:`, `vbscript:`, `data:`, `file:`), melarang path traversal (`..`) pada prefix relatif (`/files/`, `/uploads/`, `/storage/`), dan mewajibkan origin URL termasuk dalam whitelist storage/CDN resmi (`ALLOWED_STORAGE_ORIGINS`, `FILE_GATEWAY_PUBLIC_URL`, `FILE_GATEWAY_BASE_URL`, `CDN_URL`, dll.). Di `VendorService.registerShop()`, helper `pickSafeStorageUrl()` secara tegas memanggil `isValidSafeStorageUrl(trimmed, { allowUuid: false })` sehingga UUID mentah tidak pernah tersimpan ke kolom URL publik |

## 5. Anti-IDOR & Strict Portal Segregation

1. **Tenant Isolation Berbasis JWT Claims**: `PermissionsGuard` dengan `{ isTenantSpecific: true }` mengunci pencocokan izin ke `user.tenant_permissions[shopId]` **hanya apabila `extractShopId()` menemukan `shopId`** di `params.shopId`, `body.shopId`, atau header `x-shop-id`. Jika `shopId` tidak ada — atau pada route global yang tidak menyetel `isTenantSpecific: true` — guard jatuh ke **Step 5 (*Any-Tenant Fallback*)** pada `src/core/guards/permissions.guard.ts:108–110` yang memindai seluruh `user.tenant_permissions` lintas toko (lihat item **P0** di Bagian 6 *Security Backlog* dan [Katalog Permission](./permission-catalog.md)).
2. **Direct Ownership Verification**:
   - `ShopOwnershipGuard` memverifikasi bahwa `shop.userId === user.sub` atau pengguna memiliki izin tenant untuk `shopId` tersebut.
   - `WalletController.getWallet()` menambahkan pengecekan eksplisit bahwa penjual non-admin yang memiliki toko tidak dapat membaca wallet toko lain.
   - `WithdrawalService.sendWithdrawalOtp()` dan `cancelWithdrawal()` memeriksa `shop.userId === requestingUserId`.
   - `VendorService.submitVerification()` memeriksa `shop.userId === userId`.
   - `BankAccountService.verifyOtp()`, `setPrimary()`, dan `deactivateAccount()` selalu memeriksa `account.shopId === shopId`.
3. **Portal Segregation**: Akun Admin/Staf Platform diblokir total dari seluruh alur kepemilikan toko, undangan staf, media onboarding, dan endpoint tenant (lihat detail lengkap di [Katalog Permission](./permission-catalog.md)).

## 6. Security Backlog & Implementation Notes (Transparansi Celah Kode)

> [!WARNING] Implementation Note — Celah Keamanan Terverifikasi pada Kode Berjalan
> Tabel berikut mencatat kesenjangan keamanan dan teknis yang **benar-benar ada di kode produksi/repositori saat ini** (per 2026-11-24). Tim engineering **dilarang** mengasumsikan celah ini sudah tertutup sebelum PR remediasi di-merge dan diverifikasi dengan unit test.

| Prioritas | Lokasi Kode | Celah Aktual yang Ditemukan | Dampak Keamanan | Rekomendasi Remediasi |
| :---: | --- | --- | --- | --- |
| **P0 (Kritis)** | `src/core/guards/permissions.guard.ts` (`L80–90`, `L108–110`) | Step 5 *Any-Tenant Fallback* memindai `Object.values(tenantPermissions)` saat `isTenantSpecific` tidak `true` (route global admin) atau saat `extractShopId()` tidak menemukan `shopId` pada route `isTenantSpecific: true` | **Kebocoran Lintas Portal (*Cross-Portal Privilege Escalation*)**: Akun vendor dengan tenant permission `promotion:manage` atau `report:read` dapat mengakses route global admin (`/api/v1/admin/banners*`, `/api/v1/vouchers*`, `/api/v1/admin/reports/*`); route tenant tanpa `shopId` di `params`/`body`/`x-shop-id` juga gagal mengisolasi toko | Hapus fallback `Object.values(tenantPermissions)` pada jalur non-tenant global; kembalikan `false` (*fail-closed*) bila `isTenantSpecific: true` namun `extractShopId()` mengembalikan `undefined`; wajibkan global admin route hanya membaca `global_permissions` |
| **P0 (Kritis)** | `src/modules/vendor/controller/admin.bank-account.controller.ts` | Tidak memiliki `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions(...)`; `adminId` fallback ke `'sys-admin'`; `getAdminBankAccounts()` mengembalikan `bankAccountNumber` **unmasked** | Siapa pun (bahkan tanpa login) dapat membaca seluruh nomor rekening bank toko (`GET /api/v1/admin/shops/:shopId/bank-accounts`, `GET /api/v1/admin/shops/bank-accounts/flagged`) dan memblokir rekening toko (`PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block`) | Tambahkan `@UseGuards(JwtAuthGuard, PermissionsGuard)` di level class, pasang `@RequirePermissions({ action: 'wallet:read_all' })` untuk GET dan `@RequirePermissions({ action: 'vendor:suspend' })` atau izin admin khusus untuk block, gunakan `@CurrentUser()`, dan pastikan audit log mencatat `adminId` asli |
| **P0 (Kritis)** | `src/modules/vendor/controller/withdrawal.controller.ts` (`L81–84`) | `GET /api/v1/wallets/withdrawals/:withdrawalId` tidak memiliki `@RequirePermissions` dan `WithdrawalService.getWithdrawalById()` tidak memverifikasi kepemilikan toko maupun role admin | **IDOR**: Pengguna terautentikasi mana pun yang mengetahui/menebak `withdrawalId` dapat melihat detail penarikan, nomor rekening, dan data toko milik penjual lain | Verifikasi di service bahwa `req.user` adalah pemilik/staf `wallet:read` untuk `withdrawal.shopId` ATAU admin dengan `wallet:read_all` / `wallet:withdrawal:approve` |
| **P1 (Tinggi)** | `src/modules/vendor/service/vendor.service.ts` (`L524–651`) & `withdrawal.service.ts` (`L208–217`, `L625–631`) | `verifyShop()` & `approveShop()` tidak memiliki *optimistic locking* / guard transisi status dan hanya menaikkan `SellerWallet` satu arah (`BASIC` → `VERIFIED`); cabang `REJECT` maupun `approveShop(ACTIVE_BASIC/SUSPENDED)` **tidak pernah** menurunkan `SellerWallet` kembali ke `BASIC` (`Rp 5.000.000`). Di sisi lain, `WithdrawalService` hanya mengecek `wallet.tier` (tidak pernah mengecek `shop.verificationStatus`) dan belum pernah meng-increment `monthlyWithdrawnAmount` | **Race Condition KYC & Bypass Limit Bulanan**: Review paralel `APPROVE` + `REJECT` meninggalkan toko berstatus `REJECTED`/`ACTIVE_BASIC` dengan dompet `VERIFIED` tanpa batas bulanan (`null`); selain itu, toko tier `BASIC` pun tidak terakumulasi `monthlyWithdrawnAmount`-nya lintas penarikan | Tambahkan *optimistic concurrency guard* (`where: { id: shopId, verificationStatus: 'PENDING_REVIEW' }` / `FOR UPDATE`), turunkan `SellerWallet` kembali ke `BASIC` (`monthlyWithdrawalLimit: 5000000`) saat `REJECT`/`ACTIVE_BASIC`/`SUSPENDED`, verifikasi `shop.verificationStatus === 'VERIFIED'` di `WithdrawalService`, dan increment/reset `monthlyWithdrawnAmount` + `currentMonthYear` secara atomik |
| **P1 (Tinggi)** | `src/modules/vendor/controller/vendor-media.controller.ts` (`L99–100`) | `POST /api/v1/vendors/:shopId/media/:kind` hanya memakai `@UseGuards(ShopOwnershipGuard)` tanpa `PermissionsGuard` / `@RequirePermissions` | Staf dengan peran terbatas (mis. `Layanan Pelanggan` atau `Operasional Gudang`) tetap bisa mengunggah berkas `ktp`, `npwp`, `logo`, atau `banner` atas nama toko | Tambahkan `PermissionsGuard` + `@RequirePermissions({ action: 'shop:update', isTenantSpecific: true })` (atau batasi `ktp`/`npwp` khusus owner) |
| **P1 (Tinggi)** | `src/modules/vendor/controller/product-stock.controller.ts` (`L24–25`) | `POST /api/v1/vendor/products/:productId/stock` hanya memakai `@UseGuards(JwtAuthGuard)` tanpa `ShopOwnershipGuard` atau `PermissionsGuard` (`product:update`), dan melempar raw `HttpException(409)` | Staf tanpa izin `product:update` (mis. CS atau Keuangan) yang terhubung ke toko tetap dapat memicu endpoint pengosongan stok; event `product-stock-depleted` juga saat ini tidak memiliki listener (*orphan event*) | Pasang `PermissionsGuard` + `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`, ganti `HttpException` dengan `ConflictAppException`, dan tinjau apakah endpoint ini sudah tergantikan oleh `ProductCatalogModule` |
| **P2 (Sedang)** | `src/modules/vendor/controller/withdrawal.controller.ts` (`L109–118`) | `PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel` tidak memiliki `@RequirePermissions`; validasi kepemilikan di `cancelWithdrawal()` melempar `BadRequestAppException` (HTTP `400`) dengan `ErrorCode.FORBIDDEN` dan hanya mengizinkan `shop.userId` (staf `Keuangan Toko` yang mengajukan tidak dapat membatalkan) | Ketidakkonsistenan HTTP status (`400` alih-alih `403`) dan inkonsistensi RBAC antara pengajuan dan pembatalan | Tambahkan `@RequirePermissions({ action: 'wallet:withdrawal:request', isTenantSpecific: true })` (atau validasi tenant permission di service) dan lempar `ForbiddenAppException` (HTTP `403`) |
| **P2 (Sedang)** | `src/modules/vendor/controller/bank-account.controller.ts` (`L74–86`) | `POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp` masih berupa **stub** yang mengembalikan pesan sukses dan `canResendAt` tanpa benar-benar memanggil `OtpService.sendOtp()` | Penjual yang mengklik "Kirim Ulang OTP" saat verifikasi rekening bank tidak menerima email OTP baru | Implementasikan `BankAccountService.resendOtp(shopId, accountId)` yang memvalidasi status `PENDING_VERIFICATION` lalu memanggil `otpService.sendOtp()` |
| **P3 (Rendah)** | `src/modules/vendor/guards/shop-ownership.guard.ts` (`L34–36`) | Mengembalikan `false` ketika `shop` tidak ditemukan sehingga NestJS mengeluarkan `403 FORBIDDEN` alih-alih melanjutkan ke controller (`404 SHOP_NOT_FOUND`) | Pesan error kurang informatif bagi klien resmi atau tidak konsisten dengan komentar kode `// Let controller handle 404` | Putuskan secara eksplisit: lempar `NotFoundAppException` (`404`) atau `ForbiddenAppException` (`403 SHOP_ACCESS_DENIED`) dengan komentar yang jujur |

## 7. Dokumen Terkait

- [Katalog Permission & Tata Kelola RBAC Vendor](./permission-catalog.md)
- [Privasi Data (UU PDP), Observabilitas & Production Runbooks](./data-privacy-and-operations.md)
- [Panduan Melindungi Endpoint Vendor](../50-guides/protecting-a-vendor-endpoint.md)
- [Kesalahan Umum & Anti-Patterns](../50-guides/common-pitfalls.md)
