import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class InvoiceQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['ALL', 'PAID', 'UNPAID', 'CANCELLED'])
  status?: 'ALL' | 'PAID' | 'UNPAID' | 'CANCELLED';

  /** Số hoá đơn mới nhất cần lấy (bỏ trống = lấy hết, giữ tương thích trang cũ) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
