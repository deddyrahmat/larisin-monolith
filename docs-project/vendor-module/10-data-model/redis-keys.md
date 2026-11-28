---
title: Kamus Data Cache & Struktur Key Redis Vendor Module
module: vendor-module
doc_type: reference
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
---

# Kamus Data Cache & Struktur Key Redis Vendor Module

Dokumen ini mendokumentasikan seluruh **8 pola key Redis aktif** yang digunakan langsung maupun melalui shared guard/service oleh **Vendor Module** pada Redis DB 0, termasuk TTL, format payload, perilaku *outage fallback*, dan perintah `redis-cli` untuk debugging operasional.

---

## 1. Ringkasan Ruang Nama Aktif (Active Key Namespaces)

| Pola Key | Tipe Data | TTL Bawaan | Owner / Pemanggil | Kegunaan |
|---|:---:|:---:|---|---|
| `idem:vendor-register:{ownerId}:{idempotencyKey}` | `STRING` (JSON) | 86.400 detik (24 jam) | `VendorService.registerShop()` | Cache respons idempoten registrasi toko (`Idempotency-Key` header) untuk mencegah duplikasi akibat retry klien |
| `lock:vendor:maintenance-scheduler` | `STRING` (Lock) | 1.800 detik (30 menit) | `VendorMaintenanceScheduler` | *Distributed lock* (`SET ... EX 1800 NX`) agar cron pemeliharaan harian 02:30 tidak berjalan ganda pada multi-instance |
| `ratelimit:media-upload:{userId}` | `STRING` (Counter) | 60 detik | `MediaUploadRateLimiter` | Batas unggah media vendor & onboarding: **15 upload/menit/user** (fallback in-memory maks 10.000 key) |
| `ratelimit:api:{tier}:ip:{clientIp}` | `STRING` (Counter) | 60 detik (`API_RATE_LIMIT_WINDOW_SEC`) | `ApiRateLimitGuard` | Rate limit global per IP untuk request anonim (`public_read`: 240/m) |
| `ratelimit:api:{tier}:u:{userId}:{clientIp}` | `STRING` (Counter) | 60 detik | `ApiRateLimitGuard` | Rate limit global terautentikasi (`transactional_write` 30/m pada `/vendors/register` & `/withdrawals`; `mutation` 90/m) |
| `otp:data:{email}:WITHDRAWAL` | `STRING` (JSON) | 300 detik (5 menit) | `OtpService` (dipakai `BankAccountService` & `WithdrawalService`) | Hash SHA-256 + salt kode Step-Up OTP untuk verifikasi rekening bank & penarikan dana (maks 5 percobaan) |
| `otp:cooldown:{email}` | `STRING` | 60 detik | `OtpService` | Jeda 60 detik antar-pengiriman OTP |
| `otp:hourly:{email}` | `STRING` (Counter) | 3.600 detik (1 jam) | `OtpService` | Kuota kirim OTP maksimal 5x/jam per email |
| `otp:lockout:{email}` | `STRING` | 900 detik (15 menit) | `OtpService` | Kunci verifikasi OTP setelah 5x gagal berturut-turut (`403 OTP_LOCKED`) |

> **Catatan Pemisahan `PlatformSettings` Cache**: `VendorStaffService` dan `VendorMaintenanceScheduler` membaca limit kuota & retensi melalui `PLATFORM_SETTINGS_CONTRACT.getEffectiveShopLimits()`, yang secara internal dimiliki oleh `OrderModule` (key `platform:settings:global`, TTL 300s).

---

## 2. Contoh Struktur Payload JSON

### A. Idempotency Cache Registrasi Toko (`idem:vendor-register:{ownerId}:{idempotencyKey}`)

Disimpan selama 24 jam setelah `POST /api/v1/vendors/register` sukses (`vendor.service.ts:193`):

```json
{
  "shop": {
    "id": "cma9x8y7z6w5v4u3t2s1",
    "name": "GadgetOn Official",
    "slug": "gadgeton-official",
    "status": "ACTIVE_BASIC",
    "verificationStatus": "PENDING_REVIEW"
  },
  "onboarding": {
    "state": "KYC_PENDING",
    "nextAction": "WAIT_REVIEW",
    "sellerCenterEligible": true
  }
}
```

### B. Step-Up OTP Penarikan & Rekening Bank (`otp:data:{email}:WITHDRAWAL`)

```json
{
  "otpHash": "9e107d9d372bb6826bd81d3542a419d6c5f11e9a263a2d26d03cf398c8c512390",
  "attempts": 0,
  "purpose": "WITHDRAWAL",
  "createdAt": 1793102400000
}
```

---

## 3. Kebijakan Memori (`maxmemory-policy`) & Perilaku Saat Redis Outage

- **Kebijakan Eviction**: Instance Redis produksi **WAJIB** menggunakan `noeviction` atau `volatile-ttl` agar distributed lock (`lock:vendor:maintenance-scheduler`), `otp:lockout:*`, dan idempotency cache tidak terhapus mendadak saat memori penuh.

| Operasi | Mode Fallback Saat Redis Down | Dampak Operasional |
|---|---|---|
| `MediaUploadRateLimiter` & `ApiRateLimitGuard` | **Bounded FIFO In-Memory Map** (10k / 20k key) | Proteksi rate limit tetap aktif per-instance tanpa crash |
| `VendorService.registerShop` (`idem:vendor-register:*`) | **Bypass ke DB Unique Constraint (`shops.userId`)** | Duplikasi toko tetap dicegah PostgreSQL (`409 VENDOR_ALREADY_REGISTERED`) |
| `OtpService` (`BankAccount` & `Withdrawal`) | **Fail-Closed** | Verifikasi rekening baru & penarikan dana ditolak sementara demi mencegah bypass keamanan |
| `VendorMaintenanceScheduler` (`lock:vendor:maintenance-scheduler`) | **Fail-Closed (Skip Run)** | Pembersihan log harian ditunda hingga siklus berikutnya |

---

## 4. Perintah Debugging `redis-cli` (Non-Blocking)

Selalu gunakan `--scan` (jangan pernah `KEYS *`) di staging/production:

```bash
# 1. Cek apakah distributed lock maintenance sedang aktif & sisa TTL-nya
redis-cli TTL "lock:vendor:maintenance-scheduler"

# 2. Cari cache idempotency registrasi toko milik user tertentu
redis-cli --scan --pattern "idem:vendor-register:<ownerId>:*"

# 3. Cek apakah email seller terkena OTP lockout atau cooldown saat withdrawal
redis-cli TTL "otp:lockout:vendor@example.com"
redis-cli TTL "otp:cooldown:vendor@example.com"

# 4. Cek penggunaan kuota upload media user dalam window 60 detik berjalan
redis-cli GET "ratelimit:media-upload:<userId>"
```
