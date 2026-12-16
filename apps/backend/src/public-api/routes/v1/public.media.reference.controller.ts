import {
  BadRequestException,
  Body,
  Controller,
  HttpException,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { UploadReferenceDto } from '@gitroom/nestjs-libraries/dtos/media/upload.reference.dto';

// AlchemyAI: own route of the fork, kept apart from the upstream public
// controller so a sync does not touch it (see ALCHEMYAI.md)
@ApiTags('Public API')
@Controller('/public/v1')
export class PublicMediaReferenceController {
  constructor(private _mediaService: MediaService) {}

  // Registers a file that already lives in an allowed bucket as media of the
  // organization, without downloading or copying it
  @Post('/upload-by-reference')
  async uploadByReference(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UploadReferenceDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    try {
      return await this._mediaService.saveReference(
        org.id,
        body.url,
        body.name
      );
    } catch (err) {
      // Validation failures keep the { msg } error shape of upload-from-url
      if (err instanceof BadRequestException) {
        throw new HttpException({ msg: err.message }, 400);
      }
      throw err;
    }
  }
}
