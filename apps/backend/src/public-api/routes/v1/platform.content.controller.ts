import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import {
  PlatformExceptionFilter,
  PlatformNotFoundFilter,
} from '@gitroom/backend/public-api/platform/platform.exception.filter';
import { PlatformContentService } from '@gitroom/backend/public-api/platform/platform.content.service';
import { ShortlinkPreferenceDto } from '@gitroom/nestjs-libraries/dtos/settings/shortlink-preference.dto';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';
import { SignatureDto } from '@gitroom/nestjs-libraries/dtos/signature/signature.dto';
import { AutopostDto } from '@gitroom/nestjs-libraries/dtos/autopost/autopost.dto';
import {
  OnlyURL,
  WebhooksDto,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { ActivateDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.channels.dto';

// AlchemyAI: what an organization keeps besides its posts. See
// alchemyai/PLATFORM_API.md
@ApiTags('Public API')
@Controller('/public/v1')
@UseFilters(PlatformExceptionFilter, PlatformNotFoundFilter)
export class PlatformContentController {
  constructor(
    private _content: PlatformContentService,
    private _organizationService: OrganizationService
  ) {}

  @Get('/tags')
  async tags(@GetOrgFromRequest() org: Organization) {
    return { tags: await this._content.tags(org.id) };
  }

  @Post('/tags')
  createTag(@GetOrgFromRequest() org: Organization, @Body() body: CreateTagDto) {
    return this._content.createTag(org.id, body);
  }

  @Put('/tags/:id')
  editTag(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: CreateTagDto
  ) {
    return this._content.editTag(org.id, id, body);
  }

  @Delete('/tags/:id')
  deleteTag(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._content.deleteTag(org.id, id);
  }

  @Get('/sets')
  async sets(@GetOrgFromRequest() org: Organization) {
    return { sets: await this._content.sets(org.id) };
  }

  @Post('/sets')
  createSet(@GetOrgFromRequest() org: Organization, @Body() body: SetsDto) {
    return this._content.saveSet(org.id, body);
  }

  @Put('/sets/:id')
  updateSet(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: SetsDto
  ) {
    return this._content.saveSet(org.id, body, id);
  }

  @Delete('/sets/:id')
  deleteSet(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._content.deleteSet(org.id, id);
  }

  @Get('/signatures')
  async signatures(@GetOrgFromRequest() org: Organization) {
    return { signatures: await this._content.signatures(org.id) };
  }

  @Get('/signatures/default')
  defaultSignature(@GetOrgFromRequest() org: Organization) {
    return this._content.defaultSignature(org.id);
  }

  @Post('/signatures')
  createSignature(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SignatureDto
  ) {
    return this._content.saveSignature(org.id, body);
  }

  @Put('/signatures/:id')
  updateSignature(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: SignatureDto
  ) {
    return this._content.saveSignature(org.id, body, id);
  }

  @Delete('/signatures/:id')
  deleteSignature(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._content.deleteSignature(org.id, id);
  }

  @Get('/autoposts')
  async autoposts(@GetOrgFromRequest() org: Organization) {
    return { autoposts: await this._content.autoposts(org.id) };
  }

  @Post('/autoposts')
  @CheckPolicies([AuthorizationActions.Create, Sections.WEBHOOKS])
  createAutopost(
    @GetOrgFromRequest() org: Organization,
    @Body() body: AutopostDto
  ) {
    return this._content.saveAutopost(org.id, body);
  }

  @Post('/autoposts/test-feed')
  @HttpCode(200)
  testFeed(@Body() body: OnlyURL) {
    return this._content.testFeed(body.url);
  }

  @Put('/autoposts/:id')
  updateAutopost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: AutopostDto
  ) {
    return this._content.saveAutopost(org.id, body, id);
  }

  @Put('/autoposts/:id/active')
  activateAutopost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ActivateDto
  ) {
    return this._content.activateAutopost(org.id, id, body.active);
  }

  @Delete('/autoposts/:id')
  deleteAutopost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._content.deleteAutopost(org.id, id);
  }

  @Get('/webhooks')
  async webhooks(@GetOrgFromRequest() org: Organization) {
    return { webhooks: await this._content.webhooks(org.id) };
  }

  @Post('/webhooks')
  @CheckPolicies([AuthorizationActions.Create, Sections.WEBHOOKS])
  createWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: WebhooksDto
  ) {
    return this._content.saveWebhook(org.id, body);
  }

  @Put('/webhooks/:id')
  updateWebhook(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: WebhooksDto
  ) {
    return this._content.saveWebhook(org.id, body, id);
  }

  @Delete('/webhooks/:id')
  deleteWebhook(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._content.deleteWebhook(org.id, id);
  }

  @Post('/webhooks/:id/test')
  @HttpCode(200)
  testWebhook(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._content.testWebhook(org.id, id);
  }

  @Get('/settings/shortlink')
  shortlink(@GetOrgFromRequest() org: Organization) {
    return this._organizationService.getShortlinkPreference(org.id);
  }

  @Put('/settings/shortlink')
  async updateShortlink(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ShortlinkPreferenceDto
  ) {
    const { shortlink } =
      await this._organizationService.updateShortlinkPreference(
        org.id,
        body.shortlink
      );
    return { shortlink };
  }
}
