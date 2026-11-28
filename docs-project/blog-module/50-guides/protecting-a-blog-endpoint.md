---
title: "Panduan Hardening & Memproteksi Endpoint Blog"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/modules/blog/dto/create-category.dto.ts
  - src/modules/blog/dto/update-category.dto.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/user/contract/user.contract.ts
  - src/core/guards/permissions.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
---

# Panduan Hardening & Memproteksi Endpoint Blog (`blog-module`)

Dokumen ini berisi **4 resep TypeScript siap pakai (*copy-pasteable recipes*)** untuk menutup celah keamanan P0 dan P1 yang terverifikasi pada `blog-module` sesuai standar keamanan 2026 Larisin Monolith.

> [!IMPORTANT]
> Sebelum menerapkan perubahan ke cabang utama, jalankan validasi tipe (`pnpm run typecheck`), lint (`pnpm run lint`), dan suite unit test ([Panduan Testing](./testing.md)) agar tidak ada regresi kontrak dengan aplikasi B2C Storefront maupun B2B Admin Panel.

## Resep 1: Memproteksi Seluruh 3 Route di `BlogMediaController` (Menutup `SEC-01`, `SEC-03`, `SEC-04`)

Masalah aktual di `src/modules/blog/controller/blog-media.controller.ts`:

- Tidak ada `JwtAuthGuard` maupun `PermissionsGuard`.
- Memakai `uploadImageFromRequest()` legacy (tidak mengecek magic bytes, mengizinkan `image/svg+xml`, tanpa limit ukuran 5 MB, tanpa batas dimensi piksel, tanpa `MediaUploadRateLimiter`).
- Parameter `:blogId` langsung diinterpolasi ke `blogs/${safeBlogId}/cover` (rentan Path Traversal).

Ganti implementasi `src/modules/blog/controller/blog-media.controller.ts` dengan pola hardening berikut:

```typescript
import { Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

const SAFE_BLOG_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const BLOG_IMAGE_POLICY = {
  context: 'blog-media-image',
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
  maxFileSizeBytes: 5 * 1024 * 1024, // 5 MB (menolak payload 50 MB)
  maxDimensionPx: 4096,              // Cegah pixel decompression bomb
  tokenEnvKey: 'USER_FILE_GATEWAY_TOKEN' as const, // Diabaikan karena pakai default provider BlogModule (BLOG_FILE_GATEWAY_TOKEN)
};

interface AuthenticatedRequest extends FastifyRequest {
  user?: {
    sub?: string;
    id?: string;
    userId?: string;
  };
}

@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(
  { action: 'blog:create' },
  { action: 'blog:update' },
  { action: 'blog:manage' },
)
export class BlogMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly uploadRateLimiter: MediaUploadRateLimiter,
  ) {}

  private assertSafeBlogId(blogId?: string): string {
    const candidate = (blogId || 'temp').trim();
    if (!SAFE_BLOG_ID_REGEX.test(candidate)) {
      throw new BadRequestAppException(
        'Format blogId tidak valid. Hanya huruf, angka, tanda hubung, dan garis bawah (maks 64 karakter).',
        ErrorCode.BAD_REQUEST,
        { blogId },
      );
    }
    return candidate;
  }

  private resolveActorId(req: AuthenticatedRequest): string {
    return req.user?.userId || req.user?.id || req.user?.sub || 'anonymous';
  }

  @Post('blogs/:blogId/media/cover')
  async uploadCover(@Param('blogId') blogId: string, @Req() req: AuthenticatedRequest) {
    const safeBlogId = this.assertSafeBlogId(blogId);
    await this.uploadRateLimiter.enforce(this.resolveActorId(req));

    return this.uploaderService.uploadWithPolicy(
      req,
      `blogs/${safeBlogId}/cover`,
      BLOG_IMAGE_POLICY,
    );
  }

  @Post('blogs/:blogId/media/inline')
  async uploadInlineImage(
    @Param('blogId') blogId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const safeBlogId = this.assertSafeBlogId(blogId);
    await this.uploadRateLimiter.enforce(this.resolveActorId(req));

    return this.uploaderService.uploadWithPolicy(
      req,
      `blogs/${safeBlogId}/inline`,
      BLOG_IMAGE_POLICY,
    );
  }

  @Post('admin/blog/upload')
  async uploadGeneric(@Req() req: AuthenticatedRequest) {
    await this.uploadRateLimiter.enforce(this.resolveActorId(req));

    return this.uploaderService.uploadWithPolicy(
      req,
      'blogs/uploads',
      BLOG_IMAGE_POLICY,
    );
  }
}
```

> [!NOTE]
> `MediaUploadRateLimiter` sudah diekspor oleh `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` (`src/core/infrastructure/file-gateway/file-gateway.module.ts:46-47`), sehingga langsung dapat diinjeksi ke `BlogMediaController` tanpa menambah provider baru di `BlogModule`. Respons dari `uploadWithPolicy()` mengembalikan bentuk canonical `{ fileId, url, public_url, originalName, mimeType, size, isOptimized }` yang kompatibel dengan klien lama (`public_url`) sekaligus klien baru (`url`).

## Resep 2: Memperbaiki Komposisi Query `AND` vs `OR`, Clamping Paginasi & Proyeksi Ringan (Menutup `BUG-01`, `DOS-01`)

Masalah aktual di `src/modules/blog/service/blog.service.ts:22-35`:

- `category` dan `search` ditumpuk ke array `whereClause.OR` yang sama (menjadi `OR` alih-alih `AND`).
- `page` dan `limit` tidak dibatasi (`limit=999999` atau `page=-1`).
- Query daftar publik menarik kolom `@db.Text content` secara penuh untuk setiap baris.

Terapkan perbaikan berikut pada `BlogService.findAllPublic()`:

```typescript
const MAX_PUBLIC_PAGE_LIMIT = 50;

async findAllPublic(filters: {
  page: number;
  limit: number;
  category?: string;
  tag?: string;
  search?: string;
  isFeatured?: boolean;
}) {
  const page = Math.max(1, Number.isFinite(filters.page) ? Math.floor(filters.page) : 1);
  const limit = Math.min(
    MAX_PUBLIC_PAGE_LIMIT,
    Math.max(1, Number.isFinite(filters.limit) ? Math.floor(filters.limit) : 10),
  );

  const andConditions: Record<string, unknown>[] = [];

  if (filters.category) {
    andConditions.push({
      OR: [
        { categoryId: filters.category },
        { category: { slug: filters.category } },
      ],
    });
  }

  if (filters.search?.trim()) {
    const keyword = filters.search.trim().slice(0, 120);
    andConditions.push({
      OR: [
        { title: { contains: keyword, mode: 'insensitive' } },
        { excerpt: { contains: keyword, mode: 'insensitive' } },
        { content: { contains: keyword, mode: 'insensitive' } },
      ],
    });
  }

  const whereClause: Record<string, unknown> = {
    status: ArticleStatus.PUBLISHED,
    ...(filters.isFeatured !== undefined ? { isFeatured: filters.isFeatured } : {}),
    ...(filters.tag
      ? {
          tags: {
            some: {
              tag: { OR: [{ id: filters.tag }, { slug: filters.tag }] },
            },
          },
        }
      : {}),
    ...(andConditions.length > 0 ? { AND: andConditions } : {}),
  };

  const [articles, total] = await Promise.all([
    this.prisma.article.findMany({
      where: whereClause,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        title: true,
        slug: true,
        excerpt: true,
        // Sengaja TIDAK memuat `content` (@db.Text) pada daftar artikel
        thumbnailUrl: true,
        readingTime: true,
        isFeatured: true,
        status: true,
        publishedAt: true,
        metaTitle: true,
        metaDesc: true,
        authorId: true,
        authorName: true,
        viewCount: true,
        createdAt: true,
        updatedAt: true,
        category: true,
        tags: { include: { tag: true } },
        productEmbeds: true,
      },
    }),
    this.prisma.article.count({ where: whereClause }),
  ]);

  return {
    data: articles.map((article) => this.mapArticleResponse(article)),
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}
```

Lakukan clamping serupa (`Math.min(Math.max(limit, 1), 50)`) pada `findFeatured`, `findRelated`, `findAllAdmin`, dan `TagsService.findPopular`.

## Resep 3: Sanitasi HTML Server-Side (`sanitize-html`) & Resolusi Aman `authorName` via `USER_CONTRACT` (Menutup `SEC-02`, `PRI-01`)

### 3.1 Sanitasi Konten HTML Artikel

Pasang dependensi sanitasi (`pnpm add sanitize-html && pnpm add -D @types/sanitize-html`), lalu buat helper sanitasi di `src/modules/blog/service/blog-sanitizer.util.ts`:

```typescript
import sanitizeHtml from 'sanitize-html';

export function sanitizeArticleHtml(rawHtml: string): string {
  return sanitizeHtml(rawHtml, {
    allowedTags: [
      'h2', 'h3', 'h4', 'p', 'br', 'hr',
      'strong', 'b', 'em', 'i', 'u', 's', 'blockquote', 'code', 'pre',
      'ul', 'ol', 'li', 'a', 'img',
      'table', 'thead', 'tbody', 'tr', 'th', 'td',
      'figure', 'figcaption',
    ],
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
      code: ['class'],
    },
    allowedSchemes: ['http', 'https'],
    allowedSchemesByTag: {
      img: ['https', 'http'],
    },
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', {
        rel: 'noopener noreferrer nofollow',
      }),
    },
  });
}
```

Panggil `sanitizeArticleHtml(dto.content)` di `BlogService.create()` dan (bila `dto.content !== undefined`) di `BlogService.update()`.

### 3.2 Resolusi Aman `authorName` Tanpa Pernah Fallback ke Email

1. Import `UserModule` (atau `forwardRef(() => UserModule)`) di `src/modules/blog/blog.module.ts` agar token `USER_CONTRACT` (`src/modules/user/contract/user.contract.ts`) tersedia melalui DI.
2. Injeksi `USER_CONTRACT` di `BlogController` (atau `BlogService`) dan **hapus `req.user?.email`** dari rantai fallback:

```typescript
import { Inject, Optional } from '@nestjs/common';
import {
  USER_CONTRACT,
  type IUserContract,
} from '../../user/contract/user.contract.js';

// Di dalam BlogController:
constructor(
  private readonly blogService: BlogService,
  @Optional()
  @Inject(USER_CONTRACT)
  private readonly userContract?: IUserContract,
) {}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'blog:create' }, { action: 'blog:manage' })
@Post('admin/blog/articles')
async create(@Body() dto: CreateArticleDto, @Req() req: any) {
  const userId =
    req.user?.userId || req.user?.id || req.user?.sub || 'usr_admin_system';

  let authorName = 'Tim Editorial Larisin';
  if (this.userContract && userId !== 'usr_admin_system') {
    try {
      const user = await this.userContract.getUser(userId);
      // Pastikan display name bukan alamat email (kepatuhan UU PDP)
      if (user?.name && !user.name.includes('@')) {
        authorName = user.name.trim();
      }
    } catch {
      // Tetap gunakan fallback editorial generik, JANGAN pernah fallback ke req.user.email
    }
  }

  return this.blogService.create(dto, { userId, name: authorName });
}
```

## Resep 4: Validasi `@Query('status')` dengan `ParseEnumPipe` & Hardening DTO (Menutup `BUG-02`, `SEC-07`)

### 4.1 Validasi Enum `status` pada `BlogController.findAllAdmin()`

Ubah baris 26 di `src/modules/blog/controller/blog.controller.ts` agar status invalid mengembalikan HTTP `400 VALIDATION_ERROR` (bukan HTTP `500` dari Prisma):

```typescript
import { ParseEnumPipe } from '@nestjs/common';
import { ArticleStatus } from '@prisma/client-blog';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'blog:read_all' }, { action: 'blog:manage' })
@Get('admin/blog/articles')
findAllAdmin(
  @Query('page', new ParseIntPipe({ optional: true })) page?: number,
  @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  @Query('search') search?: string,
  @Query('status', new ParseEnumPipe(ArticleStatus, { optional: true }))
  status?: ArticleStatus,
  @Query('category') category?: string,
) {
  return this.blogService.findAllAdmin(page || 1, limit || 10, {
    search,
    status,
    category,
  });
}
```

### 4.2 Hardening `CreateArticleDto` (`src/modules/blog/dto/create-article.dto.ts`)

Terapkan batas ukuran, regex slug, rentang `readingTime`, batas array, dan `@IsSafeStorageUrl()` (tersedia di `src/core/validators/safe-storage-url.validator.ts`) atau `@IsUrl`:

```typescript
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ArticleStatus } from '@prisma/client-blog';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class CreateArticleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  @Matches(SLUG_REGEX, {
    message: 'slug hanya boleh berisi huruf kecil, angka, dan tanda hubung (-)',
  })
  slug!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  excerpt!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  content!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @IsSafeStorageUrl({
    message: 'thumbnailUrl harus berasal dari storage/CDN yang sah dan tidak boleh javascript:/data:',
  })
  thumbnailUrl!: string;

  @IsInt()
  @Min(1)
  @Max(120)
  @IsOptional()
  readingTime?: number;

  @IsBoolean()
  @IsOptional()
  isFeatured?: boolean;

  @IsEnum(ArticleStatus)
  @IsOptional()
  status?: ArticleStatus;

  @IsString()
  @MaxLength(70)
  @IsOptional()
  metaTitle?: string;

  @IsString()
  @MaxLength(160)
  @IsOptional()
  metaDesc?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  categoryId!: string;

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  @IsOptional()
  tags?: string[];

  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @IsOptional()
  productEmbeds?: string[];
}
```

> [!TIP]
> Terapkan pola `@MaxLength` dan `@Matches(SLUG_REGEX)` yang sama pada `UpdateArticleDto`, `CreateCategoryDto`, dan `UpdateCategoryDto` agar konsisten antara operasi `POST` dan `PUT`.

## Referensi Terkait

- [Katalog Izin & Matriks 17 Route](../40-security/permission-catalog.md)
- [Kontrol Keamanan & Backlog Audit P0–P3](../40-security/security-controls.md)
- [Privasi Data (UU PDP) & Runbook Produksi](../40-security/data-privacy-and-operations.md)
- [Panduan Testing & Matriks QA](./testing.md)
- [12 Kesalahan Fatal yang Harus Dihindari](./common-pitfalls.md)
