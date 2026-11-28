import { IsEnum, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { MessageType } from '@prisma/client-chat';

export class WsSendMessageDto {
  @IsString()
  @IsNotEmpty()
  roomId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  content!: string;

  @IsOptional()
  @IsEnum(MessageType)
  type?: MessageType;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  /** ID sementara dari client untuk rekonsiliasi optimistic UI. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  clientMessageId?: string;
}