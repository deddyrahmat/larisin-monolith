---
title: "ADR-0002: Konsolidasi Consumer ke Single NotificationListener Berbasis EventEmitter2"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/notification.module.ts
---

# ADR-0002: Konsolidasi Consumer ke Single `NotificationListener` Berbasis `EventEmitter2`

## Context and Problem Statement

Pada desain awal berbasis polyrepo microservice, modul notifikasi dirancang untuk mengonsumsi topik pesan dari broker eksternal melalui beberapa file consumer terpisah per domain (`order.consumer.ts`, `payment.consumer.ts`, `user.consumer.ts`, `vendor.consumer.ts`, dan rencana `review.consumer.ts`).

Setelah seluruh domain dikonsolidasikan ke dalam **Larisin Modular Monolith** (satu proses Node.js, satu `AppModule`), mempertahankan message broker eksternal hanya untuk menyalurkan domain event antar-modul di proses yang sama menimbulkan overhead operasional tinggi (deploy broker, serialisasi jaringan, manajemen consumer group & offset). Tim harus menentukan bagaimana mekanisme ingesti event dan struktur organisasi listener di dalam `NotificationModule`.

---

## Decision Drivers

- **Kesederhanaan Operasional Monolith**: Menghilangkan ketergantungan infrastruktur broker pesan eksternal (selaras dengan [User Module ADR-0004](../../user-module/90-decisions/ADR-0004-eventemitter2-replaces-kafka.md)).
- **Latensi Ingesti Sub-Milidetik**: Domain event dari `OrderModule`, `PaymentModule`, `UserModule`, dan `VendorModule` langsung memicu pembuatan notifikasi in-process.
- **Titik Masuk Terpusat**: Memudahkan developer menemukan seluruh event yang menghasilkan notifikasi dalam satu berkas.
- **Idempotensi di Sisi Consumer**: Mencegah duplikasi notifikasi apabila produsen memancarkan event yang sama berulang kali.

---

## Considered Options

- **Opsi 1 — Mempertahankan Message Broker Eksternal (Outbox + Consumer Group)**: Tetap menjalankan broker terpisah meskipun seluruh modul sudah berada dalam satu monolith.
- **Opsi 2 — Memecah Listener Per Domain (`OrderNotificationListener`, `PaymentNotificationListener`, `VendorNotificationListener`, `UserNotificationListener`, `ReviewNotificationListener`) Berbasis `EventEmitter2`**: Satu kelas listener per bounded context.
- **Opsi 3 — Menggabungkan Seluruh `@OnEvent` ke Satu Kelas `NotificationListener` Berbasis `EventEmitter2`**: Seluruh handler event lintas modul disatukan dalam `src/modules/notification/service/notification.listener.ts` dengan helper internal `notify()`.

---

## Decision Outcome

Opsi yang diimplementasikan di codebase saat ini: **Opsi 3 — Satu kelas `NotificationListener` berbasis `@nestjs/event-emitter` (`EventEmitter2`)** yang menaungi **24 handler method dan 27 dekorator `@OnEvent`** (23 event aktif + 4 event dormant).

### Detail Implementasi Aktual (`src/modules/notification/service/notification.listener.ts`)

1. Seluruh 4 domain consumer lama (`Order`, `Payment`, `User/Auth`, `Vendor`) digabung ke dalam satu file 547 baris.
2. Seluruh method meneruskan payload ke helper privat `this.notify(event, payload)` yang memanggil `this.notificationService.createAndDispatch(...)` dengan `idempotencyKey` berbasis tipe + ID referensi.
3. Tiga method memiliki alias `@OnEvent` ganda untuk kompatibilitas nama event:
   - `handlePasswordReset`: `user.password_reset` & `user.password_reset_requested` *(keduanya dormant)*.
   - `handleWithdrawalSuccess`: `withdrawal.completed` & `vendor.withdrawal_success` *(keduanya aktif — dipancarkan bersamaan oleh `WithdrawalService`!)*.
   - `handleWithdrawalFailed`: `withdrawal.rejected` *(dormant)* & `vendor.withdrawal_failed` *(aktif)*.

> [!WARNING] Implementation Note: Celah Serius yang Muncul dari Implementasi Saat Ini
> 1. **Nol `try/catch` di Seluruh 24 Handler (`SEC-11`)**: Jika Redis/Prisma melempar error di dalam handler `@OnEvent`, exception tidak tertangkap oleh listener dan berisiko memicu *unhandled promise rejection* pada event loop Node.js.
> 2. **Tanpa Validasi Tipe Payload (`event: any`)**: Karena seluruh handler menerima `event: any` tanpa interface bersama di `src/core/events/`, ketidaksesuaian nama field tidak terdeteksi saat kompilasi — menyebabkan bug P0 kebocoran email seller (`SEC-04`), `RpNaN` pada `payment.success` (`SEC-08`), dan `userId = shopId` (`SEC-07`).
> 3. **Tidak Ada Replay & Persistence**: Berbeda dari broker durable, event `EventEmitter2` lenyap seketika jika proses crash sebelum `NotificationService` sempat menulis baris ke PostgreSQL.
> 4. **Consumer yang Tertinggal Saat Migrasi**: `review.consumer.ts` tidak pernah dimigrasikan, sementara modul baru (`BlogModule`, `ProductCatalogModule`) dan beberapa event baru (`user.deleted`, `suborder.dispute_created`, `admin.withdrawal_sla_reminder`, `product-stock-depleted`) tidak ditambahkan — menghasilkan **26 orphan domain events** (lihat [Cross-Module Notification Catalog](../20-business-flows/cross-module-notification-catalog.md)).

### Positive Consequences

- **Nol Infrastruktur Tambahan**: Tidak perlu menjalankan cluster broker atau mengelola skema topik terpisah di staging/produksi.
- **Latensi Sangat Rendah**: Pemanggilan event terjadi langsung di dalam event loop yang sama (< 1 ms).
- **Mudah Diaudit di Satu Berkas**: Seluruh pemetaan event → notifikasi dapat dilihat dalam satu file (`notification.listener.ts`).

### Negative Consequences

- **God-Listener (547 Baris) & Menurunnya Maintainability**: Menyatukan semua domain dalam satu file membuat perubahan di satu domain berisiko memengaruhi helper bersama (`notify()` — terbukti saat fallback `event.customerEmail` membocorkan email seller ke pembeli).
- **Ketiadaan Error Boundary & Event Replay**: Kegagalan ingesti tidak memiliki mekanisme *auto-replay* dari log event.
- **4 Listener Dormant Menumpuk**: `user.password_reset`, `user.password_reset_requested`, `auth.otp_requested`, dan `withdrawal.rejected` masih terdaftar namun tidak pernah dipancarkan lagi (`TD-22`).

### Revisit Triggers

1. Bungkus `notify()` dengan `try/catch` terstruktur dan ganti `event: any` dengan interface kontrak di `src/core/events/` segera pada sprint hardening berikutnya.
2. Pecah `NotificationListener` menjadi file per domain (Opsi 2) ketika jumlah handler melewati 30 method (misalnya setelah menghubungkan `ReviewModule`, `Dispute`, `User Deletion`, dan `Affiliate`).
3. Pertimbangkan *Transactional Outbox Pattern* jika kepatuhan bisnis menuntut garansi *at-least-once event delivery* saat proses monolith mengalami crash mendadak.

---

## Pros and Cons of the Options

### Opsi 1: Message Broker Eksternal

- **Good**, karena durable, mendukung *replay*, dan siap untuk topologi microservice terdistribusi.
- **Bad**, karena overhead operasional, biaya memori/CPU infrastruktur, dan kompleksitas pengembangan lokal yang tidak proporsional untuk modular monolith tunggal.

### Opsi 2: Multi-File Domain Listeners Berbasis `EventEmitter2`

- **Good**, karena menjaga *Single Responsibility Principle* per domain, mencegah helper bersama salah-fallback antar audiens (pembeli vs penjual), dan memudahkan pemeliharaan jangka panjang.
- **Bad**, karena membutuhkan sedikit lebih banyak file dan registrasi provider di `NotificationModule`.

### Opsi 3: Single `NotificationListener` Berbasis `EventEmitter2` (Dipilih)

- **Good**, karena migrasi cepat, satu titik inspeksi, dan tanpa dependensi broker eksternal.
- **Bad**, karena rentan menjadi *God Class*, mencampur fallback email antar audiens, serta tidak memiliki ketahanan *replay* bila proses mati di tengah jalan.

---

## Referensi Silang

- [User Module ADR-0004 — EventEmitter2 Menggantikan Kafka](../../user-module/90-decisions/ADR-0004-eventemitter2-replaces-kafka.md)
- [Event Ingestion & Idempotent Dispatch](../20-business-flows/event-ingestion-and-idempotent-dispatch.md)
- [Audit Orphan Events & Payload Gaps 2026](../99-history/2026-cross-module-orphan-events-and-payload-gaps.md)
