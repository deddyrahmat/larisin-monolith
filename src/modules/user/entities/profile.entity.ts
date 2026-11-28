export class ProfileEntity {
  id?: string;
  userId!: string;
  name?: string;
  email?: string;
  role?: string;
  phoneNumber?: string | null;
  birthDate?: Date | null;
  gender?: string | null;
  profileImage?: string | null;
  avatar?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  createdAt?: Date;
  updatedAt?: Date;

  constructor(partial: Partial<ProfileEntity>) {
    Object.assign(this, partial);
    const resolvedAvatar = partial.profileImage || partial.avatar || partial.avatarUrl || null;
    this.profileImage = resolvedAvatar;
    this.avatar = resolvedAvatar;
    this.avatarUrl = resolvedAvatar;
  }
}
