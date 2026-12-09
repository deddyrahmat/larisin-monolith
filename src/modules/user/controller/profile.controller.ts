import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { UpdateProfileDto } from '../dto/create-profile.dto.js';
import { ProfileEntity } from '../entities/profile.entity.js';
import { ProfileService } from '../service/profile.service.js';

@UseGuards(JwtAuthGuard)
@Controller('profile')
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get('me')
  async findByUserId(@CurrentUser() user: AuthUser): Promise<ProfileEntity | null> {
    return this.profileService.findByUserId(user.sub);
  }

  @Patch('me')
  async update(
    @CurrentUser() user: AuthUser,
    @Body() updateProfileDto: UpdateProfileDto,
  ): Promise<ProfileEntity> {
    return this.profileService.update(user.sub, updateProfileDto);
  }
}
