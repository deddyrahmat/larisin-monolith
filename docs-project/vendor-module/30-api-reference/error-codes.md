---
title: Katalog Kode Error Vendor Module
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/product-stock.controller.ts
---

# Katalog Kode Error Vendor Module

Dokumen ini menjadi acuan tunggal bagi tim Backend, Frontend Seller Center, Admin Panel, dan QA dalam menangani seluruh `error.code` yang dihasilkan oleh `VendorModule` beserta guard dan layanan pendukungnya (`PermissionsGuard`, `ShopOwnershipGuard`, `ApiRateLimitGuard`, `FileUploaderService`, dan `OtpService`).

Seluruh error diformat oleh `GlobalExceptionFilter` dengan struktur envelope seragam:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Pesan error ramah pengguna dalam Bahasa Indonesia",
  "data": null,
  "error": {
    "code": "ERROR_CODE",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T09:20:00.000Z",
    "path": "/api/v1/...",
    "requestId": "req-err-01"
  }
}
```

---

## 1. Error Khusus Domain Vendor & KYC

| `error.code` | HTTP Status | Sumber / Endpoint | Penyebab & Struktur `details` | Rekomendasi Aksi UI |
| :--- | :--- | :--- | :--- | :--- |
| `SHOP_NOT_FOUND` | `404` | `VendorService`, `VendorStaffService` | Toko tidak ditemukan berdasarkan `shopId` atau `userId`. `details: { shopId }` atau `{ userId }`. | Arahkan user ke halaman daftar toko / onboarding atau tampilkan state 404. |
| `WALLET_NOT_FOUND` | `404` | `WalletService`, `WithdrawalService` | `SellerWallet` belum ada untuk `shopId`. `details: { shopId }`. | Tampilkan banner galat sistem dan arahkan untuk menghubungi Support. |
| `VENDOR_ALREADY_REGISTERED` | `409` | `POST /vendors/register` | Pengguna sudah memiliki toko. `details: { onboarding: { state, nextAction, sellerCenterEligible } }`. | Redirect langsung sesuai `error.details.onboarding.nextAction` (misal ke Seller Center). |
| `VENDOR_ROLE_SYNC_FAILED` | `503` | `VendorRoleReconciler` (`POST /vendors/register`, `GET /vendors/me/onboarding`) | Sinkronisasi peran `Vendor Owner` ke `UserModule` gagal (pada registrasi, toko & wallet di-rollback). | Tampilkan tombol "Coba Lagi" dengan `Idempotency-Key` baru atau tunggu beberapa detik. |
| `KYC_DOCUMENT_REQUIRED` | `400` | `POST /vendors/register` | Tidak ada URL KTP sah yang lolos `pickSafeStorageUrl()` (kosong atau hanya UUID mentah). | Sorot input unggah KTP dan minta user mengunggah ulang KTP via `/media/upload/vendor-onboarding-ktp`. |
| `SHOP_ACCESS_DENIED` | `403` | `ShopOwnershipGuard` (`PATCH /vendors/:shopId`, `POST /vendors/:shopId/couriers`, `POST /vendors/:shopId/media/:kind`) | Pemanggil bukan pemilik/staf `shopId`, atau merupakan Admin/Staf Platform. | Hapus konteks `shopId` aktif dari state lokal dan arahkan ke `/vendors/me/context`. |
| `SELLER_CENTER_NOT_ELIGIBLE` | `403` | `VendorService`, `VendorStaffService`, `VendorMediaController`, `MediaController` | Akun Admin/Staf Platform mencoba membuka toko, melihat onboarding, mengunggah media onboarding, mengakses konteks toko, atau menerima undangan staf. | Tampilkan modal *Strict Portal Segregation*: instruksikan login dengan akun non-Admin terpisah. |
| `VENDOR_NOT_FOUND` | `404` | Terdefinisi di `ErrorCode` (belum dilempar di handler aktif) | Kode cadangan di `error-codes.ts` untuk entitas vendor tidak ditemukan. | Perlakukan identik dengan `SHOP_NOT_FOUND`. |
| `KYC_ALREADY_PENDING` | `409` / `400` | Terdefinisi di `ErrorCode` (belum dilempar di handler aktif) | Kode cadangan untuk pengajuan KYC duplikat saat status masih `PENDING_REVIEW`. | Tampilkan status "Dokumen sedang ditinjau" dan nonaktifkan tombol kirim ulang. |
| `VENDOR_ALREADY_VERIFIED` | `409` / `400` | Terdefinisi di `ErrorCode` (belum dilempar di handler aktif) | Kode cadangan untuk percobaan verifikasi ulang pada toko yang sudah `VERIFIED`. | Arahkan user ke dashboard Seller Center. |

---

## 2. Error Media Upload (`FileUploaderService` & `media-upload.policy.ts`)

| `error.code` | HTTP Status | Sumber | Penyebab & Struktur `details` | Rekomendasi Aksi UI |
| :--- | :--- | :--- | :--- | :--- |
| `MEDIA_TYPE_NOT_ALLOWED` | `400` | `verifyFileMagicBytes` | Ekstensi/MIME tidak diizinkan, magic-bytes rusak/palsu, atau polyglot PDF vs Image. `details: { declaredMime, detectedMime? }`. | Tampilkan pesan format valid (JPG/PNG/WebP untuk logo & banner; + PDF untuk KTP/NPWP). |
| `MEDIA_TYPE_NOT_ALLOWED` | `415` | `FileUploaderService.uploadWithPolicy` | Dimensi gambar melebihi batas 4096x4096 px. `details: { width, height, maxDimensionPx: 4096 }`. | Minta user mengecilkan resolusi gambar (atau kompres otomatis di sisi klien). |
| `MEDIA_TOO_LARGE` | `413` | `FileUploaderService.uploadWithPolicy` | Ukuran berkas melebihi batas (2 MB untuk `logo`, 5 MB untuk `ktp`/`npwp`/`banner`/`document`). `details: { maxFileSizeBytes }`. | Tampilkan batas ukuran maksimal (2 MB / 5 MB) di bawah dropzone. |

---

## 3. Error Otorisasi, Rate Limit & Validasi Umum

| `error.code` | HTTP Status | Sumber | Penyebab & Struktur `details` | Rekomendasi Aksi UI |
| :--- | :--- | :--- | :--- | :--- |
| `UNAUTHORIZED` | `401` | `JwtAuthGuard` | Access token tidak ada, rusak, atau kedaluwarsa. | Jalankan silent refresh (`/api/v1/auth/refresh`) lalu ulangi request; jika gagal, redirect ke login. |
| `INSUFFICIENT_PERMISSION` | `403` | `PermissionsGuard` | User tidak punya izin yang disyaratkan, atau Admin Platform mengakses endpoint `isTenantSpecific: true`. `details: { required }`. | Sembunyikan/nonaktifkan tombol aksi sesuai array `permissions` dari `/vendors/me/context`. |
| `RATE_LIMIT_EXCEEDED` | `429` | `ApiRateLimitGuard`, `MediaUploadRateLimiter` | Melebihi kuota (30/m `transactional_write`, 90/m `mutation`, 240/m `public_read`, atau 15/m upload media). Header `Retry-After` disertakan; `details: { retryAfterSeconds, tier? }`. | Tampilkan countdown berdasarkan `retryAfterSeconds` / `Retry-After` sebelum mengaktifkan tombol kembali. |
| `VALIDATION_ERROR` | `400` | `ValidationAppException` / fallback `GlobalExceptionFilter` | Kesalahan validasi terstruktur. | Tampilkan pesan pada form terkait. |
| `BAD_REQUEST` | `400` | `VendorService`, `VendorStaffService`, `WalletService`, `WithdrawalService`, `BankAccountService`, `MediaController` | Pelanggaran aturan bisnis (nominal `< Rp 100.000`, saldo `< Rp 600.000`, limit bulanan `BASIC`, tiket withdrawal aktif sudah ada, maks 3 rekening, kuota staf/role penuh, role sistem terlarang, undangan kedaluwarsa, file kosong). | Tampilkan `message` langsung sebagai toast/alert form; pesan sudah dalam Bahasa Indonesia. |
| `FORBIDDEN` | `403` (atau `400`!) | `VendorService.submitVerification`, `VendorStaffService`, `WalletController`, dan `WithdrawalService` (`sendWithdrawalOtp`, `cancelWithdrawal`) | Tidak berhak melakukan aksi (email undangan berbeda, mengakses wallet toko lain, mengundang Admin Platform, bukan pemilik toko). **Catatan**: di `WithdrawalService`, dilempar dengan `BadRequestAppException` sehingga HTTP status `400`! | Tangani `error.code === 'FORBIDDEN'` terlepas dari status `400` atau `403` dan tampilkan pesan akses ditolak. |
| `NOT_FOUND` | `404` | `VendorStaffService`, `WithdrawalService`, `BankAccountService` | Undangan, staf, custom role, withdrawal, rekening bank, atau shop tidak ditemukan. | Muat ulang daftar terbaru (kemungkinan sudah dihapus/diubah sesi lain). |
| `CONFLICT` | `409` | `VendorStaffService`, `BankAccountService`, `ProductStockController` | Staf sudah aktif, email aktivasi sudah terdaftar di Larisin, rekening bank duplikat, rekening masih dipakai withdrawal aktif, atau stok tidak dapat dinolkan karena ada pesanan aktif. | Tampilkan pesan konflik dan opsi lanjutan (misal arahkan login untuk terima undangan). |
| `USER_NOT_FOUND` | `400` | `VendorService.getUserIdByEmail` | Email pengguna tidak ditemukan saat resolusi via `USER_CONTRACT`. | Minta periksa kembali alamat email yang dimasukkan. |

---

## 4. Error OTP (`OtpService` — Penarikan Dana & Rekening Bank)

Digunakan saat memanggil `POST /wallets/withdrawals/otp/send`, `POST /vendors/:shopId/bank-accounts`, dan `POST /vendors/:shopId/bank-accounts/:id/verify-otp`.

| `error.code` | HTTP Status | Kondisi & `details` | Rekomendasi Aksi UI |
| :--- | :--- | :--- | :--- |
| `OTP_COOLDOWN_ACTIVE` | `400` | Meminta OTP lagi sebelum 60 detik berakhir. `details: { remainingSeconds }`. | Jalankan timer mundur pada tombol "Kirim Ulang OTP" selama `remainingSeconds`. |
| `OTP_HOURLY_LIMIT_EXCEEDED` | `400` | Sudah meminta OTP 5 kali dalam 1 jam terakhir. `details: { remainingSeconds }`. | Nonaktifkan tombol minta OTP dan informasikan waktu tunggu. |
| `OTP_LOCKED` | `403` | Akun diblokir sementara selama 15 menit (900 detik) akibat 5 kali salah memasukkan OTP. `details: { remainingSeconds }`. | Tampilkan layar/banner lockout beserta sisa waktu `remainingSeconds`. |
| `OTP_EXPIRED_OR_NOT_FOUND` | `400` | OTP sudah melewati TTL 5 menit atau belum pernah diminta. | Tawarkan tombol "Kirim Kode Baru". |
| `OTP_INVALID_CODE` | `400` | Kode 6 digit salah. `details: { remainingAttempts }`. | Kosongkan input OTP dan tampilkan sisa percobaan `remainingAttempts`. |
| `OTP_MAX_ATTEMPTS_EXCEEDED` | `400` | Kesalahan ke-5; OTP dihapus dan akun masuk lockout 900 detik. `details: { remainingAttempts: 0, lockoutSeconds: 900 }`. | Kunci form OTP dan tampilkan peringatan tunggu 15 menit. |

> [!WARNING] Implementation Note
> Pada `POST /api/v1/wallets/withdrawals`, blok `try/catch` di `WithdrawalService.createWithdrawal()` (baris 114–122) menangkap seluruh error dari `otpService.verifyOtp()` dan membungkusnya ulang menjadi `new BadRequestAppException(error.message || 'OTP tidak valid atau kedaluwarsa', ErrorCode.BAD_REQUEST)`. Akibatnya, saat verifikasi OTP gagal pada endpoint pembuatan penarikan, `error.code` yang diterima klien adalah `"BAD_REQUEST"` (bukan `OTP_INVALID_CODE` / `OTP_LOCKED`), meskipun `message`-nya tetap membawa pesan spesifik dari `OtpService`. Sebaliknya, `POST /vendors/:shopId/bank-accounts/:id/verify-otp` **tidak** membungkus ulang error sehingga klien menerima kode `OTP_*` yang persis.

---

## 5. Exception Mentah NestJS (`ValidationPipe`, Guard `false`, `HttpException`)

Karena `GlobalExceptionFilter.resolveErrorCode()` memprioritaskan properti `payload.error` (string) sebelum fallback enum:

| Sumber | HTTP Status | Nilai Aktual `error.code` | Keterangan |
| :--- | :--- | :--- | :--- |
| `ValidationPipe` (DTO tidak valid) | `400` | `"Bad Request"` | Pesan seluruh field yang gagal digabung dengan `", "` pada `message`; `details: null`. |
| `ParseEnumPipe(MediaKind)` gagal | `400` | `"Bad Request"` | Nilai `:kind` bukan `ktp\|npwp\|logo\|banner\|document`. |
| `ShopOwnershipGuard` return `false` (`shopId` tidak ditemukan) | `403` | `"Forbidden"` | NestJS melempar `ForbiddenException` standar dengan `error: "Forbidden"`. |
| `ProductStockController` raw `new HttpException(..., HttpStatus.CONFLICT)` | `409` | `"CONFLICT"` | `errorResponse` berupa string sehingga `resolveErrorCode()` memetakannya ke `"CONFLICT"`. |

---

## Contoh Envelope Error Lengkap

### Contoh 1: Konflik Registrasi Toko (`409 VENDOR_ALREADY_REGISTERED`)

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Akun ini sudah memiliki toko",
  "data": null,
  "error": {
    "code": "VENDOR_ALREADY_REGISTERED",
    "details": {
      "onboarding": {
        "state": "KYC_PENDING",
        "nextAction": "WAIT_REVIEW",
        "sellerCenterEligible": true
      }
    }
  },
  "meta": {
    "timestamp": "2026-11-24T09:21:00.000Z",
    "path": "/api/v1/vendors/register",
    "requestId": "req-err-409"
  }
}
```

### Contoh 2: Rate Limit Terlampaui (`429 RATE_LIMIT_EXCEEDED`)

Disertai response header `Retry-After: 42`:

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "transactional_write"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T09:22:00.000Z",
    "path": "/api/v1/wallets/withdrawals",
    "requestId": "req-err-429"
  }
}
```

### Contoh 3: Validasi Stok Aktif (`409 CONFLICT` dari Raw `HttpException`)

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Tidak dapat mengosongkan stok: ada pesanan yang sedang diproses untuk produk ini.",
  "data": null,
  "error": {
    "code": "CONFLICT",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T09:23:00.000Z",
    "path": "/api/v1/vendor/products/prod_001/stock",
    "requestId": "req-err-stock"
  }
}
```
