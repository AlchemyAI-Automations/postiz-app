import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ChannelNicknameDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  picture?: string;
}

// `group` moves the channel to a group that exists, `name` to the group with
// that name (created when it does not exist), none of them takes it out
export class ChannelGroupDto {
  @IsOptional()
  @IsString()
  group?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;
}

export class ChannelSettingDto {
  @IsDefined()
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
  @IsDefined()
  @IsBoolean()
  active: boolean;
}

export class MentionsDto {
  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  query: string;
}
