---
title: "Record Histori: Baseline Audit Keamanan & Query Blog Module (2026-11-24)"
module: blog-module
doc_type: history
status: open
owner: "@team-blog"
incident_date: 2026-11-24
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/guards/permissions.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/main.ts
---

# Record Histori: Baseline Audit Keamanan & Query Blog Module (2026-11-24)

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Audit Forensik**: `2026-11-24`
- **Status**: Terbuka (*Open*) — seluruh temuan di bawah ini diverifikasi langsung terhadap kode produksi aktual di `larisin-monolith/src/modules/blog/` dan menunggu eksekusi patch remediasi.
- **Ringkasan**: Audit kode menyeluruh pada `blog-module` menemukan **4 temuan P0 (Kritis)** terkait upload media tanpa autentikasi, *Path Traversal*, upload SVG/50MB, dan *Stored XSS*; **2 temuan P1 (Tinggi)** terkait bug query `OR` pada `findAllPublic` dan kebocoran email PII admin pada kolom publik `authorName`; serta **6 temuan P2–P3 (Menengah/Rendah)** terkait konsistensi event, validasi DTO, dan manajemen aset yatim (*orphan files*).

---

## 2. Matriks Temuan Audit Forensik (P0–P3)

| ID | Severitas | Kategori | Lokasi File & Baris | Ringkasan Temuan |
| --- | --- | --- | --- | --- |
| **AUD-BLOG-01** | **P0** | Broken Access Control | `src/modules/blog/controller/blog-media.controller.ts` (L4–35) | Seluruh 3 endpoint upload (`POST /blogs/:blogId/media/cover`, `/inline`, `/admin/blog/upload`) **tanpa** `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan **tanpa** `MediaUploadRateLimiter`. Siapa pun di internet dapat mengunggah file ke MinIO menggunakan token `BLOG_FILE_GATEWAY_TOKEN`. |
| **AUD-BLOG-02** | **P0** | Unrestricted File Upload & Stored XSS via SVG | `src/modules/blog/controller/blog-media.controller.ts` (L11, L21, L30) & `src/core/infrastructure/file-gateway/file-uploader.service.ts` (L160–210) | Memanggil `uploadImageFromRequest()` tanpa `allowedMimeTypes` dan tanpa `maxFileSizeBytes`. Hanya mengecek `data.mimetype.startsWith('image/')` tanpa `verifyFileMagicBytes()`, sehingga menerima `image/svg+xml` (berisi `<script>`) dan payload hingga batas global Fastify `50MB` (`src/main.ts` L28). |
| **AUD-BLOG-03** | **P0** | Path Traversal (`target_folder`) | `src/modules/blog/controller/blog-media.controller.ts` (L10–13, L20–23) | Parameter `:blogId` disisipkan langsung ke `blogs/${safeBlogId}/cover` dan `blogs/${safeBlogId}/inline` tanpa sanitasi regex (`^[a-zA-Z0-9_-]+$`), memungkinkan penyisipan segmen traversal seperti `..` atau `%2F` pada `target_folder` File Gateway. |
| **AUD-BLOG-04** | **P0** | Stored XSS pada `article.content` | `src/modules/blog/dto/create-article.dto.ts` (L8), `update-article.dto.ts` (L8), `service/blog.service.ts` (L105, L119) | Kolom `content` (HTML/Markdown) disimpan mentah tanpa sanitasi HTML server-side (seperti `sanitize-html` / `DOMPurify`). Jika akun editorial terkompromi, skrip berbahaya dapat dieksekusi di browser pengunjung B2C Storefront/Blog. |
| **AUD-BLOG-05** | **P1** | Logic Bug Query Filter Publik | `src/modules/blog/service/blog.service.ts` (L27–29) | Pada `findAllPublic()`, filter `category` dan `search` digabungkan ke satu array `whereClause.OR` (bukan `AND: [{ OR: categoryOr }, { OR: searchOr }]` seperti di `findAllAdmin()` L65–80). Pencarian dengan filter kategori mengembalikan gabungan union yang salah. |
| **AUD-BLOG-06** | **P1** | Kebocoran PII Email Admin | `src/modules/blog/controller/blog.controller.ts` (L49–53) & `src/modules/auth/session/auth-claims.service.ts` (L7–13) | `BlogController.create()` mengisi `authorName` dari `req.user?.name \|\| req.user?.username \|\| req.user?.email`. Karena `SessionClaims` JWT hanya membawa `sub`, `email`, `primaryRole`, `global_permissions`, dan `tenant_permissions`, `authorName` selalu jatuh ke alamat **email admin** dan terekspos pada API publik. |
| **AUD-BLOG-07** | **P2** | Event Lifecycle Gap & `publishedAt` Reset | `src/modules/blog/service/blog.service.ts` (L118–120) | 1) `update()` tidak memancarkan `article.published` saat transisi `DRAFT → PUBLISHED` (hanya `article.updated`). 2) Transisi `PUBLISHED → ARCHIVED` mereset `publishedAt` ke `null`, menghilangkan tanggal terbit historis bila diaktifkan kembali. |
| **AUD-BLOG-08** | **P2** | Kurangnya Validasi DTO | `src/modules/blog/dto/create-article.dto.ts` & `update-article.dto.ts` | Tidak ada validasi `@IsSafeStorageUrl()` pada `thumbnailUrl`, tidak ada regex slug `^[a-z0-9-]+$`, tidak ada `@Min(1)` pada `readingTime`, tidak ada `@MaxLength` pada `metaTitle`/`metaDesc`, dan tidak ada deduplikasi atau validasi `productEmbeds[]`. |
| **AUD-BLOG-09** | **P2** | View Count Abuse / Inflasi | `src/modules/blog/controller/blog.controller.ts` (L17) & `service/blog.service.ts` (L52–58) | `PATCH /api/v1/blog/articles/:slug/views` hanya dilindungi global `ApiRateLimitGuard` tier `mutation` (`90 req/menit/IP`) tanpa deduplikasi per IP/artikel di Redis, sehingga satu klien dapat menggembungkan `viewCount` dengan mudah dan memicu write contention pada pool `DB_POOL_MAX_BLOG=2`. |
| **AUD-BLOG-10** | **P3** | Orphan Media Files di MinIO | `src/modules/blog/service/blog.service.ts` (L124–130) | Hard delete artikel (`prisma.article.delete`) tidak menghapus `thumbnailUrl` maupun gambar inline di File Gateway MinIO. |
| **AUD-BLOG-11** | **P3** | Zero Consumer untuk Event Blog | `src/modules/blog/service/blog.service.ts` (L56, L106–107, L120, L128) | Kelima event `EventEmitter2` (`article.created`, `article.published`, `article.updated`, `article.deleted`, `article.viewed`) belum memiliki satu pun `@OnEvent(...)` listener aktif di seluruh `src/`. |
| **AUD-BLOG-12** | **P3** | Fallback `tenantPermissions` pada `PermissionsGuard` | `src/core/guards/permissions.guard.ts` (L108–110) | Ketika `isTenantSpecific` tidak diset, guard tetap memeriksa `Object.values(tenantPermissions)` sebagai fallback. Aman selama permission `blog:*` tidak pernah di-assign ke role tenant, namun memerlukan pengawasan tata kelola role yang disiplin. |

---

## 3. Rencana Remediasi Terukur (Backlog Prioritas)

### Sprint Prioritas 1 — Patch Kritis (P0)

1. **Proteksi `BlogMediaController` (AUD-BLOG-01, 02, 03)**:
   - Tambahkan `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'blog:create' }, { action: 'blog:update' }, { action: 'blog:manage' })` pada kelas `BlogMediaController`.
   - Ganti `uploadImageFromRequest()` dengan `uploadWithPolicy()` menggunakan allowlist ketat `['image/jpeg', 'image/png', 'image/webp']` (tolak `image/svg+xml`), batas `maxFileSizeBytes: 5 * 1024 * 1024`, dan `maxDimensionPx: 4096`.
   - Terapkan `MediaUploadRateLimiter` (`15 req/menit/user`) seperti standar `MediaModule`.
   - Validasi `:blogId` dengan regex ketat `/^[a-zA-Z0-9_-]{1,64}$/` sebelum menyusun `target_folder` (tolak dengan `400 BAD_REQUEST` jika tidak cocok).
2. **Sanitasi HTML Server-Side (AUD-BLOG-04)**:
   - Tambahkan sanitasi HTML pada `BlogService.create()` dan `update()` (whitelist tag aman tipografi + `<img src>` berprotokol `https://` / relative path aman; buang `<script>`, `<iframe>`, `<object>`, `on*`, `javascript:`).

### Sprint Prioritas 2 — Perbaikan Fungsional & Privasi (P1)

3. **Perbaiki Query `findAllPublic` (AUD-BLOG-05)**:
   - Terapkan pola `AND` identik dengan `findAllAdmin()` pada `src/modules/blog/service/blog.service.ts`:

```typescript
const andConditions: any[] = [];
if (filters.category) {
  andConditions.push({
    OR: [{ categoryId: filters.category }, { category: { slug: filters.category } }],
  });
}
if (filters.search) {
  andConditions.push({
    OR: [
      { title: { contains: filters.search, mode: 'insensitive' } },
      { excerpt: { contains: filters.search, mode: 'insensitive' } },
      { content: { contains: filters.search, mode: 'insensitive' } },
    ],
  });
}
if (andConditions.length > 0) {
  whereClause.AND = andConditions;
}
```

4. **Hilangkan Kebocoran Email di `authorName` (AUD-BLOG-06)**:
   - Sertakan `displayName` di `SessionClaims` atau ambil `user.name` via `UserContract` saat `BlogController.create()`, lalu gunakan fallback netral `'Admin Editorial'` (dilarang keras menjadikan `req.user.email` sebagai fallback `authorName`). Jalankan migrasi data satu kali untuk membersihkan baris `articles.authorName` lama yang mengandung `@`.

### Sprint Prioritas 3 — Hardening & Observability (P2–P3)

5. **Emit `article.published` di `update()` & Pertahankan `publishedAt` saat `ARCHIVED` (AUD-BLOG-07)**:
   - Pancarkan `article.published` ketika `article.status !== 'PUBLISHED' && updated.status === 'PUBLISHED'`.
   - Pertahankan `publishedAt` eksisting saat transisi ke `ARCHIVED` (reset hanya jika kembali ke `DRAFT` bila memang diinginkan editorial).
6. **Perketat Validasi DTO (AUD-BLOG-08)**:
   - Terapkan `@IsSafeStorageUrl()` (dengan ekstensi domain terpercaya bila diperlukan), `@Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` pada `slug`, `@Min(1)` pada `readingTime`, `@ArrayUnique()` pada `productEmbeds`, dan batas panjang pada `metaTitle`/`metaDesc`.
7. **Deduplikasi View Count & Orphan Media Cleanup (AUD-BLOG-09, 10, 11)**:
   - Pertimbangkan deduplikasi `incrementViews` per IP/slug ber-TTL pendek (mis. 5–15 menit di Redis) serta listener `@OnEvent('article.*')` untuk audit log, revalidasi ISR otomatis, dan penjadwalan pembersihan media yatim.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Kontrol Keamanan & Hardening: [Security Controls](../40-security/security-controls.md) · [Data Privacy & Operations](../40-security/data-privacy-and-operations.md)
- Panduan Implementasi Guard: [Protecting a Blog Endpoint](../50-guides/protecting-a-blog-endpoint.md)
- Jebakan Umum & Mitigasi Frontend: [Common Pitfalls](../50-guides/common-pitfalls.md) · [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) · [B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
- Keputusan Arsitektur Terkait: [ADR-0001](../90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md) · [ADR-0003](../90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md) · [ADR-0005](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md)
