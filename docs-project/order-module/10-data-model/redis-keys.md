---
title: Kamus Data Cache & Struktur Key Redis Order Module
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/service/settings.service.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/order/service/parent-order.service.ts
---

# Kamus Data Cache & Struktur Key Redis Order Module

Dokumen ini memetakan seluruh key Redis aktual yang digunakan secara langsung maupun melalui shared guard oleh **Order Module** pada Redis DB 0, termasuk klarifikasi transparan mengenai fitur yang **belum** menggunakan Redis pada kode saat ini.

---

## 1. Ringkasan Ruang Nama Aktif (Active Key Namespaces)

`OrderModule` hanya mengelola **1 key Redis secara langsung** (`SettingsService`), ditambah key shared dari global `ApiRateLimitGuard`:

| Pola Key | Tipe Data | TTL Bawaan | Owner / Pemanggil | Kegunaan |
|---|:---:|:---:|---|---|
| `platform:settings:global` | `STRING` (JSON) | 300 detik (5 menit) | `SettingsService` | Read-through cache singleton `PlatformSettings` (komisi, minWithdrawal, kuota staf/role/retensi); di-`DEL` saat `PUT /api/v1/admin/settings` |
| `ratelimit:api:{tier}:ip:{clientIp}` | `STRING` (Counter) | 60 detik (`API_RATE_LIMIT_WINDOW_SEC`) | `ApiRateLimitGuard` | Rate limit global request publik/anonim (`public_read`: 240/m pada `/vouchers`, `/shipping/*`) |
| `ratelimit:api:{tier}:u:{userId}:{clientIp}` | `STRING` (Counter) | 60 detik | `ApiRateLimitGuard` | Rate limit global terautentikasi (`transactional_write` 30/m pada `/vouchers`, `/orders`, `/checkout`; `mutation` 90/m pada `/cart`, `/shipping`, `/admin/settings`, exports) |

> [!WARNING] Implementation Note
> Berbeda dengan spesifikasi rencana lama (`MULTI_STORE_CHECKOUT_STANDARD_2026.md`), implementasi `OrderModule` saat ini:
> - **Belum menyimpan** key idempotency checkout (`idem:checkout:*`) di Redis.
> - **Belum menggunakan** Redis cache untuk cart, daftar pesanan, voucher, atau kalkulasi ongkir.
> - **Belum menggunakan** Redis *distributed lock* karena belum ada `@Cron` scheduler di `OrderModule` (`evaluateExpiredDisputes()` berjalan *lazy* di `getShopOrders()`).

---

## 2. Contoh Struktur Payload JSON

### Pengaturan Global Platform (`platform:settings:global`)

Disimpan oleh `SettingsService.getSettings()` (`src/modules/order/service/settings.service.ts:68`):

```json
{
  "platformName": "Larisin B2B & B2C Marketplace",
  "contactEmail": "ops@larisin.com",
  "commissionRate": 2,
  "minWithdrawal": 100000,
  "maintenanceMode": false,
  "maxStaffPerShop": 15,
  "maxCustomRolesPerShop": 5,
  "staffInviteExpiryHours": 48,
  "shopAuditRetentionDays": 180
}
```

---

## 3. Kebijakan Memori (`maxmemory-policy`) & Perilaku Outage

| Operasi | Perilaku Saat Redis Down | Dampak Operasional |
|---|---|---|
| `SettingsService.getSettings()` | **Fail-Open ke PostgreSQL** (`logger.warn`, langsung query `platform_settings`) | Checkout dan `PLATFORM_SETTINGS_CONTRACT` tetap berfungsi penuh dengan tambahan 1 query DB ringan |
| `SettingsService.updateSettings()` | **Best-Effort Invalidation** (`logger.warn` bila `redis.del` gagal) | DB tetap terupdate; nilai baru terbaca maksimal dalam 300 detik setelah TTL cache habis |
| `ApiRateLimitGuard` | **Bounded FIFO In-Memory Map** (maks 20.000 key) | Proteksi anti-spam checkout & voucher tetap aktif per-instance |

---

## 4. Perintah Debugging `redis-cli`

```bash
# 1. Inspect cache PlatformSettings aktif dan sisa TTL-nya
redis-cli GET "platform:settings:global"
redis-cli TTL "platform:settings:global"

# 2. Paksa invalidasi cache PlatformSettings setelah perubahan manual di DB
redis-cli DEL "platform:settings:global"

# 3. Cek counter rate limit transactional_write (checkout/voucher) secara aman
redis-cli --scan --pattern "ratelimit:api:transactional_write:*" | head -n 20
```
