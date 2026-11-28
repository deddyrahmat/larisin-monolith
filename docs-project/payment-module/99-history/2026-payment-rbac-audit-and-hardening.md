---
title: "Record Histori: Audit & Hardening RBAC Payment Module"
module: payment-module
doc_type: history
status: resolved
owner: "@security-team"
incident_date: 2026-09-30
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
supersedes:
  - docs/rbac-redesign/01-audit-temuan.md
---

# Record Histori: Audit & Hardening RBAC Payment Module

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Audit Awal**: 30 September 2026 (diteruskan dengan *hardening* sepanjang Oktober–November 2026)
- **Status**: Selesai (*Resolved*) — dengan 2 catatan penyempurnaan backlog (`payment:manage` & pemisahan izin `/reconcile`)
- **Ringkasan**: Audit RBAC menyeluruh atas `larisin-monolith` mengungkap bahwa `PermissionsGuard` global sebelumnya tidak aktif (`return true;`), rute pembeli pada `PaymentController` sempat memakai permission tak ter-seed `order:read_own`, serta permission `payment:read` dan `payment:refund` yang sudah ada di *seed* belum terpasang di controller mana pun (*orphan permissions*). Remediasi mengaktifkan `PermissionsGuard` secara riil, membersihkan rute pembeli agar mengandalkan `JwtAuthGuard` + verifikasi kepemilikan `userId`, serta memasang `payment:read` dan `payment:refund` pada seluruh endpoint sensitif.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Temuan utama dari baseline audit (`docs/rbac-redesign/01-audit-temuan.md`) yang berdampak pada `PaymentModule`:

1. **`PermissionsGuard` Non-Aktif (`return true`)**: Seluruh dekorator `@RequirePermissions(...)` di seluruh codebase tidak pernah dievaluasi saat runtime; setiap pengguna terautentikasi dapat melampaui guard permission.
2. **Permission Tak Ter-Seed `order:read_own` di Rute Pembeli**: `PaymentController` (sebelumnya di baris 86, 93, 100) menempelkan `order:read_own` pada endpoint pembeli. Padahal role `Customer` di `seed-user.ts` memiliki `global_permissions` kosong — begitu `PermissionsGuard` diaktifkan, seluruh pembeli akan langsung terkena `403 Forbidden` saat mengecek pembayaran mereka sendiri.
3. **Orphan Permissions `payment:read` dan `payment:refund`**: Kedua permission tersebut sudah terdefinisi di `seed-user.ts` untuk `Super Admin`, tetapi tidak satu pun controller di `PaymentModule` yang menggunakannya (termasuk endpoint `POST /api/v1/payments/refunds`).

---

## 3. Solusi yang Diterapkan

1. **Aktivasi Penuh `PermissionsGuard` (`src/core/guards/permissions.guard.ts`)**:
   - Guard kini membaca metadata `'permissions'` via `Reflector`, menegakkan *Strict Portal Segregation*, memberi akses bypass hanya bagi `isSuperAdminRole(...)`, memverifikasi kecocokan `global_permissions` atau domain super-permission (`{domain}:manage`), serta melempar `ForbiddenAppException` dengan `ErrorCode.INSUFFICIENT_PERMISSION` (`403`) bila gagal.
2. **Pembersihan `order:read_own` dari Rute Pembeli (`PaymentController`)**:
   - Endpoint pembeli (`GET /payments/methods`, `POST /payments`, `POST /payments/charge`, `GET /payments/:orderId`, `GET /payments/:orderId/status`, `GET /payments`, `DELETE /payments/:orderId`) kini dilindungi oleh `JwtAuthGuard` ditambah pengecekan kepemilikan ketat di lapisan service (`orderData.userId === dto.userId` dan `payment.userId === request.user.id`).
   - Khusus `GET /payments/:orderId` dan `GET /payments/:orderId/status`, admin platform dengan izin `payment:read` (atau `Super Admin`) diizinkan membaca lintas user via helper `canReadAllPayments(request.user)`.
3. **Pemasangan `payment:read` dan `payment:refund` di Rute Admin & Refund**:
   - `POST /api/v1/payments/refunds` kini dilindungi `@UseGuards(JwtAuthGuard, PermissionsGuard)` + `@RequirePermissions({ action: 'payment:refund' })`.
   - `AdminPaymentController` (`@UseGuards(JwtAuthGuard, PermissionsGuard)`) menegakkan:
     - `payment:read` pada `GET /admin/payments`, `GET /admin/payments/refunds`, dan `GET /admin/payments/:orderId/inquire`.
     - `payment:refund` pada `POST /admin/payments/refunds` dan `POST /admin/payments/:orderId/reconcile`.

> [!WARNING] Implementation Note
> Dua temuan backlog RBAC masih ada pada kode berjalan saat ini:
>
> 1. **Permission `payment:manage` Tidak Ada di Seed**: Helper `PaymentController.canReadAllPayments` (baris 38) memeriksa `perms.includes('payment:read') || perms.includes('payment:manage')`. Meskipun `PermissionsGuard` juga mengenali pola `${domain}:manage`, string `payment:manage` belum didefinisikan di `scripts/seed/seed-user.ts`.
> 2. **Penggunaan `payment:refund` untuk `/reconcile`**: Endpoint `POST /api/v1/admin/payments/:orderId/reconcile` saat ini memakai `@RequirePermissions({ action: 'payment:refund' })` (alih-alih permission terpisah seperti `order:mark_paid` atau `payment:reconcile`). Hal ini menyatukan hak rekonsiliasi lunas (Pay-In) dengan hak pengembalian dana keluar (Refund) pada satu izin yang sama sehingga perlu dipisahkan jika tim Finance membagi peran *Settlement Officer* dan *Refund Officer*.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Katalog Permission Payment Module: [../40-security/permission-catalog.md](../40-security/permission-catalog.md)
- Kontrol Keamanan Payment Module: [../40-security/security-controls.md](../40-security/security-controls.md)
- Referensi API Admin Payments & Refunds: [../30-api-reference/admin-payments-and-refunds.md](../30-api-reference/admin-payments-and-refunds.md)
- Referensi API Buyer Payments & Charge: [../30-api-reference/payments-and-charge.md](../30-api-reference/payments-and-charge.md)
