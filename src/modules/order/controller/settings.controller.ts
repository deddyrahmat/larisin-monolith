import { Controller, Get, Put, Body, UseGuards } from '@nestjs/common';
import { SettingsService } from '../service/settings.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller('admin/settings')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @RequirePermissions({ action: 'setting:manage' })
  async getSettings() {
    return this.settingsService.getSettings();
  }

  @Put()
  @RequirePermissions({ action: 'setting:manage' })
  async updateSettings(@Body() data: any) {
    return this.settingsService.updateSettings(data);
  }
}
