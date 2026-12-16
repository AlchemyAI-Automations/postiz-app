import {
  IsDefined,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
} from 'class-validator';
import { ValidUrlExtension } from '@gitroom/helpers/utils/valid.url.path';

// AlchemyAI: a file that already lives in an allowed bucket, registered
// without copying it. The allowed origins are checked by the service
export class UploadReferenceDto {
  @IsString()
  @IsDefined()
  @Validate(ValidUrlExtension)
  url: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}
