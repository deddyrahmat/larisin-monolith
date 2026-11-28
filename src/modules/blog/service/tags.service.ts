import { Injectable } from '@nestjs/common';
import { BlogPrismaService } from '../repository/blog-prisma.service.js';

@Injectable()
export class TagsService {
  constructor(private readonly prisma: BlogPrismaService) {}

  async findPopular(limit: number) {
    const tags = await this.prisma.tag.findMany({ take: limit, include: { _count: { select: { articles: true } } }, orderBy: { articles: { _count: 'desc' } } });
    return tags.map(tag => ({ id: tag.id, name: tag.name, slug: tag.slug, articleCount: tag._count.articles }));
  }
}