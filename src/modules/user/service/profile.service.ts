import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client-user';
import { UserPrismaService } from '../repository/user-prisma.service.js';
import { UpdateProfileDto } from '../dto/create-profile.dto.js';
import { ProfileEntity } from '../entities/profile.entity.js';
import { NotFoundAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class ProfileService {
  constructor(private readonly prisma: UserPrismaService) {}

  async findByUserId(userId: string): Promise<ProfileEntity | null> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        profile: true,
      },
    });

    if (!user) {
      return null;
    }

    if (!user.profile) {
      return new ProfileEntity({
        userId: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        profileImage: null,
      });
    }

    return new ProfileEntity({
      ...user.profile,
      name: user.name,
      email: user.email,
      role: user.role,
    });
  }

  async update(
    userId: string,
    updateProfileDto: UpdateProfileDto,
  ): Promise<ProfileEntity> {
    const data: Prisma.ProfileUpdateInput = {};

    if (updateProfileDto.phoneNumber !== undefined) {
      data.phoneNumber = updateProfileDto.phoneNumber.trim();
    }

    if (updateProfileDto.phone !== undefined) {
      data.phoneNumber = updateProfileDto.phone.trim();
    }

    if (updateProfileDto.birthDate !== undefined) {
      data.birthDate = new Date(updateProfileDto.birthDate);
    }

    if (updateProfileDto.gender !== undefined) {
      data.gender = updateProfileDto.gender;
    }

    if (updateProfileDto.profileImage !== undefined) {
      const cleaned = updateProfileDto.profileImage.trim();
      data.profileImage = cleaned === '' ? null : cleaned;
    }

    if (updateProfileDto.avatar !== undefined) {
      const cleaned = updateProfileDto.avatar.trim();
      data.profileImage = cleaned === '' ? null : cleaned;
    }

    if (updateProfileDto.bio !== undefined) {
      data.bio = updateProfileDto.bio.trim();
    }

    return this.prisma.$transaction(async (tx) => {
      const existingUser = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { id: true, name: true, email: true, role: true },
      });

      if (!existingUser) {
        throw new NotFoundAppException(
          'Pengguna tidak ditemukan',
          ErrorCode.USER_NOT_FOUND,
          { userId },
        );
      }

      let updatedName = existingUser.name;
      if (
        updateProfileDto.name !== undefined &&
        updateProfileDto.name.trim() !== ''
      ) {
        const updatedUser = await tx.user.update({
          where: { id: userId },
          data: { name: updateProfileDto.name.trim() },
          select: { name: true },
        });
        updatedName = updatedUser.name;
      }

      const updatedProfile = await tx.profile.upsert({
        where: { userId },
        update: data,
        create: {
          userId,
          phoneNumber: (data.phoneNumber as string | undefined) ?? undefined,
          birthDate: (data.birthDate as Date | undefined) ?? undefined,
          gender: (data.gender as string | undefined) ?? undefined,
          profileImage: (data.profileImage as string | null | undefined) ?? undefined,
          bio: (data.bio as string | undefined) ?? undefined,
        },
      });

      return new ProfileEntity({
        ...updatedProfile,
        name: updatedName,
        email: existingUser.email,
        role: existingUser.role,
      });
    });
  }
}
