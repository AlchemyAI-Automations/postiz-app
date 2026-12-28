import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

// The bodies and queries of the platform API (alchemyai/PLATFORM_API.md)

class PageDto {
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
}

export class RenamePlatformOrganizationDto {
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, 200)
  name: string;
}

export class CreatePlatformOrganizationDto extends RenamePlatformOrganizationDto {
  // the id of the client in Creatia
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,200}$/, {
    message:
      'externalId must have 1 to 200 letters, numbers, dots, dashes, underscores or colons',
  })
  externalId: string;
}

export class ListPlatformOrganizationsDto extends PageDto {
  @IsOptional()
  @IsString()
  externalId?: string;
}

export class AuthorizeChannelDto {
  @IsString()
  integration: string;

  // the browser comes back here, see CREATIA_REDIRECT_ORIGINS
  @IsString()
  redirectUrl: string;

  // returned untouched, so the caller can tell that it started this connection
  @IsString()
  @Length(16, 512)
  state: string;

  // the id of the channel to connect again
  @IsOptional()
  @IsString()
  refresh?: string;
}

export class ConnectFieldsDto {
  @IsString()
  integration: string;

  @IsObject()
  fields: Record<string, string>;

  // minutes from UTC, for the default posting times of a new channel
  @IsOptional()
  @IsInt()
  @Min(-840)
  @Max(840)
  timezone?: number;

  // the id of the channel to connect again
  @IsOptional()
  @IsString()
  refresh?: string;
}

export class ConfirmChannelDto {
  // the one of the session that is open, not the one of the address
  @IsString()
  state: string;
}

export class ChooseOptionDto {
  @IsString()
  optionId: string;
}

export class ChannelGroupDto {
  @IsOptional()
  @IsString()
  @Length(1, 200)
  name?: string;
}

export class ChannelSettingDto {
  @IsString()
  title: string;

  @IsDefined()
  value: string | boolean | number;
}

export class ChannelSettingsDto {
  @IsArray()
  @ArrayMinSize(1)
  @Type(() => ChannelSettingDto)
  @ValidateNested({ each: true })
  settings: ChannelSettingDto[];
}

export class ActivateDto {
  @IsBoolean()
  active: boolean;
}

export class MentionsDto {
  @IsString()
  @Length(1, 200)
  query: string;
}

const states = ['QUEUE', 'PUBLISHED', 'ERROR', 'DRAFT'] as const;

// ?state=ERROR,PUBLISHED
const toList = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.split(',') : value;

export class ListPlatformPostsDto extends PageDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsDateString()
  updatedSince?: string;

  @IsOptional()
  @Transform(toList)
  @IsIn(states, { each: true })
  state?: (typeof states)[number][];

  @IsOptional()
  @Transform(toList)
  @IsString({ each: true })
  integration?: string[];

  @IsOptional()
  @IsString()
  group?: string;

  @IsOptional()
  @IsString()
  batch?: string;
}

export class ListPlatformPostChangesDto extends PageDto {
  // a date, or the cursor of the last answer
  @IsString()
  @MaxLength(200)
  since: string;
}

export class ChangePlatformPostDateDto {
  @IsDateString()
  date: string;

  @IsOptional()
  @IsBoolean()
  republish?: boolean;
}
