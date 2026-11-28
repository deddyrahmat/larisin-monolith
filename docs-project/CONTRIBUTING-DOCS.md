---
title: Panduan Kontribusi Dokumentasi Teknis
module: docs-project
doc_type: how-to
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - .markdownlint.json
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/error-codes.ts
---

# Panduan Kontribusi Dokumentasi Teknis (Standar 2026)

Dokumen ini mendefinisikan standar mutu, struktur informasi, gaya bahasa, konvensi penamaan, dan daftar periksa verifikasi penulisan dokumentasi di repositori **Larisin Monolith**. Setiap software engineer (junior, mid, maupun senior) wajib mematuhi standar ini saat membuat atau memperbarui dokumentasi di `docs-project/`.

---

## 1. Kerangka Dokumentasi Diátaxis

Setiap dokumen wajib diklasifikasikan ke dalam salah satu kategori **Diátaxis** (beserta 2 kategori rekayasa khusus: `adr` dan `history`):

| Kategori (`doc_type`) | Sifat Dokumen | Pertanyaan yang Dijawab | Lokasi Standar |
|---|---|---|---|
| `explanation` | Berorientasi pemahaman konsep & arsitektur | "Mengapa sistem dirancang seperti ini dan bagaimana alurnya?" | `00-overview/`, `20-business-flows/` |
| `reference` | Berorientasi fakta & spesifikasi teknis akurat | "Apa saja endpoint, field, tipe data, key Redis, atau error code-nya?" | `10-data-model/`, `30-api-reference/`, `40-security/` |
| `how-to` | Berorientasi tugas praktis langkah demi langkah | "Bagaimana cara melakukan tugas X tanpa terjebak error?" | `50-guides/`, `60-frontend-integration/` |
| `adr` | Catatan keputusan arsitektur permanen | "Opsi apa saja yang dipertimbangkan dan mengapa opsi X dipilih?" | `90-decisions/` |
| `history` | Arsip ringkas audit, RCA, dan migrasi lampau | "Apa masalah historis yang pernah terjadi dan bagaimana diselesaikan?" | `99-history/` |

---

## 2. Struktur Metadata Wajib (YAML Front-Matter)

Setiap file markdown `.md` di dalam `docs-project/` (kecuali `docs-project/README.md` tingkat root) **WAJIB** diawali blok YAML front-matter:

```yaml
---
title: Nama Dokumen Ringkas dan Jelas
module: user-module
doc_type: reference # explanation | reference | how-to | tutorial | adr | history
status: stable      # draft | review | stable | deprecated | accepted | resolved
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
supersedes:         # Opsional: cantumkan jika menggantikan dokumen legacy di docs/
  - docs/user-module/02-business-flows.md
---
```

> **Aturan Verifikasi `source_of_truth`**: Seluruh path yang ditulis pada `source_of_truth` wajib benar-benar ada di dalam repositori `larisin-monolith/`. Jangan pernah mencantumkan path file yang fiktif atau sudah dihapus.

---

## 3. Aturan Teknis Penulisan & Gaya Bahasa

### A. Gaya Bahasa Seragam & Ramah Junior Developer

- Gunakan **Bahasa Indonesia profesional yang jelas, aktif, dan langsung pada pokoknya**, dengan mempertahankan istilah teknis industri yang lazim dalam Bahasa Inggris (*Access Token*, *Rate Limit*, *Race Condition*, *Payload*, *Idempotency*).
- Hindari asumsi *tribal knowledge*: jika suatu konsep penting bagi pemula (misalnya perbedaan `tenantId` vs `userId` atau alasan urutan pengecekan guard), jelaskan secara singkat konteks **"Mengapa"** beserta contoh konkret.
- Setiap panduan praktikal wajib menyertakan contoh kode atau perintah terminal yang **siap dijalankan** (tidak meninggalkan placeholder kosong seperti `// tulis tes di sini`).

### B. Kebersihan Heading, Format Markdown & Navigasi

- **WAJIB bebas emoji pada heading level 1, 2, dan 3 (`#`, `##`, `###`)**. Emoji pada heading merusak tautan anchor internal markdown. Emoji hanya boleh dipakai di dalam sel tabel (misalnya badge status `🟢`) atau blok teks naratif bila benar-benar membantu keterbacaan.
- **Dilarang menggunakan sintaks LaTeX** (seperti `$\rightarrow$` atau `$\leftrightarrow$`) di heading maupun teks biasa. Gunakan karakter Unicode standar (`→`, `↔`) atau kata penghubung (`ke`, `dan`).
- Nama file wajib menggunakan `kebab-case.md` (kecuali file standar `README.md`, `CHANGELOG.md`, `MIGRATION-MAP.md`, dan `ADR-XXXX-*.md`).
- Patuhi aturan `.markdownlint.json`:
  - Selalu sisipkan **1 baris kosong sebelum dan sesudah** heading (`MD022`), blok kode (`MD031`), dan daftar/list (`MD032`).
  - Selalu cantumkan bahasa pemrograman/format pada setiap fenced code block (`ts`, `json`, `bash`, `powershell`, `yaml`, `mermaid`, `text`) (`MD040`).

### C. Standardized API Response Envelopes (Aktual `ResponseInterceptor` & `GlobalExceptionFilter`)

Seluruh dokumentasi endpoint API **WAJIB** menggunakan format amplop (*envelope*) aktual yang dihasilkan oleh `src/core/interceptors/ResponseInterceptor.ts` dan `src/core/exceptions/GlobalExceptionFilter.ts`.

**Respons Sukses (`200 OK` / `201 Created`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_998822",
    "email": "budi@example.com"
  },
  "error": null,
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "timestamp": "2026-11-23T13:00:00.000Z",
    "path": "/api/v1/users/usr_998822",
    "requestId": "req-1a2b3c4d5e",
    "durationMs": 14
  }
}
```

**Respons Error (`4xx` / `5xx`):**

```json
{
  "success": false,
  "statusCode": 401,
  "message": "Email atau kata sandi tidak valid.",
  "data": null,
  "error": {
    "code": "UNAUTHORIZED",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T13:00:00.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-1a2b3c4d5e"
  }
}
```

**Catatan Penting Envelope & Kode Error:**

- Field `meta` tidak pernah `null`; minimal selalu memuat `timestamp`, `path`, dan `requestId` (ditambah `durationMs` pada respons sukses).
- Header `x-trace-id` selalu dikirim pada respons sukses dan error; `x-response-time` dikirim pada respons sukses; dan `Retry-After` otomatis dikirim pada respons `429 Too Many Requests`.
- Seluruh `error.code` yang dicantumkan di dokumentasi **WAJIB** berasal dari enum `ErrorCode` pada `src/core/exceptions/error-codes.ts`. Dilarang mengarang kode error baru yang tidak ada di kode.

### D. Diagram Deklaratif (Mermaid)

- Gunakan tipe diagram Mermaid standar: `flowchart TD`, `flowchart LR`, `sequenceDiagram`, `erDiagram`, `stateDiagram-v2`, atau `classDiagram`.
- Semua label node yang mengandung spasi, tanda kurung, atau karakter khusus wajib dibungkus tanda kutip ganda (`id["Label (Deskripsi)"]`).

### E. Transparansi Implementasi (*Implementation Notes*)

Jika saat dokumentasi ditemukan perilaku kode aktual yang belum ideal (misalnya *known limitation* atau *technical debt*), **jangan memalsukan dokumentasi** seolah-olah fitur ideal sudah ada. Dokumentasikan perilaku aktual kode secara akurat, lalu tambahkan blok peringatan eksplisit:

```markdown
> [!WARNING] Implementation Note
> Jelaskan perilaku kode aktual saat ini dan hal yang perlu diwaspadai oleh developer.
```

### F. Konvensi Kata Kunci RFC 2119

- **WAJIB (*MUST / SHALL*)**: Syarat mutlak keamanan, integritas data, atau arsitektur.
- **SEBAIKNYA (*SHOULD / RECOMMENDED*)**: Praktik terbaik yang memiliki pengecualian beralasan teknis kuat.
- **BOLEH (*MAY / OPTIONAL*)**: Opsi tambahan yang tidak memengaruhi integritas sistem.

---

## 4. Architectural Decision Records (ADR)

Keputusan arsitektural penting atau lintas modul wajib dicatat menggunakan format **MADR 4.0** di folder `90-decisions/` dengan nama berkas `ADR-XXXX-nama-keputusan.md`. Setiap ADR wajib memuat lengkap bagian berikut:

1. *Context and Problem Statement*
2. *Decision Drivers*
3. *Considered Options*
4. *Decision Outcome* (*Positive Consequences* dan *Negative Consequences*)
5. *Pros and Cons of the Options*

---

## 5. Daftar Periksa Review Dokumentasi (Definition of Done)

Sebelum menandai dokumen sebagai `status: stable`, reviewer wajib memastikan:

- [ ] Seluruh fakta teknis (endpoint, DTO, status HTTP, error code, Prisma schema, Redis key, env var, nama guard/service) telah diverifikasi terhadap kode aktual di `src/`.
- [ ] Contoh JSON sukses & error 100% sesuai amplop `ResponseInterceptor` & `GlobalExceptionFilter`.
- [ ] Tidak ada kontradiksi lintas dokumen (nama field, cookie, error code, URL, maupun nilai header).
- [ ] Kolom atau payload yang mengandung data pribadi (*PII*) telah mempertimbangkan privasi dan kepatuhan **UU PDP (UU No. 27/2022)**.
- [ ] Lolos pengecekan `.markdownlint.json`, bebas emoji pada heading, bebas broken links, dan semua path `source_of_truth` ada di disk.
