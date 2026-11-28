---
title: "ADR-0004: Mesin Keamanan OTP Berbasis Redis (CSPRNG, SHA-256, timingSafeEqual & Rate Limiter)"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/dto/otp.dto.ts
---

# ADR-0004: Mesin Keamanan OTP Berbasis Redis (CSPRNG, SHA-256, `timingSafeEqual` & Rate Limiter)

## Context and Problem Statement

Kode OTP 6 digit di Larisin melindungi enam alur berisiko tinggi (`OtpPurpose`: `REGISTRATION`, `LOGIN_2FA`, `PASSWORD_RESET`, `WITHDRAWAL`, `PHONE_CHANGE`, dan `CRITICAL_OPERATION`). Karena OTP bersifat berumur sangat pendek (*ephemeral*, 5 menit) dan menjadi target utama serangan *brute-force*, *OTP bombing*, serta *Self-DoS* (penyerang menekan tombol kirim ulang terus-menerus agar kode sah korban terhapus), penyimpanan dan pembatasan laju OTP membutuhkan latensi rendah, kedaluwarsa otomatis (*native TTL*), serta standar kriptografi yang tahan terhadap *timing attack*.

Tim harus memilih antara menyimpan state OTP & counter percobaan di PostgreSQL (`larisin_notifications`) atau membangun mesin keamanan OTP berbasis Redis (`ioredis`).

---

## Decision Drivers

- **Auto-Expiration Presisi Tinggi**: OTP (300 detik), cooldown kirim ulang (60 detik), kuota per jam (3.600 detik), dan lockout brute-force (900 detik) harus kedaluwarsa otomatis tanpa memerlukan cron pembersih tabel.
- **Keamanan Kriptografi**: Kode OTP wajib dibuat memakai CSPRNG (`crypto.randomInt`), tidak disimpan mentah di Redis (hash `SHA-256(otp + salt)`), dan diverifikasi dengan perbandingan waktu konstan (`crypto.timingSafeEqual`).
- **Anti Self-DoS pada `resendOtp()`**: Permintaan kirim ulang yang terkena cooldown/lockout tidak boleh menghapus OTP sah yang sedang aktif.
- **Menjaga Koneksi Pool PostgreSQL (`DB_POOL_MAX_NOTIFICATION=2`)**: Beban cek rate-limit dan percobaan verifikasi OTP tidak boleh menguras pool koneksi PostgreSQL yang kecil.

---

## Considered Options

- **Opsi 1 — Menyimpan OTP & Rate Limit di Tabel PostgreSQL**: Membuat tabel `otp_codes` dan `otp_rate_limits` di `larisin_notifications` dengan kolom `expiresAt` dan cron pembersih.
- **Opsi 2 — Menyimpan State OTP & Rate Limiter di Redis (`otp:*`) dengan Kriptografi CSPRNG + SHA-256 + `timingSafeEqual`**: Menggunakan 4 namespace key Redis ber-TTL otomatis (`otp:data`, `otp:cooldown`, `otp:hourly`, `otp:lockout`) melalui `RedisService`.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — Mesin Keamanan OTP Berbasis Redis (`src/modules/notification/service/otp.service.ts`)**.

### Detail Implementasi Aktual

1. **Pembangkitan & Hashing (`otp.service.ts:66-78`)**:
   - Menghasilkan 6 digit acak aman via `crypto.randomInt(100000, 1000000)`.
   - Menyimpan `{ otpHash, attempts: 0, purpose, createdAt }` ke Redis key `otp:data:${identifier}:${purpose}` dengan TTL `300` detik, di mana `otpHash = SHA-256(otp + OTP_SECRET_SALT)`.
2. **Tiga Lapis Pembatasan Laju & Anti-Brute-Force (`otp.service.ts:39-65, 241-263`)**:
   - **Lockout**: `otp:lockout:${identifier}` (TTL 900 detik) aktif setelah 5 kali verifikasi gagal → melempar `403 OTP_LOCKED`.
   - **Cooldown**: `otp:cooldown:${identifier}` (TTL 60 detik) mencegah pengiriman ulang bertubi-tubi → melempar `400 OTP_COOLDOWN_ACTIVE`.
   - **Kuota Jam**: `otp:hourly:${identifier}` (TTL 3.600 detik, batas 5 permintaan/jam) → melempar `400 OTP_HOURLY_LIMIT_EXCEEDED`.
3. **Verifikasi Constant-Time & Single-Use (`otp.service.ts:231-263`)**:
   - Membandingkan digest dengan `crypto.timingSafeEqual(computedBuffer, storedBuffer)`.
   - Setelah cocok, `otp:data:*` dan `otp:cooldown:*` langsung dihapus (single-use).
4. **Anti Self-DoS pada `resendOtp()` (`otp.service.ts:272-279`)**:
   - Mendelegasikan langsung ke `sendOtp()` sehingga pemeriksaan lockout, cooldown, dan kuota jam berjalan **sebelum** menimpa `otp:data:*`.

> [!WARNING] Implementation Note: Empat Celah Keamanan Aktual di `OtpService` (Wajib Remediasi!)
> Meskipun desain kriptografi Redis-nya kuat, audit kode menemukan **4 celah penting** yang harus segera ditutup (lihat [Security Controls](../40-security/security-controls.md)):
>
> 1. **Plaintext OTP di Log & Database (`SEC-02`, `otp.service.ts:85-93, 111`)**:
>    Baris 111 mengeksekusi `this.logger.log('[DEV/PREVIEW OTP] ...: ${otp}')` **tanpa cek `NODE_ENV`** (berjalan di produksi!), dan baris 93 menyimpan teks `context.body` yang memuat angka OTP plaintext secara permanen ke kolom PostgreSQL `notifications.body`!
> 2. **Fallback Hardcoded `OTP_SECRET_SALT` (`SEC-03`, `otp.service.ts:67-69, 228-230`)**:
>    Jika env `OTP_SECRET_SALT` tidak disetel, kode diam-diam jatuh ke literal `'larisin-security-otp-salt-2026'`.
> 3. **Non-Atomic Verify Race Condition (`otp.service.ts:220-262`)**:
>    `verifyOtp()` membaca JSON via `redis.get`, menghitung `attempts + 1` di Node.js, lalu menulis ulang via `redis.set` / `redis.del`. Serangan *parallel request* (misal 20 request `verifyOtp` dalam 1 milidetik) dapat membaca `attempts: 0` secara bersamaan dan mengalahkan batas 5 percobaan atau menembus *single-use* ganda. Solusi: gunakan Redis Lua Script atomik untuk `INCR`/`GETDEL` atau `DECR` percobaan.
> 4. **Eksposur `devOtp` & Channel `WHATSAPP` Diabaikan (`SEC-05`, `TD-25`, `otp.service.ts:90, 129`)**:
>    Respons mengembalikan `devOtp` selama `NODE_ENV !== 'production'` (termasuk staging bila env keliru), dan `dto.channel = 'WHATSAPP'` tetap dikirim ke `NotificationChannel.EMAIL` tanpa error/peringatan.

### Positive Consequences

- **Sub-Millisecond Latency & Beban DB Minimal**: Seluruh cek cooldown, lockout, kuota jam, dan verifikasi OTP diselesaikan di Redis tanpa menyentuh pool PostgreSQL `DB_POOL_MAX_NOTIFICATION=2`.
- **Zero Cleanup Cron**: Tidak ada baris OTP basi yang menumpuk karena seluruh key `otp:*` memiliki TTL eksplisit.
- **Tahan Timing Attack & Self-DoS**: `timingSafeEqual` mencegah *side-channel timing leak* dan urutan validasi `resendOtp()` mencegah penyerang membatalkan OTP sah korban.

### Negative Consequences

- **Ketergantungan Keras pada Ketersediaan Redis**: Jika Redis down, seluruh alur registrasi, login 2FA, reset password, step-up, dan penarikan dana berhenti total (*fail-closed*).
- **Risiko Race Condition pada Operasi Non-Atomik**: Pola *read-modify-write* JSON di `verifyOtp()` dan `GET` → `SET`/`INCR` pada `otp:hourly:*` membutuhkan Lua Script untuk menjadi benar-benar atomik di bawah serangan *high-concurrency*.
- **Kebocoran Plaintext ke Layer Notifikasi**: Karena `sendOtp()` melewati `NotificationService.createAndDispatch()`, teks `body` berisikan OTP ikut tersimpan di tabel `notifications` apabila tidak di-redact.

### Revisit Triggers

1. **Segera (P0)**: Hapus log OTP plaintext di produksi, redact `notifications.body` agar tidak menyimpan digit OTP, dan terapkan fail-fast bootstrap untuk `OTP_SECRET_SALT`.
2. **Sprint Berikutnya (P1)**: Migrasikan `verifyOtp()` ke Redis Lua Script atomik (validasi + increment + lockout + `DEL` dalam satu transaksi Redis) dan masukkan `/notifications/otp/*` ke tier `auth_sensitive` di `ApiRateLimitGuard` (`SEC-06`).
3. **Jika Redis Cluster / HA Diaktifkan**: Pastikan key `otp:data:{identifier}:*`, `otp:cooldown:{identifier}`, dan `otp:lockout:{identifier}` memakai Redis *hash tag* (`{${identifier}}`) agar Lua Script lintas-key berjalan pada slot hash yang sama.

---

## Pros and Cons of the Options

### Opsi 1: Penyimpanan OTP di PostgreSQL

- **Good**, karena mendukung transaksi ACID bawaan (`SELECT ... FOR UPDATE`) tanpa Lua Script.
- **Bad**, karena menguras pool koneksi PostgreSQL yang sangat terbatas (`DB_POOL_MAX_NOTIFICATION=2`), memerlukan cron penghapus baris kedaluwarsa, dan menambah *write amplification* pada tabel relasional.

### Opsi 2: Mesin OTP Berbasis Redis (`otp:*`) (Dipilih)

- **Good**, karena sangat cepat, TTL bawaan, bebas beban koneksi DB, dan mudah dipadukan dengan rate limiter terdistribusi.
- **Bad**, karena membutuhkan disiplin operasi atomik (Lua Script) untuk mencegah *race condition* dan kehati-hatian ekstra agar OTP tidak bocor ke log atau tabel audit notifikasi.

---

## Referensi Silang

- [OTP Lifecycle & Rate Limiting Flow](../20-business-flows/otp-lifecycle-and-rate-limiting.md)
- [Redis Keys & Pub/Sub Reference](../10-data-model/redis-keys-and-pubsub.md)
- [Internal OTP API Reference](../30-api-reference/internal-otp-api.md)
- [Security Controls (SEC-02, SEC-03, SEC-05, SEC-06)](../40-security/security-controls.md)
