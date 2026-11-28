import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { NotificationCategory } from '@prisma/client-notification';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { NotificationService } from '../service/notification.service.js';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Get()
  async getNotifications(
    @Req() req: any,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('isRead') isRead?: string,
    @Query('category') category?: NotificationCategory,
  ) {
    const userId = req.user.userId;
    const isReadBool = isRead !== undefined ? isRead === 'true' : undefined;
    return this.notificationService.getUserNotifications(
      userId,
      page,
      limit,
      isReadBool,
      category,
    );
  }

  @Get('unread-count')
  async getUnreadCount(@Req() req: any) {
    return this.notificationService.getUnreadCount(req.user.userId);
  }

  @Patch(':id/read')
  async markAsRead(@Req() req: any, @Param('id') id: string) {
    return this.notificationService.markAsRead(id, req.user.userId);
  }

  @Patch('read-all')
  async markAllAsRead(@Req() req: any) {
    return this.notificationService.markAllAsRead(req.user.userId);
  }

  @Get('preferences')
  async getPreferences(@Req() req: any) {
    return this.notificationService.getUserPreferences(req.user.userId);
  }

  @Put('preferences')
  async updatePreferences(@Req() req: any, @Body() body: any) {
    return this.notificationService.updateUserPreferences(
      req.user.userId,
      body,
    );
  }

  @Post('devices')
  async registerDevice(
    @Req() req: any,
    @Body() body: { token: string; platform: string; deviceName?: string },
  ) {
    return this.notificationService.registerDeviceToken(
      req.user.userId,
      body.token,
      body.platform,
      body.deviceName,
    );
  }
}
