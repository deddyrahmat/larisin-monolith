import { IsInt, Min } from 'class-validator';

export class UpdateStockDto {
  @IsInt({ message: 'Stok harus berupa bilangan bulat' })
  @Min(0, { message: 'Stok tidak boleh negatif' })
  stock!: number;
}
