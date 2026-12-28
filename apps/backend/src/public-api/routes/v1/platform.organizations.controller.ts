import {
  Body,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SuperAdminGuard } from '@gitroom/backend/services/auth/super.admin.guard';
import { PlatformController } from '@gitroom/backend/public-api/platform/platform.controller';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import { PlatformPostsService } from '@gitroom/nestjs-libraries/platform/platform.posts.service';
import {
  CreatePlatformOrganizationDto,
  ListPlatformOrganizationsDto,
  ListPlatformPostChangesDto,
  RenamePlatformOrganizationDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// One organization per client of Creatia, and what happens in all of them.
// Only for the super admin organization
@PlatformController()
@UseGuards(SuperAdminGuard)
export class PlatformOrganizationsController {
  constructor(
    private _organizations: PlatformOrganizationsService,
    private _posts: PlatformPostsService
  ) {}

  @Post('/organizations')
  @HttpCode(200)
  create(@Body() body: CreatePlatformOrganizationDto) {
    return this._organizations.create(body);
  }

  @Get('/organizations')
  list(@Query() query: ListPlatformOrganizationsDto) {
    return this._organizations.list(query);
  }

  @Get('/organizations/:id')
  get(@Param('id') id: string) {
    return this._organizations.get(id);
  }

  @Put('/organizations/:id')
  rename(@Param('id') id: string, @Body() body: RenamePlatformOrganizationDto) {
    return this._organizations.rename(id, body.name);
  }

  @Delete('/organizations/:id')
  delete(@Param('id') id: string) {
    return this._organizations.delete(id);
  }

  @Get('/platform/posts/changes')
  changes(@Query() query: ListPlatformPostChangesDto) {
    return this._posts.changes(query);
  }

  @Get('/platform/channels/attention')
  async attention() {
    return { channels: await this._organizations.channelsThatNeedAttention() };
  }
}
