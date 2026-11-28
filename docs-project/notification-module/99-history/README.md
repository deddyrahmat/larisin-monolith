---
title: Record Histori Migrasi, Audit Keamanan & Penyelarasan Event — Notification Module
module: notification-module
doc_type: history-index
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
---

# Record Histori Migrasi, Audit Keamanan & Penyelarasan Event — Notification Module

Direktori ini mengarsipkan catatan historis (*point-in-time records*), post-mortem migrasi, dan laporan audit kode mendalam pada **Notification Module** di Larisin Monolith. Seluruh dokumen di sini bersifat **arsip historis** untuk menjaga konteks keputusan dan akuntabilitas remediasi — untuk kontrak API, alur bisnis, dan panduan pengembangan yang berlaku aktif, selalu rujuk tautan *Living Documentation* pada tabel di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Inisiatif / Audit | Ruang Lingkup & Arsip Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
|---|---|---|:---:|---|
| [2026-monolith-migration-notification-service.md](./2026-monolith-migration-notification-service.md) | 2026-08 → 2026-11 | Konsolidasi `notification-service` ke `larisin-monolith` (`PORT=8010`), arsip `docs/notification-module/06-migration-guide.md`, `docs/migration-plans/plan-notif.md`, `docs/migration-plans/notification-service/01..06`, dan `docs/perbaikan-microservice/`, disertai post-mortem sign-off "100/100" | Completed (dengan Residual Debt) | [Arsitektur](../00-overview/architecture.md), [Migration Map](../MIGRATION-MAP.md), [ADR-0001..0006](../90-decisions/README.md) |
| [2026-notification-security-and-delivery-audit.md](./2026-notification-security-and-delivery-audit.md) | 2026-11-27 | Audit kode menyeluruh yang mengungkap **26 temuan P0–P3** (4 P0, 8 P1, 8 P2, 6 P3): kebocoran email seller, mass assignment `PUT /preferences`, OTP plaintext di log/DB, Firebase fake-success, hingga B2B `markAsRead` 404 | Open Backlog (Terverifikasi) | [Security Controls](../40-security/security-controls.md), [Data Privacy & Operations](../40-security/data-privacy-and-operations.md), [B2B Notification UI](../60-frontend-integration/b2b-notification-center-ui.md) |
| [2026-cross-module-orphan-events-and-payload-gaps.md](./2026-cross-module-orphan-events-and-payload-gaps.md) | 2026-11-27 | Audit keselarasan event lintas 8 modul monolith: 26 orphan domain events (`review.*`, `article.*`, `product.*`, `category.*`, `user.*`, `suborder.dispute_created`, `admin.withdrawal_sla_reminder`, dll.), 4 dormant `@OnEvent`, 3 orphaned `.hbs`, serta bug payload | Open Backlog (Terverifikasi) | [Cross-Module Notification Catalog](../20-business-flows/cross-module-notification-catalog.md), [Internal DI & Events](../30-api-reference/internal-di-and-events.md), [Adding a New Notification Type](../50-guides/adding-a-new-notification-type.md) |

---

## Panduan Membaca Arsip Histori

1. **Jangan mengutip dokumen lama di `docs/` secara langsung**: Seluruh dokumen arsip di `docs/notification-module/`, `docs/migration-plans/`, dan `docs/perbaikan-microservice/` memuat istilah lama yang sebagian terkorupsi oleh skrip replace massal dan tidak lagi mencerminkan monolith aktual. Lihat peta konsolidasi lengkap di [MIGRATION-MAP.md](../MIGRATION-MAP.md).
2. **Lacak status perbaikan melalui `CHANGELOG.md` dan `40-security/security-controls.md`**: Setiap kali temuan dari audit 2026-11-27 diselesaikan dalam PR, perbarui tabel status di *living docs* serta tambahkan entri baru pada [CHANGELOG.md](../CHANGELOG.md).
