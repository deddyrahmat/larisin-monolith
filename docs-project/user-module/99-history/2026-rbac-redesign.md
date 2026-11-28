---
title: "Record Histori: Redesain Taksonomi RBAC dan Guard Multi-Tenant"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-03-10
owner: "@security-team"
last_reviewed: 2026-11-23
source_of_truth:
  - scripts/seed/seed-user.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/user/service/roles.service.ts
supersedes:
  - docs/rbac-redesign/00-INDEX.md
  - docs/rbac-redesign/01-audit-temuan.md
  - docs/rbac-redesign/02-permission-taxonomy.md
  - docs/rbac-redesign/03-impact-analysis.md
  - docs/rbac-redesign/04-implementation-plan.md
  - docs/rbac-redesign/05-migration-script-design.md
  - docs/rbac-redesign/06-guard-architecture.md
---

# Record Histori: Redesain Taksonomi RBAC dan Guard Multi-Tenant

## 1. Ringkasan Eksekutif dan Temuan Audit (RCA)

Audit menyeluruh terhadap seluruh controller dan seeder RBAC menemukan beberapa penyebab utama error `403 Forbidden` yang tidak konsisten maupun celah eskalasi hak akses:

1. **Ketidaksinkronan Master Seed vs Decorator Controller**: 27 permission pada seeder lama tidak seragam (campuran kapitalisasi, underscore, dan titik), sementara string yang dipakai controller seperti `order:process`, `order:ship`, `wallet:bank:manage`, dan `wallet:withdrawal:request` belum terdaftar di database sehingga penjual sah terblokir saat memproses pesanan.
2. **Ambiguitas Izin Global vs Tenant**: Nama permission yang sama dipakai untuk membaca seluruh data platform dan membaca data milik satu toko, membuka risiko kebocoran akses lintas konteks.
3. **Ketiadaan Evaluasi Super-Permission & Isolasi Portal**: `PermissionsGuard` sebelumnya belum secara konsisten memperluas `${domain}:manage` / `shop:manage` maupun memblokir Admin/Staf Platform dari endpoint tenant-specific toko.

---

## 2. Solusi dan Remediasi yang Diterapkan

- **Standardisasi Taksonomi Permission (`scripts/seed/seed-user.ts`)**: Menetapkan format huruf kecil berpemisah titik dua (`:`) dengan dukungan 2 segmen (`<domain>:<action>`), 3 segmen sub-resource (`wallet:bank:manage`, `wallet:withdrawal:request`, `wallet:withdrawal:approve`, `shop:courier:manage`), dan akhiran `_all` khusus lingkup global admin (`order:read_all`, `order:manage_all`, `product:read_all`, `report:export_all`).
- **Peran Bawaan Multi-Tenant Lengkap**: Menambahkan peran sistem `Super Admin`, `Customer`, `Vendor Owner`, `Vendor Staff`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, dan `Keuangan Toko` secara idempotent via `upsert`.
- **Refaktor `PermissionsGuard` (5 Langkah Evaluasi)**:
  1. Blokir segera jika `isTenantSpecific && isPlatformAdminOrStaff` (*Strict Portal Segregation*, termasuk `SUPER_ADMIN`).
  2. Validasi izin spesifik toko menggunakan `shopId` (`params.shopId || body.shopId || headers['x-shop-id']`) termasuk `${domain}:manage` dan `shop:manage`.
  3. Bypass `isSuperAdminRole` (`SUPER_ADMIN` / `ADMIN`) untuk endpoint non-tenant.
  4. Evaluasi `global_permissions` termasuk `${domain}:manage` dan `${domain}:manage_all`.
  5. Fallback pemeriksaan pada `tenant_permissions` lintas tenant.

---

## 3. Verifikasi Hasil

- Seluruh endpoint Vendor, Order, Wallet, Bank Account, dan Admin Panel selaras 100% dengan master permission di `scripts/seed/seed-user.ts`.
- Pengujian peran `Vendor Owner`, `Vendor Staff`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, dan `Super Admin` mengonfirmasi tidak ada lagi `403` palsu maupun kebocoran akses antar-toko/antar-portal.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- [Katalog Master Permission](../40-security/permission-catalog.md)
- [Alur Bisnis Otorisasi RBAC](../20-business-flows/rbac-authorization.md)
- [Panduan Menambahkan Permission Baru](../50-guides/adding-a-new-permission.md)
- [Step-Up OTP dan Pola RBAC UI](../60-frontend-integration/step-up-and-rbac-ui-patterns.md)
- [ADR-0002: Hybrid Multi-Tenant RBAC](../90-decisions/ADR-0002-hybrid-rbac-global-and-tenant.md)
- [ADR-0008: Standarisasi Taksonomi Hak Akses](../90-decisions/ADR-0008-permission-taxonomy-redesign.md)
