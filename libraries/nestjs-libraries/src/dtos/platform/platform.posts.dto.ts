import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

const states = ['QUEUE', 'PUBLISHED', 'ERROR', 'DRAFT'] as const;

// ?state=ERROR,PUBLISHED
const list = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : value;

export class ListPlatformPostsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @Transform(list)
  @IsArray()
  @IsIn(states, { each: true })
  state?: (typeof states)[number][];

  @IsOptional()
  @Transform(list)
  @IsArray()
  @IsString({ each: true })
  integration?: string[];

  @IsOptional()
  @IsString()
  group?: string;

  @IsOptional()
  @IsString()
  batch?: string;
}

export class ListPlatformPostChangesDto {
  @IsOptional()
  @IsDateString()
  since?: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ChangePlatformPostDateDto {
  @IsDefined()
  @IsDateString()
  date: string;

  @IsOptional()
  @IsBoolean()
  republish?: boolean;
}
