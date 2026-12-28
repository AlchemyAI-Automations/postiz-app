import {
  Body,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { PlatformController } from '@gitroom/backend/public-api/platform/platform.controller';
import {
  contentKinds,
  PlatformContentService,
} from '@gitroom/backend/public-api/platform/platform.content.service';
import { ShortlinkPreferenceDto } from '@gitroom/nestjs-libraries/dtos/settings/shortlink-preference.dto';
import { OnlyURL } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { ActivateDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// /tags, /sets, /signatures, /autoposts and /webhooks work the same
const lists = contentKinds.map((kind) => `/${kind}`);
const items = contentKinds.map((kind) => `/${kind}/:id`);
const kindOf = ({ path }: Request) =>
  contentKinds.find((kind) => path.split('/')[3] === kind)!;

@PlatformController()
export class PlatformContentController {
  constructor(
    private _content: PlatformContentService,
    private _autopostService: AutopostService,
    private _organizationService: OrganizationService
  ) {}

  @Get(lists)
  async list(@GetOrgFromRequest() org: Organization, @Req() request: Request) {
    const kind = kindOf(request);
    return { [kind]: await this._content.list(org.id, kind) };
  }

  @Post(lists)
  create(
    @GetOrgFromRequest() org: Organization,
    @Req() request: Request,
    @Body() body: unknown
  ) {
    return this._content.save(org.id, kindOf(request), body);
  }

  @Put(items)
  update(
    @GetOrgFromRequest() org: Organization,
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    return this._content.save(org.id, kindOf(request), body, id);
  }

  @Delete(items)
  delete(
    @GetOrgFromRequest() org: Organization,
    @Req() request: Request,
    @Param('id') id: string
  ) {
    return this._content.delete(org.id, kindOf(request), id);
  }

  @Post('/autoposts/test-feed')
  @HttpCode(200)
  testFeed(@Body() body: OnlyURL) {
    return this._autopostService.loadXML(body.url);
  }

  @Put('/autoposts/:id/active')
  activateAutopost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ActivateDto
  ) {
    return this._content.activateAutopost(org.id, id, body.active);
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
    @Body() { shortlink }: ShortlinkPreferenceDto
  ) {
    await this._organizationService.updateShortlinkPreference(org.id, shortlink);
    return { shortlink };
  }
}
