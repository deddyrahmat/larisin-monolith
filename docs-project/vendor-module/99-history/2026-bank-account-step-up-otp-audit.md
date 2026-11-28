---
title: "Histori 2026-05: Audit Keamanan Step-Up OTP Rekening Bank & 48-Hour Cooling-Off"
module: vendor-module
doc_type: history
status: archived
owner: "@security-team"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Histori 2026-05: Audit Keamanan Step-Up OTP Rekening Bank & 48-Hour Cooling-Off

> **Tanggal Inisiatif**: Mei 2026 | **Status**: Partially Resolved (Core OTP & Cooling-Off Aktif; 2 Backlog Tersisa)  
> **Sumber Arsip Legacy**: `docs/fix-plans/fixing-auth/04-critical-operations-step-up-otp.md`  
> **Living Documentation Terkait**: [API Bank Accounts & Admin](../30-api-reference/bank-accounts-and-admin.md), [ADR-0004](../90-decisions/ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md), [Kontrol Keamanan](../40-security/security-controls.md)

---

## 1. Temuan Audit Awal

Dalam inisiatif *Step-Up 2FA untuk Operasi Finansial & Sensitif*, audit terhadap tiga alur kritis (*Wallet Withdrawal*, *Bank Account Mutation*, dan *Password Change*) mengungkap ketimpangan serius pada `BankAccountService`:

- **Wallet Withdrawal (`WithdrawalService`)**: Sudah terhubung ke `OtpService` riil (`OtpPurpose.WITHDRAWAL`) secara *timing-safe*.
- **Bank Account Verification (`BankAccountService.verifyOtp()`)**: Masih menggunakan **simulasi OTP hardcoded**:

```ts
// KODE LEGACY YANG DIAUDIT (SUDAH DIHAPUS):
if (otp !== '123456') {
  throw new BadRequestAppException('OTP tidak valid');
}
```

Akibatnya, siapa pun yang berhasil mengambil alih sesi pemilik toko dapat menambahkan rekening bank penampung miliknya cukup dengan mengirim `'123456'` tanpa akses ke email pemilik toko.

---

## 2. Remediasi yang Sudah Terverifikasi di Kode Berjalan

1. **Integrasi `OtpService` Riil (`src/modules/vendor/service/bank-account.service.ts`)**:
   - `addBankAccount()` mengambil email resmi pemilik toko melalui `vendorService.getUserInfo(shop.userId)` dan langsung memicu `otpService.sendOtp({ identifier: userInfo.email, purpose: OtpPurpose.WITHDRAWAL, name: userInfo.name })`.
   - `verifyOtp()` memvalidasi 6 digit kode melalui `otpService.verifyOtp({ identifier: userInfo.email, otp, purpose: OtpPurpose.WITHDRAWAL })` lengkap dengan perbandingan *timing-safe*, *cooldown* 60 detik, batas 5 OTP/jam, dan *lockout* 15 menit setelah 5 kali gagal.
2. **Masa Pengamanan 48 Jam (*48-Hour Cooling-Off Period*)**:
   - Di lingkungan produksi (`NODE_ENV === 'production'`), verifikasi OTP mengubah status rekening dari `PENDING_VERIFICATION` menjadi `ACTIVE` dengan `activeAt = NOW + 48 jam` (`freezePeriodHours: 48`).
   - Rekening berstatus `ACTIVE` ditolak oleh `setPrimary()` dan `WithdrawalService.createWithdrawal()` hingga melewati `activeAt` dan dipromosikan ke `READY` oleh `promoteActiveToReady()`.
   - Di lingkungan non-produksi (`NODE_ENV !== 'production'`), status langsung menjadi `READY` (`freezePeriodHours: 0`) agar pengujian lokal tidak terhambat.
3. **Jejak Audit & Masking**:
   - Seluruh aksi (`ADDED`, `OTP_VERIFIED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`) direkam pada `bank_account_change_logs` beserta IP address pelaku.
   - Daftar rekening vendor disamarkan menjadi format `***XXXX`.

---

## 3. Sisa Temuan Terbuka (Transparent Security Backlog)

Verifikasi kode aktual pada `src/modules/vendor/controller/` mencatat dua celah yang **belum tuntas** dan wajib menjadi prioritas sprint keamanan berikutnya:

1. **Stub pada `POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp`**:
   - Handler `BankAccountController.resendOtp()` (L75–86) mengabaikan parameter `_shopId` dan `_accountId`, tidak memanggil `BankAccountService` maupun `OtpService.sendOtp()`, dan hanya mengembalikan respons statis `{ message, data: { canResendAt: new Date(Date.now() + 60000) } }`.
2. **Absennya Guard Autentikasi & Otorisasi di `AdminBankAccountController`**:
   - `src/modules/vendor/controller/admin.bank-account.controller.ts` saat ini **tidak memasang** `@UseGuards(JwtAuthGuard, PermissionsGuard)` maupun `@RequirePermissions(...)` pada ketiga endpoint admin (`GET /admin/shops/:shopId/bank-accounts`, `GET /admin/shops/bank-accounts/flagged`, dan `PUT /admin/shops/:shopId/bank-accounts/:id/block`), serta fallback `adminId = req.user?.id || 'sys-admin'`.
