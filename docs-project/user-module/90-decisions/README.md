---
title: Architectural Decision Records (ADR) — User Module
module: user-module
doc_type: adr-index
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.module.ts
  - src/modules/user/user.module.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
---

# Architectural Decision Records (ADR) — User Module

Direktori ini mencatat keputusan-keputusan arsitektur signifikan (*Architectural Decision Records*) pada sub-sistem User, Autentikasi, dan Identity Access Management (IAM) di Larisin Monolith. Seluruh dokumen mengikuti standar **MADR 4.0** (*Markdown Any Decision Records*).

---

## Siklus Hidup ADR (Lifecycle Workflow)

Setiap keputusan arsitektur melewati tahapan status berikut agar riwayat perubahan dapat diaudit tanpa menghapus konteks historis:

```mermaid
flowchart LR
    Proposed["proposed<br/>(Draft RFC / Diskusi Tim)"] --> Accepted["accepted<br/>(Berlaku di Produksi)"]
    Proposed --> Rejected["rejected<br/>(Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated<br/>(Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded<br/>(Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Jangan menghapus atau mengganti nama file ADR lama**: Jika sebuah keputusan berubah secara fundamental (misalnya migrasi dari HS256 ke RS256 atau dari `EventEmitter2` ke Redis Streams), buat ADR baru dengan nomor urut berikutnya (`ADR-0009-...`) lalu ubah status ADR lama menjadi `superseded` sambil mencantumkan tautan ke ADR penggantinya — atau perbarui bagian *Implementation Note* bila implementasi monolith berevolusi dari desain awal.
2. **Wajib MADR 4.0 lengkap**: Setiap ADR harus memiliki *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (mencakup konsekuensi **positif** sekaligus **negatif**), serta *Pros and Cons of the Options*.
3. **Terverifikasi Kode (`source_of_truth`)**: Setiap ADR wajib mencantumkan daftar file sumber di `src/` atau `scripts/` yang mengimplementasikan keputusan tersebut.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
|---|---|:---:|---|---|
| [ADR-0001](./ADR-0001-rs256-access-token-hs256-refresh-token.md) | Strategi Penandatanganan JWT HS256 (Access & Refresh) dengan Refresh Token Rotation di Monolith | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0002](./ADR-0002-hybrid-rbac-global-and-tenant.md) | Model Otorisasi Hibrida Multi-Tenant RBAC dan Strict Portal Segregation | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0003](./ADR-0003-in-process-contract-replaces-grpc.md) | Penggantian gRPC dengan In-Process Contract Interface (`IUserContract` dan `IAuthContract`) | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0004](./ADR-0004-eventemitter2-replaces-kafka.md) | Penggunaan In-Process EventEmitter2 Menggantikan Apache Kafka untuk Domain Events Lokal | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0005](./ADR-0005-otp-delivery-delegated-to-notification.md) | Pendelegasian Pengiriman OTP ke Notification Module (`OtpService` → `NotificationService`) | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0006](./ADR-0006-step-up-otp-for-critical-operations.md) | Penegakan Step-Up OTP Bertingkat untuk Operasi Sensitif dan Finansial | Accepted | 2026-11-23 | `@security-team` |
| [ADR-0007](./ADR-0007-sso-ticket-handoff.md) | Mekanisme Tiket Sekali Pakai via URL Hash Fragment untuk SSO B2C ke B2B | Accepted | 2026-11-23 | `@tech-lead` |
| [ADR-0008](./ADR-0008-permission-taxonomy-redesign.md) | Standarisasi Taksonomi Hak Akses Multi-Segmen dengan Super-Permission Domain | Accepted | 2026-11-23 | `@security-team` |

> [!NOTE] Mengapa Nama Berkas `ADR-0001` Masih Memuat `rs256`?
> Berkas `ADR-0001-rs256-access-token-hs256-refresh-token.md` sengaja mempertahankan nama historisnya sesuai aturan *immutable filename* ADR di atas agar seluruh tautan internal dan referensi audit lama tidak rusak (*zero broken links*). Meskipun nama berkasnya menyebut `rs256`, implementasi **produksi monolith saat ini 100% menggunakan `HS256` Dual-Secret** (`JWT_SECRET` untuk Access Token 15 menit dan `JWT_REFRESH_SECRET` untuk Refresh Token 30 hari + RTR), **bukan `RS256`**.
