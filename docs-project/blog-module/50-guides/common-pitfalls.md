---
title: "12 Kesalahan Fatal Engineering Blog & CMS (Common Pitfalls)"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/tags.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/prisma/blog/schema.prisma
---

# 12 Kesalahan Fatal Engineering Blog & CMS (`blog-module`)

Daftar ini merangkum **12 jebakan nyata (*real-world pitfalls*)** yang ditemukan pada implementasi `blog-module` maupun integrasi frontend CMS & SEO. Setiap poin menyajikan perbandingan konkret **SALAH (Bad)** versus **BENAR (Good)** agar engineer baru tidak mengulang bug produksi yang sama.

## 1. Membiarkan `BlogMediaController` Tanpa Auth & RBAC Guards (`SEC-01` — P0)

Menempatkan prefix `/admin/blog/upload` pada path route **tidak otomatis** memproteksi endpoint di NestJS. Tanpa `@UseGuards(JwtAuthGuard, PermissionsGuard)`, siapa pun di internet bisa mengunggah file langsung ke File Gateway.

```typescript
// SALAH (Bad) — Kode aktual di blog-media.controller.ts:4-34
@Controller()
export class BlogMediaController {
  @Post('admin/blog/upload')
  async uploadGeneric(@Req() req: any) {
    return this.uploaderService.uploadImageFromRequest(req, 'blogs/uploads');
  }
}

// BENAR (Good) — Proteksi di level class controller + izin eksplisit
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(
  { action: 'blog:create' },
  { action: 'blog:update' },
  { action: 'blog:manage' },
)
export class BlogMediaController {
  @Post('admin/blog/upload')
  async uploadGeneric(@Req() req: AuthenticatedRequest) {
    await this.uploadRateLimiter.enforce(req.user.userId);
    return this.uploaderService.uploadWithPolicy(req, 'blogs/uploads', BLOG_IMAGE_POLICY);
  }
}
```

## 2. Menyimpan HTML `content` Mentah & `thumbnailUrl` Tanpa Validasi Skema (`SEC-02` — P0)

Percaya penuh pada output editor WYSIWYG (TipTap) di client membuat API rentan terhadap *Stored XSS* (penyerang dapat mengirim request langsung via cURL/Postman melewati editor frontend).

```typescript
// SALAH (Bad) — Menerima string mentah tanpa sanitasi & tanpa cek protokol URL
export class CreateArticleDto {
  @IsString() @IsNotEmpty() content!: string;      // Lolos: <img src=x onerror=alert(1)>
  @IsString() @IsNotEmpty() thumbnailUrl!: string; // Lolos: javascript:alert(document.cookie)
}

// BENAR (Good) — Validasi URL storage di DTO + sanitasi HTML di Service
export class CreateArticleDto {
  @IsString() @IsNotEmpty() @MaxLength(100_000) content!: string;
  @IsString() @IsNotEmpty() @IsSafeStorageUrl() thumbnailUrl!: string;
}
// Di BlogService.create() & update():
const safeContent = sanitizeArticleHtml(dto.content);
```

## 3. Menggabungkan Filter `category` dan `search` ke `whereClause.OR` yang Sama (`BUG-01` — P1)

Di `BlogService.findAllPublic()` (`blog.service.ts:27,29`), menyebarkan `...(whereClause.OR || [])` ke dalam `whereClause.OR` mengubah makna filter menjadi *union* (OR), sehingga pencarian dalam satu kategori justru menampilkan artikel dari kategori lain.

```typescript
// SALAH (Bad) — category OR search (mengabaikan filter kategori saat search diisi)
if (filters.category) whereClause.OR = [{ categoryId: filters.category }, { category: { slug: filters.category } }];
if (filters.search) whereClause.OR = [...(whereClause.OR || []), { title: { contains: filters.search, mode: 'insensitive' } }];

// BENAR (Good) — Pisahkan setiap grup OR ke dalam whereClause.AND
const andConditions: any[] = [];
if (filters.category) {
  andConditions.push({ OR: [{ categoryId: filters.category }, { category: { slug: filters.category } }] });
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
if (andConditions.length > 0) whereClause.AND = andConditions;
```

## 4. Membocorkan Email Admin Internal ke Kolom Publik `articles.authorName` (`PRI-01` — P1)

Karena `AuthClaimsService` (`auth-claims.service.ts:172-178`) tidak memasukkan `name`/`username` ke dalam JWT Access Token, fallback ke `req.user?.email` pasti menuliskan email login admin ke tabel publik `articles`.

```typescript
// SALAH (Bad) — req.user.name selalu undefined, sehingga selalu menyimpan email admin!
const authorName =
  req.user?.name || req.user?.username || req.user?.email || 'Admin Editorial';

// BENAR (Good) — Ambil nama publik lewat USER_CONTRACT & jangan pernah fallback ke email
const profile = await this.userContract?.getUser(userId).catch(() => null);
const authorName =
  profile?.name && !profile.name.includes('@')
    ? profile.name.trim()
    : 'Tim Editorial Larisin';
```

## 5. Memakai `uploadImageFromRequest()` Legacy & Menginterpolasi `:blogId` Mentah (`SEC-03`, `SEC-04` — P0)

`uploadImageFromRequest()` hanya mengecek header `mimetype.startsWith('image/')` (lolos `image/svg+xml` berbahaya), tanpa inspeksi magic bytes, dan `:blogId` tidak divalidasi dari urutan `../`.

```typescript
// SALAH (Bad) — Rentan SVG XSS, 50 MB DoS, dan Path Traversal (../)
const safeBlogId = blogId || 'temp';
return this.uploaderService.uploadImageFromRequest(req, `blogs/${safeBlogId}/cover`);

// BENAR (Good) — Regex whitelist :blogId + uploadWithPolicy() (magic bytes + 5MB + 4096px)
if (!/^[a-zA-Z0-9_-]{1,64}$/.test(blogId)) {
  throw new BadRequestAppException('blogId tidak valid', ErrorCode.BAD_REQUEST);
}
return this.uploaderService.uploadWithPolicy(req, `blogs/${blogId}/cover`, BLOG_IMAGE_POLICY);
```

## 6. Menerima `@Query('status') status?: any` Tanpa `ParseEnumPipe` (`BUG-02` — P1)

Tanpa validasi enum di controller, nilai query `?status=PUBLISH` (typo) diteruskan mentah ke Prisma `whereClause.status` dan menyebabkan crash HTTP `500 INTERNAL_SERVER_ERROR`.

```typescript
// SALAH (Bad) — Memicu PrismaClientValidationError (HTTP 500)
@Get('admin/blog/articles')
findAllAdmin(@Query('status') status?: any) { ... }

// BENAR (Good) — Menolak input tidak sah secara bersih dengan HTTP 400
@Get('admin/blog/articles')
findAllAdmin(
  @Query('status', new ParseEnumPipe(ArticleStatus, { optional: true }))
  status?: ArticleStatus,
) { ... }
```

## 7. Membiarkan `limit` Tanpa Batas & Mengambil `@db.Text content` pada Daftar Artikel (`DOS-01` — P1)

Mengambil kolom `content` (yang dapat mencapai puluhan KB HTML per artikel) untuk ratusan baris sekaligus pada pool kecil `DB_POOL_MAX_BLOG=2` dapat memicu lonjakan memori dan timeout koneksi.

```typescript
// SALAH (Bad) — ?limit=999999 menarik seluruh DB lengkap dengan @db.Text content
const limit = filters.limit || 10;
await this.prisma.article.findMany({ take: limit, include: { category: true, tags: ... } });

// BENAR (Good) — Clamp page/limit + gunakan select tanpa kolom content untuk endpoint list
const page = Math.max(1, filters.page || 1);
const limit = Math.min(50, Math.max(1, filters.limit || 10));
await this.prisma.article.findMany({
  skip: (page - 1) * limit,
  take: limit,
  select: { id: true, title: true, slug: true, excerpt: true, thumbnailUrl: true /* tanpa content */ },
});
```

## 8. Loop `for...of` Upsert Tag Tanpa Deduplikasi Slug (`PERF-01` — P2)

Jika admin mengirim `tags: ["Gadget", "gadget!"]`, `slugify()` menghasilkan `'gadget'` untuk keduanya. `resolveTagIds()` mengembalikan `[tagId, tagId]` duplikat, yang membuat `prisma.article.create()` gagal dengan error `P2002` pada primary key komposit `article_tags(articleId, tagId)`.

```typescript
// SALAH (Bad) — Duplikasi slug memicu crash P2002 & query sekuensial memblokir pool
private async resolveTagIds(names: string[]) {
  const ids: string[] = [];
  for (const name of names) {
    const tag = await this.prisma.tag.upsert({ where: { slug: slugify(name) }, update: {}, create: { name, slug: slugify(name) } });
    ids.push(tag.id);
  }
  return ids;
}

// BENAR (Good) — Deduplikasi berdasarkan slug sebelum upsert & filter slug kosong
private async resolveTagIds(names: string[]): Promise<string[]> {
  const uniqueBySlug = new Map<string, string>();
  for (const raw of names) {
    const cleanName = raw.trim();
    const slug = slugify(cleanName);
    if (slug && !uniqueBySlug.has(slug)) uniqueBySlug.set(slug, cleanName);
  }
  const tags = await Promise.all(
    Array.from(uniqueBySlug.entries()).map(([slug, name]) =>
      this.prisma.tag.upsert({ where: { slug }, update: {}, create: { name, slug } }),
    ),
  );
  return tags.map((t) => t.id);
}
```

## 9. Menghapus `publishedAt` saat `ARCHIVED` & Lupa Emit `article.published` pada `update()` (`BUG-03` — P2)

Pada `BlogService.update()` (`blog.service.ts:118-120`), mengubah status dari `PUBLISHED` ke `ARCHIVED` me-reset `publishedAt` menjadi `null` (menghilangkan jejak tanggal terbit), sedangkan publikasi dari `DRAFT` ke `PUBLISHED` lewat tombol "Publish" (`PUT`) tidak pernah memancarkan event `article.published`.

```typescript
// SALAH (Bad) — ARCHIVED menghapus publishedAt & tidak emit article.published
const publishedAt = dto.status
  ? dto.status === ArticleStatus.PUBLISHED && article.status !== ArticleStatus.PUBLISHED
    ? new Date()
    : dto.status !== ArticleStatus.PUBLISHED
      ? null
      : undefined
  : undefined;

// BENAR (Good) — Pertahankan publishedAt historis saat ARCHIVED & emit event saat publikasi
const isTransitioningToPublished =
  dto.status === ArticleStatus.PUBLISHED && article.status !== ArticleStatus.PUBLISHED;

const publishedAt = isTransitioningToPublished
  ? (article.publishedAt ?? new Date())
  : dto.status === ArticleStatus.DRAFT
    ? null
    : undefined;

// Setelah prisma.article.update():
if (isTransitioningToPublished) {
  this.eventEmitter.emit('article.published', {
    articleId: updated.id,
    title: updated.title,
    slug: updated.slug,
    publishedAt: updated.publishedAt,
    timestamp: new Date().toISOString(),
  });
}
```

## 10. Menghitung Artikel `DRAFT` & `ARCHIVED` di Endpoint Publik `GET /blog/tags` (`BUG-04` — P2)

`TagsService.findPopular()` (`tags.service.ts:9`) menghitung seluruh relasi `articles` tanpa filter status, sehingga tag yang hanya dipakai pada artikel `DRAFT` (misalnya kampanye promo rahasia yang belum rilis) bocor ke storefront publik dengan `articleCount > 0`.

```typescript
// SALAH (Bad) — Menghitung semua status termasuk DRAFT & ARCHIVED
const tags = await this.prisma.tag.findMany({
  take: limit,
  include: { _count: { select: { articles: true } } },
  orderBy: { articles: { _count: 'desc' } },
});

// BENAR (Good) — Hanya tampilkan & hitung tag yang terhubung ke artikel PUBLISHED
const tags = await this.prisma.tag.findMany({
  take: Math.min(50, Math.max(1, limit)),
  where: { articles: { some: { article: { status: ArticleStatus.PUBLISHED } } } },
  include: {
    _count: {
      select: {
        articles: { where: { article: { status: ArticleStatus.PUBLISHED } } },
      },
    },
  },
  orderBy: { articles: { _count: 'desc' } },
});
```

## 11. Berasumsi Backend Menghitung Otomatis `readingTime` atau Membuat `slug` (`DX-03` — P3)

Di `CreateArticleDto` (`create-article.dto.ts:6,10`), `slug` adalah field **wajib (`@IsNotEmpty()`)** — backend tidak meng-generate slug dari `title` — dan jika `readingTime` tidak dikirim, backend men-set default statis `1` menit (`blog.service.ts:105`), meskipun artikel sepanjang 2.000 kata.

```typescript
// SALAH (Bad) — Frontend mengirim payload tanpa slug atau mengandalkan default readingTime
await api.post('/admin/blog/articles', {
  title: 'Panduan Belanja Hemat 2026',
  excerpt: '...',
  content: longHtml2000Words,
  thumbnailUrl: 'https://cdn.larisin.com/blogs/cover.jpg',
  categoryId: 'bcat_panduan_belanja',
}); // Gagal 400 (slug kosong) atau readingTime tersimpan sebagai 1 menit!

// BENAR (Good) — Hitung slug & readingTime (~200 kata/menit) secara deterministik
const plainText = content.replace(/<[^>]+>/g, ' ').trim();
const wordCount = plainText ? plainText.split(/\s+/).length : 0;
const readingTime = Math.max(1, Math.ceil(wordCount / 200));

await api.post('/admin/blog/articles', {
  title: 'Panduan Belanja Hemat 2026',
  slug: 'panduan-belanja-hemat-2026',
  excerpt: '...',
  content,
  readingTime,
  thumbnailUrl: 'https://cdn.larisin.com/blogs/cover.jpg',
  categoryId: 'bcat_panduan_belanja',
});
```

## 12. Memasukkan URL `.webp` Mentah atau `data:image/svg+xml` ke Meta Tag `og:image` (SEO & Social Sharing)

Banyak crawler sosial media (khususnya **WhatsApp Preview**, **LINE**, dan beberapa versi **Twitter/X Card** serta **Facebook Crawler**) gagal merender gambar preview jika `og:image` berupa `.webp` mentah, berukuran > 300 KB, atau `data:image/svg+xml`. Selalu arahkan `og:image` artikel ke proxy konversi Progressive JPEG `/api/og-image` (lihat detail arsitektur di [Integrasi SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md)).

```typescript
// SALAH (Bad) — Langsung memasang URL .webp atau SVG data URI ke og:image
export async function generateMetadata({ params }) {
  const article = await fetchArticle(params.slug);
  return {
    openGraph: {
      images: [{ url: article.thumbnailUrl }], // Bisa .webp / gagal di WhatsApp!
    },
  };
}

// BENAR (Good) — Dual-Format OpenGraph via route proxy Progressive JPEG 1200x630
export async function generateMetadata({ params }) {
  const article = await fetchArticle(params.slug);
  const ogUrl = `${process.env.NEXT_PUBLIC_SITE_URL}/api/og-image?src=${encodeURIComponent(article.thumbnailUrl)}&title=${encodeURIComponent(article.title)}`;

  return {
    title: article.metaTitle || article.title,
    description: article.metaDesc || article.excerpt,
    openGraph: {
      type: 'article',
      images: [
        {
          url: ogUrl,
          width: 1200,
          height: 630,
          type: 'image/jpeg',
          alt: article.title,
        },
      ],
    },
  };
}
```

> [!NOTE]
> Perhatikan pula nama kolom deskripsi SEO di Prisma & API `blog-module`: nama field yang benar adalah **`metaDesc`** (`src/prisma/blog/schema.prisma:53`), bukan `metaDescription`. Mengirim `metaDescription` ke endpoint `POST/PUT /admin/blog/articles` akan dihapus diam-diam oleh `ValidationPipe({ whitelist: true })`.

## Referensi Terkait

- [Panduan Memproteksi Endpoint Blog](./protecting-a-blog-endpoint.md)
- [Panduan Testing & Matriks QA](./testing.md)
- [Kontrol Keamanan & Backlog Audit P0–P3](../40-security/security-controls.md)
- [Integrasi SEO, OpenGraph & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md)
- [Integrasi B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
