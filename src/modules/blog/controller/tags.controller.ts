import { Controller, Get, ParseIntPipe, Query } from '@nestjs/common';
import { TagsService } from '../service/tags.service.js';

@Controller('blog/tags')
export class TagsController {
  constructor(private readonly tagsService: TagsService) {}
  @Get() findPopular(@Query('limit', new ParseIntPipe({ optional: true })) limit?: number) { return this.tagsService.findPopular(limit || 10); }
}