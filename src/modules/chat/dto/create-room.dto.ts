import { IsIn, IsString, ValidateIf, IsNotEmpty } from 'class-validator';

const ROOM_TYPES = ['TRANSACTION', 'PRODUCT_INQUIRY'] as const;
type RoomTypeValue = (typeof ROOM_TYPES)[number];

export class CreateRoomDto {
  @IsIn([...ROOM_TYPES], { message: `Room type harus salah satu dari: ${ROOM_TYPES.join(', ')}` })
  type!: RoomTypeValue;

  @ValidateIf((value) => value.type === 'TRANSACTION')
  @IsString()
  @IsNotEmpty()
  orderId?: string;

  @ValidateIf((value) => value.type === 'PRODUCT_INQUIRY')
  @IsString()
  @IsNotEmpty()
  productId?: string;

  @IsString()
  @IsNotEmpty({ message: 'shopId tidak boleh kosong' })
  shopId!: string;
}