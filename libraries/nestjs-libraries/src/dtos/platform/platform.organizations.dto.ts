import {
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class RenamePlatformOrganizationDto {
  @IsDefined()
  @IsString()
  @Transform(trim)
  @Matches(/\S/, { message: 'name should not be empty' })
  @MaxLength(200)
  name: string;
}

export class CreatePlatformOrganizationDto extends RenamePlatformOrganizationDto {
  // the id of the client in Creatia
  @IsDefined()
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,200}$/, {
    message:
      'externalId must have 1 to 200 letters, numbers, dots, dashes, underscores or colons',
  })
  externalId: string;
}

export class ListPlatformOrganizationsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  externalId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeDeleted?: 'true' | 'false';
}
