---
title: Privasi Data (UU PDP), Observability & Production Runbooks
module: user-module
doc_type: reference
status: stable
owner: "@security-team"
last_reviewed: 2026-11-23
source_of_truth:
  - src/prisma/user/schema.prisma
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/modules/user/repository/user-prisma.service.ts
  - src/modules/user/service/user.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/auth/session/trusted-device.service.ts
  - src/modules/notification/service/otp.service.ts
  - .env.example
---

# Privasi Data (UU PDP), Observability & Production Runbooks

Dokumen ini menjadi panduan operasional bagi tim Engineering, SRE, dan Security dalam menjaga kepatuhan terhadap **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, memantau performa dan anomali keamanan User Module, serta menangani insiden produksi melalui prosedur runbook yang teruji.

## 1. Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII

Sebagai Pengendali Data Pribadi (*Data Controller*), Larisin wajib mengklasifikasikan setiap atribut *Personally Identifiable Information* (PII), membatasi paparan di log maupun API, dan menyediakan mekanisme penghapusan/anonimisasi data saat subjek data mengajukan hak penghapusan (Pasal 8 UU PDP).

### 1.1 Matriks Klasifikasi PII (PostgreSQL & Redis)

| Penyimpanan | Tabel / Kunci Redis | Kolom / Field | Klasifikasi UU PDP | Format Penyimpanan & Akses | Retensi & Penghapusan |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **PostgreSQL (`larisin_users`)** | `users` | `email` | Data Pribadi Umum (Identitas Unik) | Plaintext ternormalisasi (`lowercase`, `trim`); di-mask di respons OTP (`bu***o@gmail.com`) | Selama akun aktif; anonimisasi pasca masa retensi pajak/transaksi setelah `deletedAt` |
| | `users` | `name` | Data Pribadi Umum | Plaintext; tidak sensitif untuk tampilan profil/order | Sama dengan `email` |
| | `users` | `password` | Kredensial Rahasia (Kritis) | Hash `bcryptjs` (async, cost 10); **tidak pernah** dikembalikan di API (`UserEntity` / Prisma `select`) | Dihapus/diacak saat anonimisasi akun |
| | `profiles` | `phoneNumber` | Data Pribadi Umum (Kontak) | Plaintext opsional; hanya dapat diakses pemilik & `USER_CONTRACT.getUser()` | Dinull-kan saat anonimisasi akun |
| | `profiles` | `birthDate`, `gender` | Data Pribadi Umum (Demografi) | Plaintext opsional; hanya diakses pemilik melalui `/profile/me` | Dinull-kan saat anonimisasi akun |
| | `profiles` | `profileImage`, `bio` | Data Pribadi Umum | URL storage tervalidasi `@IsSafeStorageUrl()` & teks bio maks 500 karakter | Dinull-kan & objek media dihapus dari File Gateway saat penghapusan akun |
| | `addresses` | `fullName`, `phoneNumber`, `detail`, `note`, `postalCode`, `province`–`village` | Data Pribadi Umum (Lokasi & Kontak) | Plaintext; diproteksi anti-IDOR (`userId === currentUser.sub`); disalin sebagai snapshot ke Order saat checkout | Dihapus saat user menghapus alamat atau saat anonimisasi akun (`onDelete: Cascade` pada FK) |
| **Redis** | `audit:user:{userId}`<br>`audit:auth:{email}` | `email`, `ipAddress`, `userAgent`, `action`, `timestamp` | Data Pribadi Umum (Jejak Teknis) | JSON ring buffer (maks 50 entri per kunci) | Auto-expire **30 hari** (`2592000s`) |
| **Redis** | `device:trusted:{userId}:{deviceId}` | `tokenHash` (SHA-256), `deviceName`, `ipAddress`, `userAgent` | Data Pribadi Umum + Token Hash | JSON; raw token tidak pernah disimpan di server (hanya hash SHA-256) | Sliding TTL **30 hari**; dapat dicabut seketika via `DELETE /api/v1/auth/trusted-devices/:deviceId` |
| **Redis** | `otp:reg:{email}` | `name`, `email`, `passwordHash` | Data Pribadi Umum + Hash Kredensial | Buffer sementara pendaftaran OTP | Auto-expire **10 menit** (`600s`) atau dihapus segera setelah verifikasi |

### 1.2 Kebijakan Redaksi Log (Log Redaction Policy)

Aturan ketat untuk seluruh `Logger` NestJS, `console.log`, dan aggregator log eksternal (Loki/Datadog/ELK):

- **Dilarang keras mencetak ke log**:
  - Kata sandi mentah (`password`, `currentPassword`, `newPassword`).
  - Access Token, Refresh Token, `ssoToken`, `resetToken`, atau nilai cookie `lrs_*` / `trusted_device`.
  - Kode OTP 6 digit di lingkungan produksi.
  - Kunci rahasia env (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`, `OTP_SECRET_SALT`, `INTERNAL_ENCRYPTION_KEY`).
  - Alamat lengkap pengiriman (`addresses.detail`) dan nomor HP pribadi pada log debug umum.
- **Boleh dicatat secara terbatas untuk audit keamanan**: `userId`, `requestId`/`traceId`, `ipAddress` tervalidasi, `action`, `status`, dan `email` hanya pada kanal `[SECURITY_AUDIT]` dengan retensi terkontrol.

> [!WARNING] Implementation Note — Celah Log Redaction yang Perlu Dimonitor
> 1. **`OtpService.sendOtp()` (`src/modules/notification/service/otp.service.ts` baris 111)**: Saat ini memanggil `this.logger.log('[DEV/PREVIEW OTP] Sent OTP for ...: ${otp}')` **tanpa pengecekan `NODE_ENV !== 'production'`**, meskipun field `devOtp` di respons HTTP sudah dimatikan di produksi. Sebelum trafik produksi dibuka penuh, aktifkan filter redaksi di log shipper untuk pola `[DEV/PREVIEW OTP]` dan tambahkan guard `NODE_ENV !== 'production'` di kode.
> 2. **Slow Query Logger (`src/core/database/prisma-client.factory.ts` baris 34)**: Saat durasi query melebihi `DB_SLOW_QUERY_THRESHOLD_MS`, logger mencetak `Params: ${e.params}` yang dapat memuat email atau parameter pencarian. Pastikan akses log infrastruktur dibatasi hanya untuk tim SRE/DevOps berwenang.

### 1.3 Hak Penghapusan Data (Right to Erasure) & Anonimisasi PII

Saat ini `UserService.remove(id)` melakukan **soft delete** (`deletedAt = new Date()`, `isActive = false`) dan memancarkan event `user.deleted`. Alasan teknisnya adalah menjaga integritas historis transaksi, faktur pajak (minimal 5–10 tahun sesuai regulasi perpajakan Indonesia), dan audit log lintas database (Order/Payment/Vendor) tanpa merusak relasi `userId`.

> [!WARNING] Implementation Note — Job Anonimisasi Otomatis Belum Terimplementasi
> Di codebase saat ini, soft-delete pada `users` **belum disertai** cron job otomatis yang menganonimkan kolom PII di `users`, `profiles`, `addresses` ataupun mencabut sesi Redis secara otomatis pada event `user.deleted`. Sambil menunggu otomasi tersebut, eksekusi permintaan *Right to Erasure* UU PDP dilakukan melalui prosedur terkendali berikut setelah masa sanggah/retensi selesai:

```sql
-- Jalankan pada database larisin_users HANYA setelah verifikasi tiket UU PDP
-- dan konfirmasi tidak ada pesanan/dispute/withdrawal aktif.
BEGIN;

-- 1. Anonimisasi tabel users (pertahankan id untuk integritas historis Order/Invoice)
UPDATE users
SET
  email = 'deleted_' || id || '@anon.larisin.internal',
  name = 'Pengguna Dihapus',
  password = 'REDACTED_' || md5(random()::text || clock_timestamp()::text),
  "isActive" = false,
  "deletedAt" = COALESCE("deletedAt", NOW()),
  "updatedAt" = NOW()
WHERE id = 'usr_target_id_here';

-- 2. Hapus PII profil & buku alamat pengguna
UPDATE profiles
SET
  "phoneNumber" = NULL,
  "birthDate" = NULL,
  gender = NULL,
  "profileImage" = NULL,
  bio = NULL,
  "updatedAt" = NOW()
WHERE "userId" = 'usr_target_id_here';

DELETE FROM addresses WHERE "userId" = 'usr_target_id_here';
DELETE FROM wishlist_items WHERE "userId" = 'usr_target_id_here';

COMMIT;
```

Setelah transaksi PostgreSQL selesai, jalankan **Runbook 2 (Pencabutan Sesi & Kunci Redis User)** agar seluruh jejak sesi, trusted device, dan ring buffer `audit:user:{userId}` / `audit:auth:{email}` terhapus total dari Redis.

## 2. Observability, SLI/SLO & Alerting

### 2.1 Telemetri HTTP & Database Built-In

Larisin Monolith telah menyertakan instrumentasi bawaan yang aktif di seluruh endpoint User & IAM Module:

| Mekanisme | Sumber Kode | Header / Output Log | Ambang Batas Default |
| :--- | :--- | :--- | :--- |
| **Request Tracing** | `ResponseInterceptor.ts` & `GlobalExceptionFilter.ts` | Header `x-trace-id` + field `meta.requestId` (meneruskan `x-trace-id` dari ingress atau fallback `request.id` Fastify) | Seluruh request HTTP (sukses & error) |
| **Response Latency** | `ResponseInterceptor.ts` | Header `x-response-time: <N>ms` + `meta.durationMs` | Seluruh respons JSON sukses |
| **Slow HTTP Request** | `ResponseInterceptor.ts` | `[SLOW REQUEST] <METHOD> <URL> <N>ms (TraceID: ...)` | **`>= 1000ms`** |
| **Slow SQL Query** | `prisma-client.factory.ts` (`attachQueryPerformanceLogger`) | `[SLOW QUERY - User] <N>ms Target: ... Query: ...` | `DB_SLOW_QUERY_THRESHOLD_MS=150` (`.env.example`; fallback kode `200ms`) |
| **Database Pool** | `database-pool.helper.ts` + `UserPrismaService` | Pool `pg` terisolasi untuk `larisin_users`; listener `pool.on('error')` mencegah unhandled crash | `DB_POOL_MAX_USER=3`, `DB_POOL_MIN_DEFAULT=1`, idle `30000ms`, connect timeout `5000ms` |

### 2.2 Target SLI & SLO User Module

| Layanan / Endpoint | Indikator (SLI) | Target SLO (Bulanan) | Catatan Teknis |
| :--- | :--- | :--- | :--- |
| **Ketersediaan API Auth & User** | Rasio respons non-5xx terhadap total request valid | **>= 99.90%** (error budget ~43 menit/bulan) | Tidak termasuk 4xx yang sah (`401`, `403`, `429`) |
| **`POST /api/v1/auth/login`** | Latensi p95 / p99 | **p95 <= 250ms, p99 <= 500ms** | Termasuk `bcryptjs.compare` cost 10 (~80–120ms) + 1 query `loadUserWithClaimsByEmail` + Redis pipeline |
| **`GET /api/v1/auth/session`** | Latensi p95 / p99 (guest & authenticated) | **p95 <= 80ms, p99 <= 200ms** | Jalur guest tidak menyentuh DB (0 query); silent refresh 1 query |
| **`POST /api/v1/auth/refresh`** | Latensi p95 / p99 | **p95 <= 120ms, p99 <= 250ms** | Validasi & rotasi Redis + 1 query klaim RBAC |
| **`GET /api/v1/profile/me` & `/address`** | Latensi p95 / p99 | **p95 <= 100ms, p99 <= 250ms** | Query terindeks pada `userId` |
| **`GET /api/v1/regions/*`** | Latensi p95 / p99 (`REGION_DATA_SOURCE=DATABASE`) | **p95 <= 50ms, p99 <= 120ms** | 100% lokal PostgreSQL tanpa panggilan API eksternal |

### 2.3 Pemicu Alert Keamanan & Operasional (Alerting Rules)

| Prioritas | Kondisi / Pola Log | Makna Insiden | Aksi Respons |
| :---: | :--- | :--- | :--- |
| **P1 (Kritis)** | `[TOKEN THEFT DETECTION]` muncul berulang atau > 5 kasus / 10 menit | Indikasi pencurian Refresh Token aktif atau bug client multi-tab melewati grace period 30s | Periksa IP/User-Agent penyerang, pastikan sesi user tercabut, cek rilis frontend terbaru |
| **P1 (Kritis)** | `Redis API rate limit unavailable` / `Failed to rotate refresh token` | Koneksi Redis terputus atau mengalami OOM | Eksekusi **Runbook 4 (Redis Outage Playbook)** segera |
| **P2 (Tinggi)** | Lonjakan `429 RATE_LIMIT_EXCEEDED` pada tier `auth_sensitive` (> 100 req/menit dari IP/ASN mencurigakan) | Serangan *credential stuffing* atau *OTP spray* | Aktifkan Cloudflare Under Attack / blokir ASN di WAF Layer 1 |
| **P2 (Tinggi)** | Event `security.alert` (`ACCOUNT_LOCKED_OUT` / `LOGIN_PASSWORD_LOCKED`) > 20 akun dalam 5 menit | Serangan password spraying lintas akun | Audit pola IP sumber, pantau tiket dukungan VIP Seller |
| **P3 (Sedang)** | `[SLOW QUERY - User]` > 20 kali / 5 menit atau `[DatabasePool:user]` error | Exhaustion pool (`DB_POOL_MAX_USER=3` terlalu kecil untuk beban saat ini) atau missing index | Tingkatkan `DB_POOL_MAX_USER` sesuai kapasitas `max_connections` PostgreSQL, periksa `EXPLAIN ANALYZE` |

## 3. Production Runbooks

### Runbook 1: Rotasi Secret Kriptografi (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`)

> [!WARNING] Implementation Note — Keterbatasan Single-Key Verification Saat Ini
> Saat ini `JwtAuthGuard`, `AuthModule`, dan `TokenService` memverifikasi token menggunakan **satu kunci aktif** (`JWT_SECRET` untuk Access Token HS256, `JWT_REFRESH_SECRET` untuk Refresh Token HS256) dan belum mendukung array dual-key / `kid` rotation. Oleh karena itu:
>
> - Mengganti `JWT_SECRET` langsung membatalkan Access Token yang sedang beredar (maksimal TTL 15 menit), namun **Browser akan melakukan silent refresh otomatis** melalui `GET /api/v1/auth/session` / `POST /api/v1/auth/refresh` selama `JWT_REFRESH_SECRET` belum diubah!
> - Mengganti `JWT_REFRESH_SECRET` akan memaksa **seluruh pengguna login ulang** (lakukan di jendela traffic terendah, misal 02:00–04:00 WIB, atau saat insiden kebocoran kunci).

**Prosedur Rotasi Bertahap (Minim Disrupsi — 2 Fase):**

1. **Generate secret baru minimal 256-bit (64 karakter hex)**:

```bash
node -e "const c=require('crypto'); console.log('JWT_SECRET='+c.randomBytes(32).toString('hex')); console.log('JWT_REFRESH_SECRET='+c.randomBytes(32).toString('hex')); console.log('COOKIE_SECRET='+c.randomBytes(32).toString('hex'));"
```

2. **Fase A — Rotasi `JWT_SECRET` (Zero User Logout)**:
   - Update `JWT_SECRET` di secret manager / `.env` server produksi.
   - Lakukan *rolling restart* instance `larisin-monolith`.
   - Verifikasi metrik: request dengan Access Token lama akan menerima `401 INVALID_TOKEN` lalu frontend otomatis menukar Refresh Token (yang masih valid) untuk mendapatkan Access Token bertanda tangan baru.
3. **Fase B — Rotasi `JWT_REFRESH_SECRET` & `COOKIE_SECRET` (Maintenance Window / Insiden Kebocoran)**:
   - Umumkan jendela pemeliharaan singkat (atau jalankan segera pada insiden P1 kebocoran secret).
   - Update `JWT_REFRESH_SECRET` dan `COOKIE_SECRET`, lakukan rolling restart seluruh instance backend.
   - Jika rotasi dilakukan karena kebocoran kunci, lanjutkan ke **Runbook 2** untuk membersihkan seluruh sesi lama di Redis.
4. **Verifikasi Pasca-Rotasi**:
   - Uji login akun QA → cek `GET /api/v1/auth/session` mengembalikan `200 OK` dengan `authenticated: true`.
   - Uji refresh token → pastikan cookie baru terbit dan tidak ada lonjakan error `500`.

---

### Runbook 2: Pencabutan Sesi Massal Darurat via `redis-cli`

> [!CAUTION] Larangan Perintah `KEYS *` di Produksi
> Jangan pernah menjalankan `redis-cli KEYS "*"` pada Redis produksi karena memblokir single-threaded event loop Redis. Selalu gunakan `SCAN` (`--scan`) atau operasi `SMEMBERS` spesifik user.

**Skenario A — Cabut Seluruh Sesi & Perangkat 1 User Terkompromi (termasuk pasca suspend admin):**

```bash
# Ganti nilai variabel sesuai target insiden
USER_ID="usr_target_123"
USER_EMAIL="korban@example.com"

# 1. Ambil seluruh JTI sesi aktif user & hapus semua auth:session:{userId}:{jti}
for jti in $(redis-cli SMEMBERS "auth:user_sessions:${USER_ID}"); do
  redis-cli DEL "auth:session:${USER_ID}:${jti}"
done
redis-cli DEL "auth:user_sessions:${USER_ID}" "refresh:${USER_ID}"

# 2. Hapus kunci grace period rotasi jika ada
redis-cli --scan --pattern "auth:session:rotated:${USER_ID}:*" | xargs -r redis-cli DEL

# 3. Cabut seluruh Trusted Devices user agar 2FA wajib diminta ulang
for devId in $(redis-cli SMEMBERS "device:user_devices:${USER_ID}"); do
  redis-cli DEL "device:trusted:${USER_ID}:${devId}"
done
redis-cli DEL "device:user_devices:${USER_ID}"

# 4. Bersihkan state pre-auth & reset password aktif
redis-cli DEL "preAuth:${USER_EMAIL}" "password_reset:user:${USER_ID}"
```

*(Catatan: Access Token JWT yang sudah terbit masih valid secara stateless hingga sisa masa aktif maksimal 15 menit; untuk penutupan instan < 1 detik, nonaktifkan akun di PostgreSQL via `PATCH /api/v1/admin/users/:id/status` `{ "isActive": false }` untuk memblokir operasi DB yang memeriksa status user).*

**Skenario B — Pencabutan Sesi Global Darurat (Insiden Kebocoran Kunci / Breaches):**

```bash
# Hapus bertahap (non-blocking) seluruh sesi refresh token & SSO ticket di Redis
redis-cli --scan --pattern "auth:session:*" | xargs -r -n 500 redis-cli DEL
redis-cli --scan --pattern "auth:user_sessions:*" | xargs -r -n 500 redis-cli DEL
redis-cli --scan --pattern "sso:*" | xargs -r -n 500 redis-cli DEL
```

---

### Runbook 3: VIP Seller Lockout Override (Dengan Jejak Audit Wajib)

Digunakan saat merchant besar terkunci sementara (`403 ACCOUNT_LOCKED_OUT` atau `403 OTP_LOCKED`, durasi 15 menit) karena kesalahan staf mengetik kata sandi/OTP berulang kali pada jam puncak kampanye (*flash sale*).

**Prasyarat Wajib Sebelum Eksekusi:**

1. Wajib ada tiket resmi dari Customer Success / Account Manager (misal `INC-2026-XXXX`).
2. Wajib verifikasi identitas pemilik toko (minimal 2 faktor non-publik: nomor registrasi toko/KYC & email pemilik terdaftar) — **dilarang** membuka lockout berdasarkan permintaan chat informal.
3. Periksa log `[SECURITY_AUDIT]` terlebih dahulu untuk memastikan lockout bukan berasal dari serangan brute-force aktif IP asing.

**Langkah Eksekusi:**

```bash
# Normalisasi email (WAJIB huruf kecil semua, tanpa spasi)
TARGET_EMAIL="owner.gadgeton@larisin.com"

# 1. Inspeksi status & sisa TTL lockout
redis-cli TTL "auth:lockout:${TARGET_EMAIL}"
redis-cli GET "auth:attempts:${TARGET_EMAIL}"
redis-cli TTL "otp:lockout:${TARGET_EMAIL}"
redis-cli TTL "otp:cooldown:${TARGET_EMAIL}"

# 2. Hapus lockout login password (jika terkunci di BruteForceProtectionService)
redis-cli DEL "auth:lockout:${TARGET_EMAIL}" "auth:attempts:${TARGET_EMAIL}"

# 3. Hapus lockout/cooldown OTP (HANYA jika merchant terkunci pada alur OTP)
redis-cli DEL "otp:lockout:${TARGET_EMAIL}" "otp:cooldown:${TARGET_EMAIL}"
```

**Pencatatan Jejak Audit (Wajib):**

Catat pada tiket insiden & channel `#sec-ops-audit`:

- `ticketId`, `targetEmail`, `shopId`, `operatorName`, `approverName`, `redisKeysDeleted`, `verifiedReason`, dan `timestamp (WIB/UTC)`.

---

### Runbook 4: Redis Outage — Playbook Fail-Closed & Fallback

Ketika Redis mengalami downtime, restart, atau koneksi terputus, setiap subsistem pada User & IAM Module memiliki perilaku deterministik yang diverifikasi langsung dari kode sumber:

| Subsistem | Perilaku Saat Redis Down | Dampak Pengguna | Risiko Keamanan |
| :--- | :--- | :--- | :--- |
| **`ApiRateLimitGuard`** | **Automatic Fallback** ke `Map` in-memory bounded FIFO (`20_000` kunci) | API tetap berjalan dengan batas per instance | Rendah (anti *fail-open*; kuota menjadi per-replica) |
| **`MediaUploadRateLimiter`** | **Automatic Fallback** ke `Map` in-memory bounded FIFO (`10_000` kunci) | Upload avatar/media tetap berjalan terlindungi | Rendah |
| **`JwtAuthGuard`** | **Tetap berjalan** (verifikasi JWT HS256 bersifat stateless) | User yang sudah login tetap dapat beraktivitas hingga TTL Access Token 15 menit habis | Rendah |
| **`TokenService` (`/auth/refresh`)** | **Fail-Closed** (`validateAndRotateRefreshToken` menangkap error dan mengembalikan `false` → `401 INVALID_TOKEN`) | User tidak dapat memperpanjang sesi saat Access Token habis | Aman (*fail-closed*) |
| **`OtpService` & `AuthService.ssoHandoff`** | **Fail-Closed** (error koneksi Redis mengembalikan `500`) | Login OTP, registrasi OTP, reset password, dan SSO handoff gagal sementara | Aman (*fail-closed*) |
| **`BruteForceProtectionService` & `checkRegisterRateLimit`** | **Fail-Open** (`getLockoutTtl` mengembalikan `0`, `recordFailure` mengembalikan `isLocked: false`, `checkRegisterRateLimit` mengembalikan `allowed: true`) | Login password tetap bisa berjalan selama PostgreSQL sehat | **Tinggi!** Perlindungan brute-force per akun melemah sementara |
| **`SecurityAuditService`** | **Graceful Degradation** (ring buffer Redis dilewati, log `[SECURITY_AUDIT]` tetap dicetak ke stdout) | Halaman riwayat keamanan tampil kosong sementara; log stdout tetap aman | Sedang |

**Langkah Triage & Mitigasi SRE Saat Redis Outage:**

1. **Deteksi**: Pantau log peringatan `Redis API rate limit unavailable` atau kegagalan ping `redis-cli PING`.
2. **Proteksi Darurat Layer 1**: Karena `BruteForceProtectionService` bersifat *fail-open* saat Redis down, **segera perketat aturan Cloudflare WAF Rate Limiting** pada `/api/v1/auth/login` dan `/api/v1/auth/register` (misal 10 req/menit/IP) hingga Redis pulih.
3. **Pemulihan Redis**:
   - Cek penggunaan memori (`redis-cli INFO memory`) dan status proses/container Redis.
   - Jika terjadi OOM, verifikasi `maxmemory-policy` dan pastikan kunci sesi aktif tidak ter-evict oleh kunci cache non-kritis.
   - Restart / failover ke Redis Sentinel/Replica.
4. **Verifikasi Pasca-Pemulihan**:
   - Pastikan log `Redis API rate limit unavailable` berhenti.
   - Uji `POST /api/v1/auth/login` dan `POST /api/v1/auth/refresh` berjalan normal (status `200`).
   - Kembalikan aturan WAF ke konfigurasi normal setelah metrik stabil selama 15 menit.

## Referensi Terkait

- [Kontrol Keamanan Siber, Rate Limiting & Audit Logging](./security-controls.md)
- [Skema Redis Keys & TTL](../10-data-model/redis-keys.md)
- [ERD & Data Dictionary User Module](../10-data-model/erd-and-data-dictionary.md)
- [Panduan Konfigurasi Lokal & Environment](../50-guides/local-setup-and-configuration.md)
