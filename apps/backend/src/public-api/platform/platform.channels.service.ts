import { HttpException, Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { PlatformConnecting } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import { redactForClient } from '@gitroom/nestjs-libraries/platform/platform.post.error';
import { ChannelSettingDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';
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
      await this._integrationService.getIntegrationsList(orgId, true)
    ).find((integration) => integration.id === id);
    if (!channel) {
      throw platformError(404, 'Integration not found');
    }
    return channel;
  }

  async assertConfirmed(id: string) {
    if (!(await this._connecting.isConfirmed(id))) {
      throw platformError(
        409,
        'Confirm first who connected this channel',
        'not_confirmed'
      );
    }
  }

  needsSelection(channel: Awaited<ReturnType<PlatformChannelsService['load']>>) {
    return (
      channel.inBetweenSteps ||
      this._integrationService.needsPageSelection(
        channel,
        this._integrationManager.getSocialIntegration(channel.providerIdentifier)
      )
    );
  }

  async get(orgId: string, id: string) {
    const channel = await this.load(orgId, id);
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
      refreshNeeded: channel.refreshNeeded,
      inBetweenSteps: this.needsSelection(channel),
      tokenExpiration: channel.tokenExpiration,
      customer: channel.customer && {
        id: channel.customer.id,
        name: channel.customer.name,
      },
      time: JSON.parse(channel.postingTimes || '[]'),
      additionalSettings: JSON.parse(channel.additionalSettings || '[]'),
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

  // Only the values change, the settings themselves belong to the network
  async setSettings(orgId: string, id: string, settings: ChannelSettingDto[]) {
    const current: { title: string; value: unknown }[] = JSON.parse(
      (await this.load(orgId, id)).additionalSettings || '[]'
    );
    for (const { title, value } of settings) {
      const setting = current.find((own) => own.title === title);
      if (!setting) {
        throw platformError(400, `This channel has no setting called "${title}"`);
      }
      setting.value = value;
    }

    await this._integrationService.updateProviderSettings(
      orgId,
      id,
      JSON.stringify(current)
    );
    return this.get(orgId, id);
  }

  async mentions(org: Organization, id: string, query: string) {
    await this.load(org.id, id);
    await this.assertConfirmed(id);
    return this._panel.mentions(org, { id, name: 'mention', data: { query } });
  }

  async plugs(orgId: string, id: string) {
    const { providerIdentifier } = await this.load(orgId, id);
    const network = this._integrationManager
      .getAllPlugs()
      .find(({ identifier }) => identifier === providerIdentifier);
    const configured = await this._integrationService.getPlugsByIntegrationId(
      orgId,
      id
    );

    return {
      available: (network?.plugs || []) as any[],
      // the ones that are set on each post, in its settings. A channel of a
      // network that was turned off keeps existing
      internal: this._integrationManager.getSocialIntegration(providerIdentifier)
        ? this._panel.getInternalPlugs(providerIdentifier).internalPlugs
        : [],
      configured: configured.map((plug) => ({
        id: plug.id,
        func: plug.plugFunction,
        activated: plug.activated,
        fields: JSON.parse(plug.data || '[]'),
      })),
    };
  }

  async savePlug(orgId: string, id: string, { func, fields }: PlugDto) {
    const { available } = await this.plugs(orgId, id);
    const plug = available.find(({ methodName }) => methodName === func);
    if (!plug) {
      throw platformError(400, 'This network has no such plug');
    }

    await this._integrationService.createOrUpdatePlug(orgId, id, {
      func,
      fields: plug.fields.map(({ name, validation }: any) => {
        const value = fields.find((field) => field.name === name)?.value;
        if (value === undefined || !matchesDeclared(validation, value)) {
          throw platformError(400, `${name} is invalid`);
        }
        return { name, value };
      }),
    });
    return (await this.plugs(orgId, id)).configured.find(
      (saved) => saved.func === func
    );
  }

  async activatePlug(orgId: string, id: string, plugId: string, active: boolean) {
    const { configured } = await this.plugs(orgId, id);
    const plug = configured.find((current) => current.id === plugId);
    if (!plug) {
      throw platformError(404, 'Plug not found');
    }

    await this._integrationService.changePlugActivation(orgId, plugId, active);
    return { ...plug, activated: active };
  }

  // An error of the network is an answer for the person, not a failure of ours
  async onPlatform<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err: any) {
      if (err instanceof HttpException) {
        throw err;
      }
      // the account is unique in the organization
      if (err?.code === 'P2002') {
        throw platformError(
          409,
          'This account is already connected as another channel',
          'already_connected'
        );
      }
      throw platformError(
        400,
        redactForClient(err?.message || 'The network refused the request'),
        'network_error'
      );
    }
  }
}
