---
title: "Indeks Architecture Decision Records (ADR) — Review Module"
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/service/comment.service.ts
  - src/prisma/review/schema.prisma
---

# Indeks Architecture Decision Records (ADR) — Review Module

Direktori ini menyimpan seluruh keputusan arsitektur permanen (*Architecture Decision Records*) untuk `review-module` menggunakan format **MADR 4.0**. Setiap ADR mencatat konteks permasalahan, alternatif yang dipertimbangkan, keputusan terpilih, konsekuensi positif/negatif, serta kondisi pemicu (*revisit trigger*) untuk peninjauan ulang di masa depan.

---

## Daftar Keputusan Arsitektur

| ID | Judul Keputusan | Status | Ringkasan Inti |
| --- | --- | --- | --- |
| [ADR-0001](./ADR-0001-verified-purchase-eligibility-and-self-healing.md) | Verified Purchase Eligibility & Authoritative Self-Healing | `accepted` | Hak ulasan terikat ketat ke `ReviewEligibility` dari `suborder.completed` (`emitAsync`) ditambah *zero-trust self-healing* via `ORDER_CONTRACT`. |
| [ADR-0002](./ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md) | Pemisahan Arithmetic Mean (Tampilan) vs Bayesian Score (Ranking) | `accepted` | Memisahkan `averageRating` untuk tampilan UI dari `bayesianScore` (`C=10, m=4.2`) untuk sorting/ranking katalog produk. |
| [ADR-0003](./ADR-0003-anti-auto-five-star-and-no-user-self-delete.md) | Kebijakan Anti Auto-5-Star & Larangan Self-Delete oleh Pembeli | `accepted` | Pesanan tak diulas tidak pernah otomatis diberi 5★; pembeli tidak boleh menghapus ulasan sendiri guna mencegah koersi penjual. |
| [ADR-0004](./ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md) | Jendela Edit 30 Hari, Kuota 1× Edit & Kebijakan Media Terbuka | `accepted` | Menyeragamkan edit window 30 hari sejak ulasan dibuat dengan kuota 1× edit serta membuka pengeditan foto/video demi privasi UU PDP & UX. |
| [ADR-0005](./ADR-0005-review-first-multipart-video-and-file-gateway.md) | Review-First Media Upload, Multipart Video & Monolith `/part` Proxy | `accepted` | Foto dan video diunggah setelah `reviewId` tercipta melalui `FileUploaderService` + File Gateway dengan fallback proxy `/part` untuk mengatasi CORS `ETag`. |
| [ADR-0006](./ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md) | REST + In-Process `EventEmitter2` & Penghapusan Redis Cache Lokal | `accepted` | Memilih REST + Prisma + `EventEmitter2` di dalam Modular Monolith dibandingkan GraphQL, Kafka broker, atau Redis cache lokal yang kompleks. |
| [ADR-0007](./ADR-0007-one-level-comment-threading-and-soft-delete.md) | Thread Komentar Maksimal 1 Level & Soft-Delete Audit Trail | `accepted` | Membatasi balasan komentar hingga 1 level bersarang (`parentId`) serta mempertahankan riwayat diskusi via `isDeleted = true`. |

---

## Panduan Menambah ADR Baru

1. Salin templat baku dari `docs-project/_templates/adr.md`.
2. Gunakan penomoran urut berikutnya (`ADR-0008-<slug-kebab-case>.md`).
3. Pastikan seluruh jalur pada `source_of_truth` menunjuk ke file nyata di repositori dan tambahkan baris baru pada tabel indeks di atas.
4. Tautkan ADR terkait pada dokumen hidup di [Arsitektur Modul](../00-overview/architecture.md) atau alur bisnis terkait di `../20-business-flows/`.
