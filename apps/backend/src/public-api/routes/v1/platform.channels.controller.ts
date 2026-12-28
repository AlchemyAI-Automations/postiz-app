import { Body, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PlatformController } from '@gitroom/backend/public-api/platform/platform.controller';
import { PlatformChannelsService } from '@gitroom/backend/public-api/platform/platform.channels.service';
import { PlatformConnectionsService } from '@gitroom/backend/public-api/platform/platform.connections.service';
import { PlatformNetworksService } from '@gitroom/nestjs-libraries/platform/platform.networks.service';
import { CustomerNameDto } from '@gitroom/nestjs-libraries/dtos/integrations/customer.name.dto';
import { IntegrationNameDto } from '@gitroom/nestjs-libraries/dtos/integrations/integration.name.dto';
import { IntegrationTimeDto } from '@gitroom/nestjs-libraries/dtos/integrations/integration.time.dto';
import { PlugDto } from '@gitroom/nestjs-libraries/dtos/plugs/plug.dto';
import {
  ActivateDto,
  AuthorizeChannelDto,
  ChannelGroupDto,
  ChannelSettingsDto,
  ChooseOptionDto,
  ConfirmChannelDto,
  ConnectFieldsDto,
  MentionsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// Networks, connecting a channel and its settings, without the panel
@PlatformController()
export class PlatformChannelsController {
  constructor(
    private _networks: PlatformNetworksService,
    private _connections: PlatformConnectionsService,
    private _channels: PlatformChannelsService,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService
  ) {}

  @Get('/networks')
  async networks() {
    return { networks: await this._networks.list() };
  }

  @Get('/plugs')
  plugList() {
    return { plugs: this._integrationManager.getAllPlugs() };
  }

  @Put('/groups/:id')
  async renameGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() { name }: CustomerNameDto
  ) {
    await this._integrationService.updateCustomerName(org.id, id, name);
    return { id, name };
  }

  @Post('/integrations/authorize')
  @HttpCode(200)
  authorize(
    @GetOrgFromRequest() org: Organization,
    @Body() body: AuthorizeChannelDto
  ) {
    return this._connections.authorize(org, body);
  }

  @Post('/integrations/connect-fields')
  @HttpCode(200)
  connectFields(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ConnectFieldsDto
  ) {
    return this._connections.connectWithFields(org, body);
  }

  @Get('/integrations/:id')
  getChannel(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._channels.get(org.id, id);
  }

  @Post('/integrations/:id/confirm')
  @HttpCode(200)
  confirm(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ConfirmChannelDto
  ) {
    return this._connections.confirm(org, id, body.state);
  }

  @Get('/integrations/:id/options')
  async options(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return { options: await this._connections.options(org, id) };
  }

  @Post('/integrations/:id/options')
  @HttpCode(200)
  choose(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChooseOptionDto
  ) {
    return this._connections.choose(org, id, body.optionId);
  }

  @Put('/integrations/:id/name')
  async rename(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationNameDto
  ) {
    await this._channels.load(org.id, id);
    await this._integrationService.updateCustomName(org.id, id, body.name);
    return this._channels.get(org.id, id);
  }

  // Into the group with that name, created if needed, or out of its group
  @Put('/integrations/:id/group')
  async setGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() { name = '' }: ChannelGroupDto
  ) {
    await this._channels.load(org.id, id);
    await this._integrationService.updateOnCustomerName(org.id, id, name);
    return this._channels.get(org.id, id);
  }

  @Put('/integrations/:id/times')
  async setTimes(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: IntegrationTimeDto
  ) {
    await this._channels.load(org.id, id);
    await this._integrationService.setTimes(org.id, id, body);
    return this._channels.get(org.id, id);
  }

  @Put('/integrations/:id/settings')
  setSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChannelSettingsDto
  ) {
    return this._channels.setSettings(org.id, id, body.settings);
  }

  @Post('/integrations/:id/enable')
  @HttpCode(200)
  enable(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._channels.setEnabled(org, id, true);
  }

  @Post('/integrations/:id/disable')
  @HttpCode(200)
  disable(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._channels.setEnabled(org, id, false);
  }

  @Post('/integrations/:id/mentions')
  @HttpCode(200)
  mentions(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: MentionsDto
  ) {
    return this._channels.mentions(org, id, body.query);
  }

  @Get('/integrations/:id/plugs')
  plugs(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._channels.plugs(org.id, id);
  }

  @Post('/integrations/:id/plugs')
  @HttpCode(200)
  savePlug(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: PlugDto
  ) {
    return this._channels.savePlug(org.id, id, body);
  }

  @Put('/integrations/:id/plugs/:plugId/active')
  activatePlug(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Param('plugId') plugId: string,
    @Body() body: ActivateDto
  ) {
    return this._channels.activatePlug(org.id, id, plugId, body.active);
  }
}
