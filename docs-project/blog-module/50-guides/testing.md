---
title: "Panduan Pengujian (Testing) & Matriks QA Acceptance"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - package.json
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/service/tags.service.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/core/guards/permissions.guard.spec.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.spec.ts
  - src/core/security/api-rate-limit.guard.spec.ts
---

# Panduan Pengujian (Testing) & Matriks QA Acceptance (`blog-module`)

Dokumen ini menjelaskan status pengujian otomatis saat ini pada `blog-module`, perintah eksekusi test runner & linter di Linux/macOS serta Windows PowerShell, **2 template unit test siap jalan (Arrange-Act-Assert)** yang selaras dengan konvensi `node:test` + `tsx` di Larisin Monolith, serta **14-Case QA & Security Acceptance Matrix (`BLOG-01`..`BLOG-14`)**.

## 1. Status Cakupan Tes Saat Ini (Transparan)

> [!WARNING] Implementation Note
> **Status Aktual Unit Test (`OPS-01`):**
> Saat dokumen ini ditinjau (`2026-11-24`), terdapat **0 file `*.spec.ts`** di dalam direktori `src/modules/blog/`. Seluruh pengujian otomatis yang ada di repositori saat ini baru mencakup komponen core (`src/core/guards/permissions.guard.spec.ts`, `src/core/security/api-rate-limit.guard.spec.ts`, dan `src/core/infrastructure/file-gateway/media-upload.policy.spec.ts`).
>
> Gunakan 2 template di Bagian 3 sebagai baseline wajib sebelum melakukan refactoring atau hotfix keamanan di `blog-module`.

## 2. Perintah Eksekusi Test & Linter

Larisin Monolith menggunakan built-in **Node.js Test Runner (`node:test` + `node:assert/strict`)** yang dijalankan melalui `tsx`, serta **oxlint** untuk static analysis berbasis TypeScript (`package.json:21`).

### Bash (Linux / macOS / Git Bash)

```bash
# Jalankan seluruh unit test blog-module (setelah file *.spec.ts ditambahkan)
npx tsx --test src/modules/blog/**/*.spec.ts

# Jalankan 1 file spec spesifik
npx tsx --test src/modules/blog/service/blog.service.spec.ts

# Jalankan core security test terkait (PermissionsGuard, ApiRateLimitGuard, MediaUploadPolicy)
npx tsx --test src/core/guards/permissions.guard.spec.ts src/core/security/api-rate-limit.guard.spec.ts src/core/infrastructure/file-gateway/media-upload.policy.spec.ts

# Typecheck & Lint (oxlint --type-aware)
pnpm run typecheck
pnpm run lint
```

### Windows PowerShell

```powershell
# Jalankan unit test blog-module (gunakan npx.cmd di PowerShell)
npx.cmd tsx --test src/modules/blog/service/blog.service.spec.ts src/modules/blog/service/categories-and-tags.service.spec.ts

# Jalankan core security test terkait
npx.cmd tsx --test src/core/guards/permissions.guard.spec.ts src/core/security/api-rate-limit.guard.spec.ts src/core/infrastructure/file-gateway/media-upload.policy.spec.ts

# Typecheck & Lint (oxlint --type-aware)
pnpm run typecheck
pnpm run lint
```

## 3. Template Unit Test Siap Jalan (Arrange-Act-Assert)

### Template 1: `src/modules/blog/service/blog.service.spec.ts`

Menguji perilaku `BlogService`: komposisi filter `findAllPublic`, `slugify` pada tag, pembuatan artikel (`publishedAt` + event `article.created` / `article.published`), dan transisi status pada `update()`.

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ArticleStatus } from '@prisma/client-blog';
import { BlogService } from './blog.service.js';
import {
  BadRequestAppException,
  ConflictAppException,
} from '../../../core/exceptions/app.exception.js';

function createMockBlogPrisma() {
  const calls: Record<string, any[]> = {
    findMany: [],
    count: [],
    create: [],
    update: [],
    tagUpsert: [],
  };

  const prisma = {
    article: {
      findMany: async (args: any) => {
        calls.findMany.push(args);
        return [];
      },
      count: async (args: any) => {
        calls.count.push(args);
        return 0;
      },
      findUnique: async (_args: any) => null,
      findFirst: async (_args: any) => null,
      create: async (args: any) => {
        calls.create.push(args);
        return {
          id: 'art_test_001',
          ...args.data,
          category: { id: args.data.categoryId, name: 'Tech', slug: 'tech' },
          tags: [],
          productEmbeds: [],
          viewCount: 0,
          createdAt: new Date('2026-11-24T00:00:00Z'),
          updatedAt: new Date('2026-11-24T00:00:00Z'),
        };
      },
      update: async (args: any) => {
        calls.update.push(args);
        return {
          id: args.where.id,
          title: args.data.title ?? 'Judul Awal',
          slug: args.data.slug ?? 'judul-awal',
          excerpt: 'Ringkasan',
          content: '<p>Konten</p>',
          thumbnailUrl: 'https://cdn.larisin.com/blogs/cover.jpg',
          readingTime: 3,
          isFeatured: false,
          status: args.data.status ?? ArticleStatus.DRAFT,
          publishedAt: args.data.publishedAt ?? null,
          metaTitle: null,
          metaDesc: null,
          authorId: 'usr_admin_001',
          authorName: 'Tim Editorial Larisin',
          category: { id: 'bcat_gadget_tech', name: 'Tech', slug: 'tech' },
          tags: [],
          productEmbeds: [],
          viewCount: 0,
          createdAt: new Date('2026-11-24T00:00:00Z'),
          updatedAt: new Date('2026-11-24T01:00:00Z'),
        };
      },
    },
    blogCategory: {
      findUnique: async ({ where }: any) =>
        where.id === 'bcat_gadget_tech'
          ? { id: 'bcat_gadget_tech', name: 'Tech', slug: 'tech' }
          : null,
    },
    tag: {
      upsert: async (args: any) => {
        calls.tagUpsert.push(args);
        return { id: `tag_${args.create.slug}`, ...args.create };
      },
    },
  };

  return { prisma, calls };
}

function createMockEventEmitter() {
  const emitted: Array<{ event: string; payload: any }> = [];
  return {
    emitted,
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
      return true;
    },
  };
}

describe('BlogService Unit Tests', () => {
  it('sets status PUBLISHED and pagination metadata on findAllPublic()', async () => {
    // Arrange
    const { prisma, calls } = createMockBlogPrisma();
    const events = createMockEventEmitter();
    const service = new BlogService(prisma as any, events as any);

    // Act
    const result = await service.findAllPublic({
      page: 2,
      limit: 10,
      category: 'review-gadget-teknologi',
      tag: 'smartphone',
      isFeatured: true,
    });

    // Assert
    assert.equal(calls.findMany.length, 1);
    assert.equal(calls.findMany[0].skip, 10);
    assert.equal(calls.findMany[0].take, 10);
    assert.equal(calls.findMany[0].where.status, ArticleStatus.PUBLISHED);
    assert.equal(calls.findMany[0].where.isFeatured, true);
    assert.deepEqual(result.meta, { total: 0, page: 2, limit: 10, totalPages: 0 });
  });

  it('normalizes tag names via slugify() and emits article.created + article.published on create(PUBLISHED)', async () => {
    // Arrange
    const { prisma, calls } = createMockBlogPrisma();
    const events = createMockEventEmitter();
    const service = new BlogService(prisma as any, events as any);

    // Act
    const created = await service.create(
      {
        title: 'Review Smartphone Flagship',
        slug: 'review-smartphone-flagship',
        excerpt: 'Ringkasan singkat',
        content: '<p>Isi artikel</p>',
        thumbnailUrl: 'https://cdn.larisin.com/blogs/cover.jpg',
        categoryId: 'bcat_gadget_tech',
        status: ArticleStatus.PUBLISHED,
        tags: ['  Kopi Specialty!! ', 'Tips   Belanja'],
      },
      { userId: 'usr_admin_001', name: 'Tim Editorial Larisin' },
    );

    // Assert
    assert.equal(calls.tagUpsert.length, 2);
    assert.equal(calls.tagUpsert[0].where.slug, 'kopi-specialty');
    assert.equal(calls.tagUpsert[1].where.slug, 'tips-belanja');
    assert.ok(created.publishedAt instanceof Date);
    assert.deepEqual(
      events.emitted.map((e) => e.event),
      ['article.created', 'article.published'],
    );
  });

  it('throws ConflictAppException (409) when creating duplicate slug', async () => {
    // Arrange
    const { prisma } = createMockBlogPrisma();
    prisma.article.findUnique = async () => ({ id: 'existing' }) as any;
    const service = new BlogService(prisma as any, createMockEventEmitter() as any);

    // Act & Assert
    await assert.rejects(
      () =>
        service.create(
          {
            title: 'Duplikat',
            slug: 'slug-sudah-ada',
            excerpt: 'Excerpt',
            content: 'Content',
            thumbnailUrl: 'https://cdn.larisin.com/cover.jpg',
            categoryId: 'bcat_gadget_tech',
          },
          { userId: 'usr_admin_001', name: 'Tim Editorial Larisin' },
        ),
      ConflictAppException,
    );
  });

  it('throws BadRequestAppException (400) when categoryId does not exist', async () => {
    // Arrange
    const { prisma } = createMockBlogPrisma();
    const service = new BlogService(prisma as any, createMockEventEmitter() as any);

    // Act & Assert
    await assert.rejects(
      () =>
        service.create(
          {
            title: 'Kategori Invalid',
            slug: 'kategori-invalid',
            excerpt: 'Excerpt',
            content: 'Content',
            thumbnailUrl: 'https://cdn.larisin.com/cover.jpg',
            categoryId: 'bcat_tidak_ada',
          },
          { userId: 'usr_admin_001', name: 'Tim Editorial Larisin' },
        ),
      BadRequestAppException,
    );
  });

  it('sets publishedAt on DRAFT -> PUBLISHED update and emits article.updated', async () => {
    // Arrange
    const { prisma, calls } = createMockBlogPrisma();
    prisma.article.findUnique = async () =>
      ({
        id: 'art_draft_1',
        slug: 'artikel-draft',
        status: ArticleStatus.DRAFT,
        tags: [],
      }) as any;
    const events = createMockEventEmitter();
    const service = new BlogService(prisma as any, events as any);

    // Act
    await service.update('art_draft_1', { status: ArticleStatus.PUBLISHED });

    // Assert
    assert.ok(calls.update[0].data.publishedAt instanceof Date);
    assert.equal(events.emitted[0].event, 'article.updated');
    // Catatan (BUG-03): Setelah hotfix BUG-03 diterapkan, ubah assert berikut untuk memverifikasi
    // bahwa 'article.published' juga dipancarkan saat transisi DRAFT -> PUBLISHED.
  });
});
```

### Template 2: `src/modules/blog/service/categories-and-tags.service.spec.ts`

Menguji guard duplikasi `409 CONFLICT` pada `CategoriesService` (`create` & `update`) serta pengurutan popularitas dan pemetaan `articleCount` pada `TagsService`.

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CategoriesService } from './categories.service.js';
import { TagsService } from './tags.service.js';
import {
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';

describe('CategoriesService & TagsService Unit Tests', () => {
  it('CategoriesService.create() throws ConflictAppException (409) when name or slug exists', async () => {
    // Arrange
    const prisma = {
      blogCategory: {
        findFirst: async () => ({ id: 'bcat_1', name: 'Review', slug: 'review' }),
        create: async () => {
          throw new Error('should not be called');
        },
      },
    };
    const service = new CategoriesService(prisma as any);

    // Act & Assert
    await assert.rejects(
      () => service.create({ name: 'Review', slug: 'review' }),
      ConflictAppException,
    );
  });

  it('CategoriesService.update() throws ConflictAppException (409) when colliding with another category', async () => {
    // Arrange
    const prisma = {
      blogCategory: {
        findUnique: async ({ where }: any) =>
          where.id === 'bcat_1' ? { id: 'bcat_1', name: 'Tips', slug: 'tips' } : null,
        findFirst: async () => ({ id: 'bcat_2', name: 'Review', slug: 'review' }),
        update: async () => {
          throw new Error('should not be called');
        },
      },
    };
    const service = new CategoriesService(prisma as any);

    // Act & Assert
    await assert.rejects(
      () => service.update('bcat_1', { slug: 'review' }),
      ConflictAppException,
    );
  });

  it('CategoriesService.findOne() throws NotFoundAppException (404) when missing', async () => {
    // Arrange
    const prisma = {
      blogCategory: {
        findUnique: async () => null,
      },
    };
    const service = new CategoriesService(prisma as any);

    // Act & Assert
    await assert.rejects(() => service.findOne('bcat_missing'), NotFoundAppException);
  });

  it('TagsService.findPopular() orders by articles._count desc and maps articleCount', async () => {
    // Arrange
    let capturedArgs: any = null;
    const prisma = {
      tag: {
        findMany: async (args: any) => {
          capturedArgs = args;
          return [
            { id: 'btag_tips', name: 'Tips Belanja', slug: 'tips-belanja', _count: { articles: 12 } },
            { id: 'btag_gadget', name: 'Gadget', slug: 'gadget', _count: { articles: 5 } },
          ];
        },
      },
    };
    const service = new TagsService(prisma as any);

    // Act
    const result = await service.findPopular(5);

    // Assert
    assert.equal(capturedArgs.take, 5);
    assert.deepEqual(capturedArgs.orderBy, { articles: { _count: 'desc' } });
    assert.deepEqual(result, [
      { id: 'btag_tips', name: 'Tips Belanja', slug: 'tips-belanja', articleCount: 12 },
      { id: 'btag_gadget', name: 'Gadget', slug: 'gadget', articleCount: 5 },
    ]);
  });
});
```

## 4. Matriks QA & Security Acceptance (14 Kasus Uji: `BLOG-01`..`BLOG-14`)

Gunakan matriks berikut sebagai *Release Gate* sebelum deployment `blog-module` ke Staging maupun Production.

| Test ID | Kategori | Skenario Uji | Ekspektasi Hasil (Target Setelah Hardening) | Status Aktual Kode |
| :--- | :--- | :--- | :--- | :--- |
| `BLOG-01` | Public Discovery | `GET /api/v1/blog/articles?page=1&limit=10` | HTTP `200`, hanya mengembalikan artikel berstatus `PUBLISHED`, `meta` berisi `{ total, page, limit, totalPages, timestamp, path, requestId, durationMs }`. | Lulus |
| `BLOG-02` | Public Filter | `GET /api/v1/blog/articles?category=kuliner-kopi-nusantara&search=arabika` | HTTP `200`, hanya artikel yang memenuhi **keduanya** (`category AND search`). | **Gagal (`BUG-01`)** — perlu Resep 2 |
| `BLOG-03` | Visibility Guard | `GET /api/v1/blog/articles/:draftSlug` | HTTP `404 NOT_FOUND` (artikel `DRAFT` dan `ARCHIVED` tidak boleh tampil di endpoint publik). | Lulus |
| `BLOG-04` | View Telemetry | `PATCH /api/v1/blog/articles/:slug/views` (berulang dari IP sama) | HTTP `200`, `viewCount` naik +1 per window dedup; event `article.viewed` dipancarkan. | Parsial (`SEC-06` tanpa dedup) |
| `BLOG-05` | RBAC AuthN | `GET /api/v1/admin/blog/articles` tanpa token / token expired | HTTP `401 UNAUTHORIZED` atau `401 INVALID_TOKEN`. | Lulus |
| `BLOG-06` | RBAC Portal Segregation | `POST /api/v1/admin/blog/articles` memakai token `Vendor Owner` atau `Customer` | HTTP `403 INSUFFICIENT_PERMISSION` dengan `error.details.required`. | Lulus |
| `BLOG-07` | RBAC Media (P0) | `POST /api/v1/blogs/art_001/media/cover`, `/inline`, dan `/admin/blog/upload` tanpa token | HTTP `401 UNAUTHORIZED` (wajib ditolak sebelum menyentuh File Gateway). | **Gagal (`SEC-01` P0)** — perlu Resep 1 |
| `BLOG-08` | Upload Security (P0) | Upload file `.svg` berisi `<script>` atau PNG palsu dengan `Content-Type: image/jpeg` | HTTP `400 MEDIA_TYPE_NOT_ALLOWED` (ditolak magic bytes); file > 5 MB → `413 MEDIA_TOO_LARGE`. | **Gagal (`SEC-03` P0)** — perlu Resep 1 |
| `BLOG-09` | Path Traversal (P0) | `POST /api/v1/blogs/..%2F..%2Fvendors/media/cover` | HTTP `400 BAD_REQUEST` ditolak regex whitelist `:blogId`. | **Gagal (`SEC-04` P0)** — perlu Resep 1 |
| `BLOG-10` | Stored XSS (P0) | `POST /api/v1/admin/blog/articles` dengan `<script>alert(1)</script>` di `content` & `javascript:alert(1)` di `thumbnailUrl` | Tag `<script>` dihapus oleh sanitizer; `thumbnailUrl` ditolak `400 VALIDATION_ERROR`. | **Gagal (`SEC-02` P0)** — perlu Resep 3 & 4 |
| `BLOG-11` | UU PDP PII (P1) | Buat artikel sebagai `admin@larisin.com`, lalu cek `authorName` di `GET /api/v1/blog/articles/:slug` | `authorName` berisi nama tampilan (bukan `admin@larisin.com` / tidak mengandung `@`). | **Gagal (`PRI-01` P1)** — perlu Resep 3 |
| `BLOG-12` | Query Validation (P1) | `GET /api/v1/admin/blog/articles?status=INVALID_ENUM` | HTTP `400 VALIDATION_ERROR` (bukan `500 INTERNAL_SERVER_ERROR`). | **Gagal (`BUG-02` P1)** — perlu Resep 4 |
| `BLOG-13` | DoS Protection (P1) | `GET /api/v1/blog/articles?limit=999999&page=-1` | Di-clamp ke `page=1, limit=50`, respons cepat tanpa `@db.Text content` penuh. | **Gagal (`DOS-01` P1)** — perlu Resep 2 |
| `BLOG-14` | Taxonomy & Lifecycle (P2) | Buat kategori duplikat slug → `409 CONFLICT`; ubah artikel `PUBLISHED` → `ARCHIVED` lalu cek `publishedAt` & cek `GET /blog/tags` | Kategori duplikat → `409`; `publishedAt` tidak di-reset `null`; tag `DRAFT` tidak dihitung di publik. | Parsial (`BUG-03`, `BUG-04`) |

## Referensi Terkait

- [Setup Lokal & Smoke Test](./local-setup-and-configuration.md)
- [Panduan Memproteksi Endpoint Blog](./protecting-a-blog-endpoint.md)
- [12 Kesalahan Fatal yang Harus Dihindari](./common-pitfalls.md)
- [Kontrol Keamanan & Backlog Audit P0–P3](../40-security/security-controls.md)
- [Kode Error & Event Domain](../30-api-reference/error-codes-and-events.md)
