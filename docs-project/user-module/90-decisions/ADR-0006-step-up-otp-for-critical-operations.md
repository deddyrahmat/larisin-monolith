---
title: "ADR-0006: Penegakan Step-Up OTP Bertingkat untuk Operasi Sensitif dan Finansial"
module: user-module
doc_type: adr
status: accepted
owner: "@security-team"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/dto/password.dto.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/core/exceptions/error-codes.ts
---

# ADR-0006: Penegakan Step-Up OTP Bertingkat untuk Operasi Sensitif dan Finansial

## Context and Problem Statement

Dalam ekosistem e-commerce dengan nilai transaksi nyata, pembajakan sesi (*session hijacking*) melalui perangkat yang ditinggalkan tanpa kunci, malware lokal, atau ekstensi browser berbahaya merupakan ancaman utama *Account Takeover (ATO)*. Jika cookie sesi yang sudah aktif cukup untuk mengubah kata sandi, mendaftarkan rekening bank baru, atau menarik seluruh saldo toko, maka seorang penyerang dapat menguras dana merchant dalam hitungan detik.

Sebaliknya, mewajibkan OTP di setiap perpindahan halaman atau setiap operasi harian (update stok, balas chat, proses resi) akan menghancurkan produktivitas penjual (*seller burnout*). Kita membutuhkan mekanisme autentikasi bertingkat (*Step-Up Authentication*) yang hanya menantang pengguna tepat pada operasi berisiko tinggi.

---

## Decision Drivers

- **Perlindungan Anti-ATO dan Anti-Fraud**: Mencegah pengambilalihan akun dan pengurasan saldo dompet meskipun cookie sesi aktif sempat diakses pihak tidak berwenang.
- **Zero friction pada operasi harian**: Pengguna B2C dan penjual B2B tetap dapat berbelanja, memproses pesanan, dan berpindah portal tanpa terganggu OTP berulang.
- **Defense-in-Depth finansial**: Penambahan rekening bank baru membutuhkan lapis pengamanan kedua (masa tunggu *cooling-off*) agar pemilik asli memiliki waktu membatalkan rekening mencurigakan.
- **Standar error terstruktur**: Frontend dapat mendeteksi kebutuhan Step-Up secara terprogram dan membuka modal OTP secara otomatis.

---

## Considered Options

- **Opsi 1**: Hanya mengandalkan Access Token JWT aktif (`JwtAuthGuard`) dan verifikasi kata sandi lama.
- **Opsi 2**: Mewajibkan 2FA OTP pada setiap login dan setiap perpindahan halaman sensitif (misal membuka tab Dompet).
- **Opsi 3**: Penegakan **Step-Up OTP** tepat pada aksi mutasi sensitif (Ganti Kata Sandi, Penarikan Saldo, Verifikasi Rekening Bank) + **48-Hour Cooling-Off Period** untuk rekening bank baru di produksi.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 (Step-Up OTP pada Operasi Kritis + 48-Hour Bank Cooling-Off)**, dengan keputusan tambahan **Q2: Dual Password-Change Architecture**.

### Tiga Operasi Kritis Terverifikasi di Kode Berjalan

1. **Penggantian Kata Sandi (`POST /api/v1/auth/change-password`)**:
   - Memanggil `AuthService.changePassword(userId, dto, requireStepUpOtp = true)`.
   - Jika field `otp` / `otpCode` tidak disertakan, backend mengembalikan `400 Bad Request` dengan `error.code = "STEP_UP_OTP_REQUIRED"`.
   - Klien meminta kode melalui `POST /api/v1/auth/step-up/request-otp` (alias `POST /api/v1/auth/password/otp`), yang menyimpan hash pada kunci Redis `otp:data:{email}:CRITICAL_OPERATION` (TTL 300 detik).
   - Setelah verifikasi sukses dan password diperbarui, backend mencabut seluruh sesi aktif dan trusted device, menghapus cookie B2C/B2B, memancarkan `auth.sessions_revoked`, dan mencatat audit `PASSWORD_CHANGED`.
2. **Penarikan Saldo Toko (`POST /api/v1/wallets/withdrawals`)**:
   - Penjual meminta OTP melalui `POST /api/v1/wallets/withdrawals/otp/send` (`OtpPurpose.WITHDRAWAL`, TTL 300 detik).
   - `WithdrawalService.createWithdrawal()` wajib memverifikasi `otpCode` melalui `OtpService.verifyOtp()` sebelum memproses atau menahan saldo.
3. **Pendaftaran Rekening Bank Toko (`POST /api/v1/vendors/:shopId/bank-accounts` → `.../verify-otp`)**:
   - Saat rekening dibuat, status awal adalah `PENDING_VERIFICATION` dan sistem otomatis mengirim `OtpPurpose.WITHDRAWAL` ke email pemilik toko.
   - Saat `BankAccountService.verifyOtp()` berhasil di lingkungan produksi (`NODE_ENV === 'production'`), rekening masuk status `ACTIVE` dengan `activeAt = NOW() + 48 jam` (**48-Hour Cooling-Off Period**) sebelum dapat dipromosikan ke `READY` dan dipilih sebagai rekening utama/pencairan. Di lingkungan non-produksi, `freezePeriodHours = 0` (langsung `READY`) agar pengujian QA lancar.

### Q2 — Dual Password-Change Architecture

| Varian | Kebijakan | Kelebihan | Kekurangan | Use-case ideal |
|---|---|---|---|---|
| `POST /api/v1/auth/change-password` — `STEP_UP_OTP` | Selalu memerlukan password lama dan OTP `CRITICAL_OPERATION`; privileged maupun customer mengikuti jalur assurance tinggi. | Proteksi kuat dan deterministik saat mengubah kredensial. | Membutuhkan akses OTP dan menambah friksi. | Vendor, admin, sesi berisiko, atau perubahan password dari Security Center. |
| `POST /api/v1/auth/password` — `DIRECT_PASSWORD` | Password lama wajib; akun privileged tetap wajib OTP. Customer non-privileged dapat tanpa OTP bila sesi berumur ≤ `PASSWORD_DIRECT_MAX_SESSION_AGE_SEC` (default 900s) atau trusted device valid. Password salah tunduk pada lockout 5x/15 menit. | Cepat untuk customer dengan sesi segar/perangkat tepercaya. | Kebijakan lebih kompleks dan memerlukan notifikasi keamanan. | Penggantian rutin oleh customer non-privileged pada perangkat yang baru diautentikasi. |

Kedua varian menolak penggunaan ulang password saat ini, membatasi password hingga 72 byte UTF-8, mencabut seluruh sesi dan trusted device, membersihkan cookie/pre-auth state, dan memancarkan `auth.sessions_revoked`. Varian direct juga mengirim `security.alert` secara instan.

> [!NOTE] Known Operational Limitation
> Pada `BankAccountController.resendOtp` (`POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp`), implementasi controller saat ini masih mengembalikan respons mock tanpa memanggil `OtpService.resendOtp()` — dicatat sebagai utang teknis terpisah dari keputusan autentikasi ini.

### Positive Consequences

- **Blokade efektif terhadap pembajakan sesi**: Pencuri cookie sesi tidak dapat mengganti kata sandi atau menarik dana tanpa akses ke inbox email pemilik akun.
- **Jendela deteksi fraud 48 jam**: Rekening bank baru tidak bisa langsung dipakai menguras saldo di produksi, memberi waktu bagi penjual asli menerima notifikasi dan memblokir rekening mencurigakan.
- **UX tetap gesit**: Navigasi operasional harian tidak terganggu tantangan OTP; modal Step-Up hanya muncul saat eksekusi mutasi kritikal.

### Negative Consequences

- **Ketergantungan pada ketersediaan email pengguna**: Jika akses email pengguna sedang bermasalah atau pengiriman SMTP terlambat, pengguna sementara tidak dapat mengganti password atau menarik saldo.
- **Friksi 48 jam bagi merchant baru yang sah**: Di produksi, penjual baru yang ingin segera mencairkan saldo pertama ke rekening yang baru diverifikasi harus menunggu 48 jam (perlu komunikasi UX yang jelas di layar Dompet).
- **Kompleksitas frontend**: Klien perlu mengelola *interceptor* untuk `400 STEP_UP_OTP_REQUIRED` dan menjaga formulir tetap utuh sembari menunggu input 6 digit OTP.

---

## Pros and Cons of the Options

### Opsi 1: Hanya JWT Aktif dan Kata Sandi Lama

- **Baik, karena** alur formulir paling pendek tanpa ketergantungan pengiriman OTP.
- **Buruk, karena** sangat rentan terhadap *credential stuffing* dan *session hijacking*; tidak memenuhi standar keamanan finansial marketplace 2026.

### Opsi 2: Wajib OTP di Setiap Akses Halaman Sensitif

- **Baik, karena** bahkan aksi baca saldo terlindungi 2FA.
- **Buruk, karena** menimbulkan kelelahan pengguna (*OTP fatigue*), meningkatkan biaya pengiriman notifikasi, dan membuat penjual sering terkena batas 5 OTP/jam saat bekerja normal.

### Opsi 3: Step-Up OTP pada Mutasi Kritis + 48h Bank Cooling-Off (Dipilih)

- **Baik, karena** menyasar persis titik dampak finansial dan pengambilalihan akun dengan keseimbangan keamanan vs kenyamanan terbaik.
- **Buruk, karena** memerlukan orkestrasi modal Step-Up di frontend dan edukasi UI terkait masa pengamanan 48 jam rekening bank.
