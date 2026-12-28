import { HttpException, Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { PlatformConnecting } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { connectionState } from '@gitroom/nestjs-libraries/platform/platform.connection.state';
import { redactForClient } from '@gitroom/nestjs-libraries/platform/platform.post.error';
import {
  ChannelGroupDto,
  ChannelNicknameDto,
  ChannelSettingDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.channels.dto';
import { PlugDto } from '@gitroom/nestjs-libraries/dtos/plugs/plug.dto';

// "/^\d+$/g" as the providers declare the validation of a field
export const matchesDeclared = (validation: string | undefined, value: string) => {
  const parts = (validation || '').split('/');
  if (parts.length < 3) {
    return true;
  }
  const flags = parts.pop();
  return new RegExp(parts.slice(1).join('/'), flags).test(value);
};

// What the panel does with a channel. Where upstream keeps the logic in its
// panel controller, that same controller runs it (it is a provider of the
// module), always after checking that the channel is of the organization.
@Injectable()
export class PlatformChannelsService {
  constructor(
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _connecting: PlatformConnecting,
    private _panel: IntegrationsController
  ) {}

  // Without the tokens. A deleted channel is not found
  async load(orgId: string, id: string) {
    const channel = (
      await this._integrationService.getIntegrationsList(orgId)
    ).find((integration) => integration.id === id);

    if (!channel) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }
    return channel;
  }

  async assertConfirmed(id: string) {
    if (!(await this._connecting.isConfirmed(id))) {
      throw new HttpException(
        {
          msg: 'Confirm first who connected this channel',
          code: 'not_confirmed',
        },
        409
      );
    }
  }

  needsSelection(channel: Awaited<ReturnType<PlatformChannelsService['load']>>) {
    return this._integrationService.needsPageSelection(
      channel,
      this._integrationManager.getSocialIntegration(channel.providerIdentifier)
    );
  }

  async get(orgId: string, id: string) {
    const channel = await this.load(orgId, id);
    const provider = this._integrationManager.getSocialIntegration(
      channel.providerIdentifier
    );

    return {
      id: channel.id,
      name: channel.customName || channel.name,
      originalName: channel.name,
      identifier: channel.providerIdentifier,
      // the id of the account on the network
      internalId: channel.internalId,
      profile: channel.profile,
      picture: channel.picture,
      disabled: channel.disabled,
      confirmed: await this._connecting.isConfirmed(channel.id),
      ...connectionState(channel, this.needsSelection(channel)),
      customer: channel.customer
        ? { id: channel.customer.id, name: channel.customer.name }
        : null,
      time: JSON.parse(channel.postingTimes || '[]'),
      additionalSettings: JSON.parse(channel.additionalSettings || '[]'),
      canChangeNickname: !!provider?.changeNickname,
      canChangePicture: !!provider?.changeProfilePicture,
      createdAt: channel.createdAt,
    };
  }

  async setEnabled(org: Organization, id: string, enabled: boolean) {
    await this.load(org.id, id);
    await this.assertConfirmed(id);
    await (enabled
      ? this._panel.enableChannel(org, id)
      : this._panel.disableChannel(org, id));
    return this.get(org.id, id);
  }

  async rename(orgId: string, id: string, name: string) {
    await this.load(orgId, id);
    await this._integrationService.updateCustomName(orgId, id, name);
    return this.get(orgId, id);
  }

  async setNickname(org: Organization, id: string, body: ChannelNicknameDto) {
    const { canChangeNickname, canChangePicture } = await this.get(org.id, id);
    if (
      !(body.name && canChangeNickname) &&
      !(body.picture && canChangePicture)
    ) {
      throw new HttpException(
        { msg: 'This network does not allow that change' },
        400
      );
    }

    await this.onPlatform(() =>
      this._panel.setNickname(org, id, {
        name: body.name || '',
        picture: body.picture || '',
      })
    );
    return this.get(org.id, id);
  }

  async setGroup(orgId: string, id: string, { group, name }: ChannelGroupDto) {
    await this.load(orgId, id);
    if (group) {
      const groups = await this._integrationService.customers(orgId);
      if (!groups.some((customer) => customer.id === group)) {
        throw new HttpException({ msg: 'Group not found' }, 404);
      }
      await this._integrationService.updateIntegrationGroup(orgId, id, group);
    } else {
      await this._integrationService.updateOnCustomerName(
        orgId,
        id,
        name || ''
      );
    }
    return this.get(orgId, id);
  }

  // Only the values change, the settings themselves belong to the network
  async setSettings(orgId: string, id: string, settings: ChannelSettingDto[]) {
    const current: { title: string; value: unknown }[] = JSON.parse(
      (await this.load(orgId, id)).additionalSettings || '[]'
    );

    const unknown = settings.find(
      ({ title }) => !current.some((setting) => setting.title === title)
    );
    if (unknown) {
      throw new HttpException(
        { msg: `This channel has no setting called "${unknown.title}"` },
        400
      );
    }

    await this._integrationService.updateProviderSettings(
      orgId,
      id,
      JSON.stringify(
        current.map((setting) => ({
          ...setting,
          value:
            settings.find(({ title }) => title === setting.title)?.value ??
            setting.value,
        }))
      )
    );
    return this.get(orgId, id);
  }

  async mentions(org: Organization, id: string, query: string) {
    await this.load(org.id, id);
    return this._panel.mentions(org, { id, name: 'mention', data: { query } });
  }

  private availablePlugs(identifier: string): any[] {
    return (
      this._integrationManager
        .getAllPlugs()
        .find((network) => network.identifier === identifier)?.plugs || []
    );
  }

  private internalPlugs(identifier: string): any[] {
    // a channel of a network that was turned off keeps existing
    if (!this._integrationManager.getSocialIntegration(identifier)) {
      return [];
    }

    return this._integrationManager
      .getInternalPlugs(identifier)
      .internalPlugs.map((plug: any) => ({
        ...plug,
        fields: (plug.fields || []).map((field: any) => ({
          ...field,
          validation: field.validation?.toString(),
        })),
      }));
  }

  async plugs(orgId: string, id: string) {
    const { providerIdentifier } = await this.load(orgId, id);
    const configured = await this._integrationService.getPlugsByIntegrationId(
      orgId,
      id
    );

    return {
      available: this.availablePlugs(providerIdentifier),
      // the ones that are set on each post, in its settings
      internal: this.internalPlugs(providerIdentifier),
      configured: configured.map((plug) => ({
        id: plug.id,
        func: plug.plugFunction,
        activated: plug.activated,
        fields: JSON.parse(plug.data || '[]'),
      })),
    };
  }

  async savePlug(orgId: string, id: string, body: PlugDto) {
    const { providerIdentifier } = await this.load(orgId, id);
    const plug = this.availablePlugs(providerIdentifier).find(
      ({ methodName }) => methodName === body.func
    );
    if (!plug) {
      throw new HttpException({ msg: 'This network has no such plug' }, 400);
    }

    const fields = (plug.fields as any[]).map(({ name, validation }) => {
      const value = body.fields.find((field) => field.name === name)?.value;
      if (value === undefined || !matchesDeclared(validation, value)) {
        throw new HttpException({ msg: `${name} is invalid`, field: name }, 400);
      }
      return { name, value };
    });

    await this._integrationService.createOrUpdatePlug(orgId, id, {
      func: body.func,
      fields,
    });
    return (await this.plugs(orgId, id)).configured.find(
      ({ func }) => func === body.func
    );
  }

  async activatePlug(orgId: string, id: string, plugId: string, active: boolean) {
    await this.load(orgId, id);
    const { configured } = await this.plugs(orgId, id);
    const plug = configured.find((current) => current.id === plugId);
    if (!plug) {
      throw new HttpException({ msg: 'Plug not found' }, 404);
    }

    await this._integrationService.changePlugActivation(orgId, plugId, active);
    return { ...plug, activated: active };
  }

  // An error of the network is an answer for the person, not a failure of ours
  async onPlatform<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      throw new HttpException(
        {
          msg: redactForClient(
            String((err as Error)?.message || 'The network refused the request')
          ),
          code: 'network_error',
        },
        400
      );
    }
  }
}
