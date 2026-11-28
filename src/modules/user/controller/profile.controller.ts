import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { UpdateProfileDto } from '../dto/create-profile.dto.js';
import { ProfileEntity } from '../entities/profile.entity.js';
import { ProfileService } from '../service/profile.service.js';

@UseGuards(JwtAuthGuard)
@Controller('profile')
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get('me')
  async findByUserId(@Req() req: any): Promise<ProfileEntity | null> {
    const userId = req.user.sub || req.user.userId;
    return this.profileService.findByUserId(userId);
  }

  @Patch('me')
  async update(
    @Req() req: any,
    @Body() updateProfileDto: UpdateProfileDto,
  ): Promise<ProfileEntity> {
    const userId = req.user.sub || req.user.userId;
    return this.profileService.update(userId, updateProfileDto);
  }
}
