import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateConsultationPackageDto {
  @ApiProperty({
    description: 'Thời lượng (phút), bội số của 15, từ 15 đến 120',
  })
  @IsInt()
  @Min(15)
  @Max(120)
  minutes: number;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label: string;

  @ApiProperty({ description: 'Giá (VNĐ)' })
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  price: number;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description: string;

  @ApiPropertyOptional({ description: 'Nhãn nổi bật, ví dụ "Phổ biến nhất"' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  tag?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  displayOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateConsultationPackageDto extends PartialType(
  CreateConsultationPackageDto,
) {}

export class UpdateDoctorConsultationDto {
  @ApiProperty()
  @IsBoolean()
  acceptsVideoConsultation: boolean;
}
