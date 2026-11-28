---
title: Architectural Decision Records (ADR) — Platform Core
module: platform-core
doc_type: adr-index
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/database/database-pool.helper.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
---

# Architectural Decision Records (ADR) — Platform Core

Direktori ini mencatat keputusan-keputusan arsitektur tingkat platform (*Architectural Decision Records*) pada **Larisin Modular Monolith**. Seluruh dokumen mengikuti standar **MADR 4.0** (*Markdown Any Decision Records*) agar konteks teknis, opsi yang dipertimbangkan, serta kompromi (*trade-offs*) terdokumentasi secara transparan bagi generasi developer berikutnya.

---

## Siklus Hidup ADR (Lifecycle Workflow)

Setiap keputusan arsitektur melewati alur status berikut agar jejak evolusi sistem tetap dapat diaudit tanpa menghapus sejarah keputusan sebelumnya:

```mermaid
flowchart LR
    Proposed["proposed<br/>(Draft RFC / Review Tim)"] --> Accepted["accepted<br/>(Berlaku di Produksi)"]
    Proposed --> Rejected["rejected<br/>(Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated<br/>(Tidak Direkomendasikan)"]
    Accepted --> Superseded["superseded<br/>(Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Nama Berkas Bersifat Immutable**: Jangan menghapus atau mengganti nama berkas ADR lama. Jika keputusan berubah secara fundamental (misalnya ekstraksi modul berbeban tinggi menjadi layanan terpisah atau penambahan Redis Cluster), buat ADR baru dengan nomor urut berikutnya (`ADR-0003-...`) lalu ubah status ADR lama menjadi `superseded`.
2. **Format Wajib MADR 4.0**: Setiap ADR harus memuat *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (mencakup konsekuensi **positif**, konsekuensi **negatif** / utang teknis nyata, dan *revisit triggers*), serta *Pros and Cons of the Options*.
3. **Terverifikasi Kode (`source_of_truth`)**: Setiap ADR wajib menautkan berkas kode sumber aktual di `larisin-monolith/` yang merealisasikan keputusan tersebut.

---

## Indeks Keputusan Arsitektur Platform Core

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
| :--- | :--- | :---: | :---: | :--- |
| [ADR-0001](./ADR-0001-modular-monolith-asymmetric-db-pooling.md) | Konsolidasi Modular Monolith dengan 9 Database PostgreSQL Terisolasi dan Asymmetric `pg.Pool` Tuning | Accepted | 2026-11-28 | `@platform-eng` |
| [ADR-0002](./ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md) | Pertahanan Rate Limiting 3 Lapis (`ApiRateLimitGuard`) dan Pemisahan Unggah Media ke External File Gateway | Accepted | 2026-11-28 | `@platform-eng` |

---

## Dokumen Terkait

- [Arsitektur Platform Core](../00-overview/architecture.md)
- [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md)
- [Rate Limiting & Cyber Defense](../40-security/rate-limiting-and-cyber-defense.md)
- [History & Audit Records](../99-history/README.md)
