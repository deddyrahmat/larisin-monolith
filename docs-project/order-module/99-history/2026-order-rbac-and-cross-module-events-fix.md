---
title: "Record Histori: Perbaikan RBAC Order Vendor & Penyelarasan Kontrak/Event Lintas Modul"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-10-12
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/chat/service/chat.listener.ts
supersedes:
  - docs/rbac-redesign/01-audit-temuan.md
  - docs/rbac-redesign/03-impact-analysis.md
  - docs/rbac-redesign/06-guard-architecture.md
---

# Record Histori: Perbaikan RBAC Order Vendor & Penyelarasan Kontrak/Event Lintas Modul

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Audit**: Oktober 2026
- **Status**: Selesai (*Resolved*, dengan 1 item *backlog* inkonsistensi `user?.shopId` pada sengketa)
- **Ringkasan**: Audit RBAC menyeluruh dan verifikasi integrasi lintas modul menemukan tiga masalah struktural: (1) vendor mendapat `403 Forbidden` saat memproses pesanan akibat ketidaksinkronan nama permission (`order:write` di seed vs `order:update` di controller vs `order:process` di service); (2) `PaymentModule` membutuhkan verifikasi nominal `totalAmount` otoritatif dari server agar tidak mempercayai payload client; dan (3) keselarasan event `suborder.completed`, `suborder.cancelled`, dan `suborder.returned` untuk membuka hak ulasan di `ReviewModule` serta mengelola siklus ruang chat di `ChatModule`.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

1. **Permission Naming Mismatch (Penyebab `403 Forbidden`)**:
   - Skrip seed user (`seed-user.ts`) sebelumnya mendaftarkan izin generik `order:write`.
   - `VendorSubOrderController` mendeklarasikan `@RequirePermissions({ action: 'order:update', isTenantSpecific: false })`.
   - Sementara di dalam `ParentOrderService`, sebagian cabang mengecek `order:process` yang belum terdaftar di database permission.
   - Selain itu, konfigurasi platform admin sebelumnya sempat dirujuk sebagai `platform:manage` pada dokumen lama padahal izin resminya adalah `setting:manage`.
2. **Kebutuhan Otoritas Nominal Tagihan di `PaymentModule`**:
   - Sebelum `ORDER_CONTRACT.getOrderById` tersedia, `PaymentModule` rentan menerima nilai `amount` dari payload request client saat inisiasi Midtrans Snap.
3. **Race Condition Hak Ulasan & Ruang Chat Pasca-Selesai**:
   - Pemancaran event `suborder.completed` non-blocking membuat `ReviewEligibility` belum sempat tersimpan ke database ketika halaman B2C langsung me-refetch tombol *"Beri Ulasan"*.
   - `ChatModule` mendengarkan tiga sinyal event (`suborder.completed`, `suborder.cancelled`, `suborder.returned`) pada `ChatListener`: `suborder.completed` bersifat *intentional no-op* (hanya mencatat log dan membiarkan ruang chat tetap aktif selama jendela garansi 7 hari tanpa scheduler/cron auto-close; kedaluwarsa diperiksa secara *lazy* saat `POST /chat/rooms`), sedangkan `suborder.cancelled` dan `suborder.returned` menutup ruang chat secara instan (lihat [Room Lifecycle & Guarantee Window](../../chat-module/20-business-flows/room-lifecycle-and-guarantee-window.md)).

---

## 3. Solusi yang Diterapkan

1. **Standardisasi Permission Order Granular & Hybrid Guard**:
   - Mengganti `order:write` / `order:update` menjadi tiga izin eksplisit sesuai prinsip *Least Privilege*:
     - `order:process` (memproses `PROCESSING`, mengemas `PACKED`, menanggapi/mengonfirmasi sengketa retur).
     - `order:ship` (menginput resi & mengirim `SHIPPED`).
     - `order:cancel` (pembatalan pesanan oleh vendor via `vendor-cancel`).
   - Mempertahankan `setting:manage` pada `SettingsController` (`/api/v1/admin/settings`).
   - Memasang pola **Hybrid SubOrder RBAC** pada `VendorSubOrderController` (`isTenantSpecific: false` pada `@RequirePermissions` + verifikasi `user.tenant_permissions[subOrder.shopId]` dengan fallback `USER_CONTRACT.validateUserPermissions` di `ParentOrderService`).
2. **Otoritas Nominal Tagihan via `ORDER_CONTRACT.getOrderById`**:
   - `OrderContractImpl.getOrderById` mengembalikan `OrderPaymentSnapshot` (`totalAmount`, `userId`, `status`, `paymentStatus`) dari `parent_orders` sehingga `PaymentService` memverifikasi nominal pembayaran langsung dari database Order (anti-tampering).
3. **Penyelarasan Event Lintas Modul & Synchronous Review Barrier**:
   - `ParentOrderService.markSubOrderAsCompleted` menggunakan `await this.eventEmitter.emitAsync('suborder.completed', payload)` agar `ReviewListener` (`@OnEvent('suborder.completed')`) selesai melakukan `upsert` `ReviewEligibility` sebelum HTTP `200 OK` kembali, diperkuat *self-healing* via `ORDER_CONTRACT.verifyCompletedSubOrderItem` dan `getCompletedSubOrderItemsForUser`.
   - Menyelaraskan event `suborder.completed`, `suborder.cancelled`, dan `suborder.returned` dengan `ChatListener`, `VendorEventHandler`, `ProductEventListener`, `NotificationListener`, dan `PaymentGateway`.

> [!WARNING] Implementation Note
> Masih terdapat satu *backlog* RBAC pada cabang sengketa (`getSubOrderDispute`, `respondSubOrderDispute`, `confirmSubOrderReturnReceived`, dan `DisputeMediaController.validateAccess`) yang masih memeriksa `subOrder.shopId === user?.shopId` alih-alih `user.tenant_permissions?.[subOrder.shopId]` + `USER_CONTRACT`. Selain itu, terdapat 3 event yatim (*orphan events*) tanpa listener aktif di monolith: `suborder.dispute_created`, `order.created`, dan `order.processing`.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Katalog Permission: [40-security/permission-catalog.md](../40-security/permission-catalog.md)
- Kontrak Internal & Events: [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Panduan Proteksi Endpoint: [50-guides/protecting-an-order-endpoint.md](../50-guides/protecting-an-order-endpoint.md)
- Keputusan Arsitektur: [ADR-0007: Decoupled Dispute Media & Hybrid SubOrder RBAC](../90-decisions/ADR-0007-decoupled-dispute-media-and-hybrid-suborder-rbac.md)
