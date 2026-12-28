import {
  IsDefined,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

export class AuthorizeChannelDto {
  @IsDefined()
  @IsString()
  integration: string;

  // the browser comes back here, see CREATIA_REDIRECT_ORIGINS
  @IsDefined()
  @IsString()
  redirectUrl: string;

  // returned untouched, so the caller can tell that it started this connection
  @IsDefined()
  @IsString()
  @Length(16, 512)
  state: string;

  // the id of the channel to connect again
  @IsOptional()
  @IsString()
  refresh?: string;
}

class ChannelTimezoneDto {
  // minutes from UTC, for the default posting times of a new channel
  @IsOptional()
  @IsInt()
  @Min(-840)
  @Max(840)
  timezone?: number;

  @IsOptional()
  @IsString()
  refresh?: string;
}

export class ConnectFieldsDto extends ChannelTimezoneDto {
  @IsDefined()
  @IsString()
  integration: string;

  @IsDefined()
  @IsObject()
  fields: Record<string, string>;
}

export class StartTelegramDto extends ChannelTimezoneDto {}

export class CheckTelegramDto {
  @IsDefined()
  @IsString()
  token: string;
}

export class ChooseOptionDto {
  @IsDefined()
  @IsString()
  optionId: string;
}
