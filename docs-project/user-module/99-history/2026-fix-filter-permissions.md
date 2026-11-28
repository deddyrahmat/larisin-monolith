---
title: "Record Histori: Perbaikan Filter, Sort, dan Paginasi Master Permissions"
module: user-module
doc_type: history
status: resolved
incident_date: 2026-03-18
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/controller/roles.controller.ts
  - src/modules/user/service/roles.service.ts
  - src/modules/user/dto/roles.dto.ts
supersedes:
  - docs/user-module/fix-filter-permissions.md
---

# Record Histori: Perbaikan Filter, Sort, dan Paginasi Master Permissions

## 1. Konteks dan Akar Masalah (RCA)

Halaman katalog Master Permission pada `remote-admin` sebelumnya memuat seluruh daftar permission sekaligus dari backend tanpa paginasi server-side, tanpa pencarian parsial, dan tanpa penyaringan kategori yang terstruktur. Ketika jumlah permission bertambah pasca-redesain RBAC (> 55 permission global dan tenant), tabel admin menjadi lambat dan menyulitkan administrator mencari permission spesifik (misalnya seluruh permission terkait `vendor`/`shop` atau `wallet`).

---

## 2. Solusi dan Remediasi yang Diterapkan

- **Endpoint Kanonik**: Menyelaraskan rute pada `RolesController` di **`GET /api/v1/permissions`** (dengan alias backward-compatible `GET /api/v1/api/permissions`), diproteksi `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions({ action: 'role:read' }, { action: 'role:manage' })`.
- **DTO Query Tervalidasi (`PermissionQueryDto`)**: Menambahkan parameter query:
  - `page` (integer ≥ 1, default `1`)
  - `limit` (integer 1–100, default `20`)
  - `search` (pencarian parsial *case-insensitive* pada `name` dan `description`)
  - `category` (filter grup permission — **bukan** parameter `domain`)
  - `sortBy` (`name` | `description` | `id`, default `name`)
  - `sortOrder` (`asc` | `desc`, default `asc`)
- **Logika Pemetaan Kategori di `RolesService.findAllPermissions()`**:
  - `category=ALL` (atau kosong): mengembalikan semua kategori.
  - `category=vendor` atau `category=shop`: menggabungkan permission berawalan `vendor:` **dan** `shop:` (aman digabungkan dengan filter `search` melalui klausa Prisma `AND`).
  - `category=system`: menggabungkan permission berawalan `manage_` (legacy) **dan** `setting:`.
  - Kategori lainnya (misal `user`, `order`, `wallet`, `product`): menyaring `name.startsWith("${cat}:")`.
- **Enrichment & Metadata Paginasi**: Setiap item diperkaya field turunan `category` (hasil `extractPermissionCategory(p.name)`) dan dikembalikan bersama `meta: { total, page, limit, totalPages }` melalui eksekusi paralel `Promise.all([count, findMany])`.

---

## 3. Verifikasi Hasil

- Pemanggilan `GET /api/v1/permissions?category=vendor&search=order&page=1&limit=20&sortBy=name&sortOrder=asc` mengembalikan hasil terfilter akurat tanpa konflik antara klausa `OR` pencarian dan `OR` kategori.
- Nilai `sortBy` di luar allowlist (`['name', 'description', 'id']`) otomatis jatuh kembali ke `'name'`, mencegah error Prisma atau manipulasi kolom urutan.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- [Referensi API Roles dan Permissions](../30-api-reference/roles-and-permissions.md)
- [Katalog Master Permission](../40-security/permission-catalog.md)
- [ADR-0008: Standarisasi Taksonomi Hak Akses](../90-decisions/ADR-0008-permission-taxonomy-redesign.md)
