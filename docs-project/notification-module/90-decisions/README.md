---
title: Architectural Decision Records (ADR) — Notification Module
module: notification-module
doc_type: adr-index
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
---

# Architectural Decision Records (ADR) — Notification Module

Direktori ini mencatat keputusan-keputusan arsitektur signifikan (*Architectural Decision Records*) pada **Notification Module** di Larisin Monolith. Seluruh dokumen mengikuti standar **MADR 4.0** (*Markdown Any Decision Records*) dengan verifikasi langsung terhadap kode sumber aktual.

---

## Siklus Hidup ADR (Lifecycle Workflow)

Setiap keputusan arsitektur melewati tahapan status berikut agar jejak alasan historis tetap terjaga tanpa menghapus konteks lama:

```mermaid
flowchart LR
    Proposed["proposed<br/>(Draft RFC / Diskusi Tim)"] --> Accepted["accepted<br/>(Berlaku di Produksi)"]
    Proposed --> Rejected["rejected<br/>(Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated<br/>(Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded<br/>(Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Immutable Filename**: Jangan pernah menghapus atau mengganti nama file ADR lama. Jika sebuah keputusan berubah secara fundamental (misalnya berpindah dari `setImmediate()` ke BullMQ atau memperkenalkan `NotificationGateway` di namespace `/notifications`), buat ADR baru (`ADR-0007-...`) dan ubah status ADR lama menjadi `superseded` disertai tautan ke penggantinya.
2. **Wajib MADR 4.0 Lengkap**: Setiap ADR harus memuat *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (mencakup konsekuensi **positif**, **negatif**, dan *Revisit Triggers*), serta *Pros and Cons of the Options*.
3. **100% Terverifikasi Kode (`source_of_truth`)**: Setiap ADR wajib menautkan file sumber aktual di `larisin-monolith` serta mencatat secara jujur celah implementasi yang ditemukan di dalam callout `Implementation Note`.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
|---|---|:---:|---|---|
| [ADR-0001](./ADR-0001-direct-otp-service-di-and-missing-notification-contract.md) | Injeksi Langsung `OtpService` (`forwardRef`) dan Belum Adanya `NOTIFICATION_CONTRACT` | Accepted | 2026-11-27 | `@team-notification` |
| [ADR-0002](./ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md) | Konsolidasi Consumer ke Single `NotificationListener` Berbasis `EventEmitter2` | Accepted | 2026-11-27 | `@team-notification` |
| [ADR-0003](./ADR-0003-five-driver-strategy-mailer-and-handlebars-templates.md) | Strategy Pattern 5-Driver Nodemailer & Resolusi Template Handlebars 3 Tingkat | Accepted | 2026-11-27 | `@team-notification` |
| [ADR-0004](./ADR-0004-redis-backed-otp-security-engine.md) | Mesin Keamanan OTP Berbasis Redis (CSPRNG, SHA-256, `timingSafeEqual` & Rate Limiter) | Accepted | 2026-11-27 | `@team-notification` |
| [ADR-0005](./ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md) | Dispatch In-Process via `setImmediate()` & Kesiapan Skema `NotificationDLQ` Tanpa Worker | Accepted | 2026-11-27 | `@team-notification` |
| [ADR-0006](./ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md) | Strategi Inbox Polling / On-Demand REST vs Penundaan Real-Time Gateway (`NotificationGateway` / SSE) | Accepted | 2026-11-27 | `@team-notification` |

---

## Referensi Silang ADR Lintas Modul

- [User Module ADR-0004 — EventEmitter2 Menggantikan Kafka](../../user-module/90-decisions/ADR-0004-eventemitter2-replaces-kafka.md)
- [User Module ADR-0005 — Pendelegasian Pengiriman OTP ke Notification Module](../../user-module/90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
- [Vendor Module ADR-0004 — Step-Up OTP Rekening Bank & Cooling-Off 48 Jam](../../vendor-module/90-decisions/ADR-0004-bank-account-step-up-otp-and-48h-cooling-off.md)
- [Payment Module ADR-0006 — Isolasi WebSocket `PaymentGateway` dari `ChatGateway`](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
