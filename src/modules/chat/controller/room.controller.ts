import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { RoomService } from '../service/room.service.js';
import { CreateRoomDto } from '../dto/create-room.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { RedisService } from '../../notification/service/redis.service.js';

interface AuthRequest extends FastifyRequest {
  user: { sub: string; role: string };
}

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class RoomController {
  constructor(
    private readonly roomService: RoomService,
    private readonly redisService: RedisService,
  ) {}

  @Post('rooms')
  async createRoom(@Body() dto: CreateRoomDto, @Req() request: AuthRequest) {
    const result = await this.roomService.createOrGetRoom(dto, request.user.sub);
    const isExisting = result.isExisting ?? false;

    return {
      statusCode: isExisting ? HttpStatus.OK : HttpStatus.CREATED,
      success: true,
      message: isExisting ? 'Existing chat room found' : 'Chat room created',
      data: result,
    };
  }

  @Get('rooms')
  async getRooms(
    @Req() request: any,
    @Query('shopId') queryShopId?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @Query('status') status?: 'ACTIVE' | 'CLOSED',
  ) {
    const parsedPage = Math.max(1, parseInt(page, 10) || 1);
    const parsedLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
    
    if (status && status !== 'ACTIVE' && status !== 'CLOSED') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'status harus ACTIVE atau CLOSED' });
    }

    const result = await this.roomService.findRoomsByUserId(
      request.user.sub,
      parsedPage,
      parsedLimit,
      status,
      request.headers?.['x-shop-id'] || request.headers?.['x-tenant-id'] || queryShopId || request.user?.shopId,
    );

    return {
      statusCode: HttpStatus.OK,
      success: true,
      message: 'Chat rooms retrieved',
      data: result.rooms,
      meta: {
        total: result.total,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.ceil(result.total / parsedLimit),
      },
    };
  }

  @Get('rooms/:roomId')
  async getRoom(@Param('roomId') roomId: string, @Req() request: AuthRequest) {
    if (!(await this.roomService.validateRoomAccess(roomId, request.user.sub))) {
      throw new ForbiddenException({ code: 'ACCESS_DENIED', message: 'Tidak memiliki akses ke room ini' });
    }
    const room = await this.roomService.findDetailById(roomId);
    if (!room) throw new NotFoundException({ code: 'ROOM_NOT_FOUND', message: 'Room tidak ditemukan' });
    
    return { 
      statusCode: HttpStatus.OK, 
      success: true, 
      message: 'Room retrieved', 
      data: room 
    };
  }

  @Patch('rooms/:roomId/close')
  async closeRoom(
    @Param('roomId') roomId: string,
    @Body('reason') reason: string,
    @Req() request: any,
    @Query('shopId') queryShopId?: string,
  ) {
    if (!(await this.roomService.validateRoomAccess(roomId, request.user.sub))) {
      throw new ForbiddenException({ code: 'ACCESS_DENIED', message: 'Tidak memiliki akses ke room ini' });
    }
    const room = await this.roomService.findActiveById(roomId);
    if (!room) throw new NotFoundException({ code: 'ROOM_NOT_FOUND', message: 'Room tidak ditemukan' });

    const closed = await this.roomService.closeTransactionRoom(room.orderId, reason ?? 'MANUAL');
    return {
      statusCode: HttpStatus.OK,
      success: true,
      message: closed ? 'Room ditutup' : 'Gagal menutup room',
      data: { status: closed ? 'CLOSED' : 'FAILED' },
    };
  }

  @Get('unread-summary')
  async getUnreadSummary(@Req() request: AuthRequest) {
    const totalUnread = await this.redisService.getTotalUnreadCount(request.user.sub);
    return {
      statusCode: HttpStatus.OK,
      success: true,
      message: 'Unread summary retrieved',
      data: { totalUnread, rooms: [] },
    };
  }
}