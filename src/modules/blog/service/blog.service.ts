import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ArticleStatus } from '@prisma/client-blog';
import { BlogPrismaService } from '../repository/blog-prisma.service.js';
import { CreateArticleDto } from '../dto/create-article.dto.js';
import { UpdateArticleDto } from '../dto/update-article.dto.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

function slugify(text: string): string {
  return text.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w-]+/g, '').replace(/--+/g, '-');
}

@Injectable()
export class BlogService {
  constructor(private readonly prisma: BlogPrismaService, private readonly eventEmitter: EventEmitter2) {}

  async findAllPublic(filters: { page: number; limit: number; category?: string; tag?: string; search?: string; isFeatured?: boolean }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const whereClause: any = { status: ArticleStatus.PUBLISHED };
    if (filters.isFeatured !== undefined) whereClause.isFeatured = filters.isFeatured;
    if (filters.category) whereClause.OR = [{ categoryId: filters.category }, { category: { slug: filters.category } }];
    if (filters.tag) whereClause.tags = { some: { tag: { OR: [{ id: filters.tag }, { slug: filters.tag }] } } };
    if (filters.search) whereClause.OR = [...(whereClause.OR || []), { title: { contains: filters.search, mode: 'insensitive' } }, { excerpt: { contains: filters.search, mode: 'insensitive' } }, { content: { contains: filters.search, mode: 'insensitive' } }];
    const [articles, total] = await Promise.all([
      this.prisma.article.findMany({ where: whereClause, skip: (page - 1) * limit, take: limit, orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } }),
      this.prisma.article.count({ where: whereClause }),
    ]);
    return { data: articles.map(article => this.mapArticleResponse(article)), meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async findFeatured(limit: number) { return this.findPublished({ isFeatured: true }, limit); }

  async findOnePublic(slug: string) {
    const article = await this.prisma.article.findFirst({ where: { slug, status: ArticleStatus.PUBLISHED }, include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    return this.mapArticleResponse(article);
  }

  async findRelated(slug: string, limit: number) {
    const article = await this.prisma.article.findFirst({ where: { slug, status: ArticleStatus.PUBLISHED }, include: { tags: true } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    const related = await this.prisma.article.findMany({ where: { status: ArticleStatus.PUBLISHED, id: { not: article.id }, OR: [{ categoryId: article.categoryId }, { tags: { some: { tagId: { in: article.tags.map(tag => tag.tagId) } } } }] }, take: limit, orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } });
    return related.map(item => this.mapArticleResponse(item));
  }

  async incrementViews(slug: string) {
    const article = await this.prisma.article.findFirst({ where: { slug, status: ArticleStatus.PUBLISHED } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    await this.prisma.article.update({ where: { id: article.id }, data: { viewCount: { increment: 1 } } });
    this.eventEmitter.emit('article.viewed', { articleId: article.id, slug: article.slug, timestamp: new Date().toISOString() });
    return { success: true };
  }

  async findAllAdmin(page: number, limit: number, filters?: { search?: string; status?: ArticleStatus; category?: string }) {
    const whereClause: any = {};
    if (filters?.status) {
      whereClause.status = filters.status;
    }
    if (filters?.category) {
      whereClause.OR = [{ categoryId: filters.category }, { category: { slug: filters.category } }];
    }
    if (filters?.search) {
      const searchOr = [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { excerpt: { contains: filters.search, mode: 'insensitive' } },
        { slug: { contains: filters.search, mode: 'insensitive' } },
      ];
      if (whereClause.OR) {
        whereClause.AND = [{ OR: whereClause.OR }, { OR: searchOr }];
        delete whereClause.OR;
      } else {
        whereClause.OR = searchOr;
      }
    }

    const [articles, total] = await Promise.all([
      this.prisma.article.findMany({
        where: whereClause,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { category: true, tags: { include: { tag: true } }, productEmbeds: true },
      }),
      this.prisma.article.count({ where: whereClause }),
    ]);
    return { data: articles.map(article => this.mapArticleResponse(article)), meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async findOneAdmin(id: string) {
    const article = await this.prisma.article.findUnique({ where: { id }, include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    return this.mapArticleResponse(article);
  }

  async create(dto: CreateArticleDto, author: { userId: string; name: string }) {
    if (await this.prisma.article.findUnique({ where: { slug: dto.slug } })) throw new ConflictAppException('Slug artikel sudah digunakan', ErrorCode.CONFLICT);
    if (!await this.prisma.blogCategory.findUnique({ where: { id: dto.categoryId } })) throw new BadRequestAppException('Kategori yang dipilih tidak valid atau tidak ditemukan', ErrorCode.BAD_REQUEST);
    const tagIds = await this.resolveTagIds(dto.tags || []);
    const article = await this.prisma.article.create({ data: { title: dto.title, slug: dto.slug, excerpt: dto.excerpt, content: dto.content, thumbnailUrl: dto.thumbnailUrl, readingTime: dto.readingTime || 1, isFeatured: dto.isFeatured || false, status: dto.status || ArticleStatus.DRAFT, publishedAt: dto.status === ArticleStatus.PUBLISHED ? new Date() : null, metaTitle: dto.metaTitle, metaDesc: dto.metaDesc, authorId: author.userId, authorName: author.name, categoryId: dto.categoryId, tags: { create: tagIds.map(tagId => ({ tagId })) }, productEmbeds: { create: (dto.productEmbeds || []).map(productId => ({ productId })) } }, include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } });
    this.eventEmitter.emit('article.created', { articleId: article.id, title: article.title, slug: article.slug, status: article.status, timestamp: new Date().toISOString() });
    if (article.status === ArticleStatus.PUBLISHED) this.eventEmitter.emit('article.published', { articleId: article.id, title: article.title, slug: article.slug, publishedAt: article.publishedAt, timestamp: new Date().toISOString() });
    return this.mapArticleResponse(article);
  }

  async update(id: string, dto: UpdateArticleDto) {
    const article = await this.prisma.article.findUnique({ where: { id }, include: { tags: true } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    if (dto.slug && dto.slug !== article.slug && await this.prisma.article.findUnique({ where: { slug: dto.slug } })) throw new ConflictAppException('Slug artikel sudah digunakan', ErrorCode.CONFLICT);
    if (dto.categoryId && !await this.prisma.blogCategory.findUnique({ where: { id: dto.categoryId } })) throw new BadRequestAppException('Kategori yang dipilih tidak valid atau tidak ditemukan', ErrorCode.BAD_REQUEST);
    const tagConnection = dto.tags ? { deleteMany: {}, create: (await this.resolveTagIds(dto.tags)).map(tagId => ({ tagId })) } : undefined;
    const productEmbedsConnection = dto.productEmbeds ? { deleteMany: {}, create: dto.productEmbeds.map(productId => ({ productId })) } : undefined;
    const publishedAt = dto.status ? dto.status === ArticleStatus.PUBLISHED && article.status !== ArticleStatus.PUBLISHED ? new Date() : dto.status !== ArticleStatus.PUBLISHED ? null : undefined : undefined;
    const updated = await this.prisma.article.update({ where: { id }, data: { title: dto.title, slug: dto.slug, excerpt: dto.excerpt, content: dto.content, thumbnailUrl: dto.thumbnailUrl, readingTime: dto.readingTime, isFeatured: dto.isFeatured, status: dto.status, publishedAt, metaTitle: dto.metaTitle, metaDesc: dto.metaDesc, categoryId: dto.categoryId, tags: tagConnection, productEmbeds: productEmbedsConnection }, include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } });
    this.eventEmitter.emit('article.updated', { articleId: updated.id, title: updated.title, slug: updated.slug, status: updated.status, timestamp: new Date().toISOString() });
    return this.mapArticleResponse(updated);
  }

  async delete(id: string) {
    const article = await this.prisma.article.findUnique({ where: { id } });
    if (!article) throw new NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND);
    await this.prisma.article.delete({ where: { id } });
    this.eventEmitter.emit('article.deleted', { articleId: id, slug: article.slug, timestamp: new Date().toISOString() });
    return { success: true };
  }

  private async findPublished(where: any, limit: number) { const articles = await this.prisma.article.findMany({ where: { status: ArticleStatus.PUBLISHED, ...where }, take: limit, orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } }); return articles.map(article => this.mapArticleResponse(article)); }
  private async resolveTagIds(names: string[]) { const ids: string[] = []; for (const name of names) { const tag = await this.prisma.tag.upsert({ where: { slug: slugify(name) }, update: {}, create: { name, slug: slugify(name) } }); ids.push(tag.id); } return ids; }
  private mapArticleResponse(article: any) { return { id: article.id, title: article.title, slug: article.slug, excerpt: article.excerpt, content: article.content, thumbnailUrl: article.thumbnailUrl, readingTime: article.readingTime, isFeatured: article.isFeatured, status: article.status, publishedAt: article.publishedAt, metaTitle: article.metaTitle, metaDesc: article.metaDesc, authorId: article.authorId, authorName: article.authorName, category: article.category, tags: (article.tags || []).map((tag: any) => ({ id: tag.tag.id, name: tag.tag.name, slug: tag.tag.slug })), productEmbeds: (article.productEmbeds || []).map((product: any) => product.productId), viewCount: article.viewCount, createdAt: article.createdAt, updatedAt: article.updatedAt }; }
}