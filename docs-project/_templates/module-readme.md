---
title: "<Nama Modul> Documentation"
module: <module-name>
doc_type: explanation
status: draft
owner: "@team-name"
last_reviewed: YYYY-MM-DD
source_of_truth:
  - src/modules/<module-name>/<module-name>.module.ts
---

# <Nama Modul> Documentation

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026
> **Subsystem**: `src/modules/<module-name>` | **Port HTTP**: `PORT=8010` (`.env.example`, fallback `8000`)
> **Base Rute**: `/api/v1/` | **Database**: PostgreSQL Dedicated DB (`<MODULE>_DATABASE_URL`)

---

## 1. Ringkasan Eksekutif

Tuliskan rangkuman 1–2 paragraf mengenai peran modul ini dalam ekosistem **Larisin Monolith**, tanggung jawab domain utamanya (*Single Responsibility*), dan batas kewenangannya (*Bounded Context*).

---

## 2. Spesifikasi Teknis Singkat

```yaml
Module Name: <module-name>
Engine: NestJS 12 (Fastify Adapter) & TypeScript 6
Database Engine: PostgreSQL 16 (Dedicated DB, Schema: public)
ORM: Prisma Client v7 (@prisma/adapter-pg)
Inter-Module Communication:
  - Synchronous: In-Process Module Contract (Dependency Injection)
  - Asynchronous: EventEmitter2 (Domain Events)
Session & Caching: Redis DB 0 (ioredis)
Standard Response: ResponseInterceptor & GlobalExceptionFilter
```

---

## 3. Panduan Jalur Membaca (Reader Pathways)

- **Junior / Backend Developer**: Mulai dari `00-overview/architecture.md` → `10-data-model/erd-and-data-dictionary.md` → `50-guides/`.
- **Frontend & Mobile Developer**: Mulai dari `30-api-reference/README.md` → katalog endpoint terkait → `60-frontend-integration/`.
- **QA & Automated Tester**: Mulai dari `20-business-flows/` → `40-security/` → `50-guides/testing.md`.
- **Tech Lead & Security**: Mulai dari `40-security/` → `90-decisions/`.

---

## 4. Struktur Dokumen

| Direktori / File | Fokus & Isi Utama | Audiens Utama |
|---|---|---|
| `00-overview/` | Arsitektur domain, diagram C4, request pipeline, glosarium | Semua tim, Onboarding |
| `10-data-model/` | Prisma ERD, kamus data per kolom, klasifikasi PII, Redis keys | Backend Dev, DBA |
| `20-business-flows/` | Alur bisnis end-to-end, sequence diagram, edge cases & concurrency | Backend, Frontend, QA |
| `30-api-reference/` | Kontrak endpoint REST, validasi DTO, cURL, error codes, contracts | Frontend, Mobile, QA |
| `40-security/` | Katalog RBAC, rate limiting, audit trail, UU PDP & runbooks | Security, SRE, Tech Lead |
| `50-guides/` | Panduan praktis siap pakai (setup, guard, testing, pitfalls) | Developer Junior/Mid |
| `60-frontend-integration/` | Kontrak UI/UX, manajemen token/state, sinkronisasi lintas tab | Frontend B2C/B2B Dev |
| `90-decisions/` | Architectural Decision Records (format MADR 4.0) | Tech Lead, Senior Dev |
| `99-history/` | Catatan ringkas audit masa lalu & histori perbaikan | Tech Lead, Auditor |
