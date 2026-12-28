import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SuperAdminGuard } from '@gitroom/backend/services/auth/super.admin.guard';
import {
  PlatformExceptionFilter,
  PlatformNotFoundFilter,
} from '@gitroom/backend/public-api/platform/platform.exception.filter';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import {
  CreatePlatformOrganizationDto,
  ListPlatformOrganizationsDto,
  RenamePlatformOrganizationDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.organizations.dto';

// AlchemyAI: one organization per client of Creatia, only for the super admin
// organization. See alchemyai/PLATFORM_API.md
@ApiTags('Public API')
@Controller('/public/v1/organizations')
@UseGuards(SuperAdminGuard)
@UseFilters(PlatformExceptionFilter, PlatformNotFoundFilter)
export class PlatformOrganizationsController {
  constructor(private _organizations: PlatformOrganizationsService) {}

  @Post('/')
  @HttpCode(200)
  create(@Body() body: CreatePlatformOrganizationDto) {
    return this._organizations.create(body);
  }

  @Get('/')
  list(@Query() query: ListPlatformOrganizationsDto) {
    return this._organizations.list(query);
  }

  @Get('/:id')
  get(@Param('id') id: string) {
    return this._organizations.get(id);
  }

  @Put('/:id')
  rename(@Param('id') id: string, @Body() body: RenamePlatformOrganizationDto) {
    return this._organizations.rename(id, body.name);
  }

  @Post('/:id/pause')
  @HttpCode(200)
  pause(@Param('id') id: string) {
    return this._organizations.pause(id);
  }

  @Post('/:id/resume')
  @HttpCode(200)
  resume(@Param('id') id: string) {
    return this._organizations.resume(id);
  }

  @Delete('/:id')
  delete(@Param('id') id: string) {
    return this._organizations.delete(id);
  }
}
