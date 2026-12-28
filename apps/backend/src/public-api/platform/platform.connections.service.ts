import { HttpException, Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { NoAuthIntegrationsController } from '@gitroom/backend/api/routes/no.auth.integrations.controller';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import {
  NetworkType,
  PlatformNetworksService,
} from '@gitroom/nestjs-libraries/platform/platform.networks.service';
import {
  ChannelOption,
  CONNECT_TTL_SECONDS,
  PlatformConnectSession,
} from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import {
  matchesDeclared,
  PlatformChannelsService,
} from '@gitroom/backend/public-api/platform/platform.channels.service';
import {
  AuthorizeChannelDto,
  ConnectFieldsDto,
  StartTelegramDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.connections.dto';

const TELEGRAM_TTL_SECONDS = 900;

type TelegramSession = {
  orgId: string;
  word: string;
  offset?: number;
  timezone?: number;
  refresh?: string;
};

// Connecting a channel without the panel. The connection itself is the one of
// the panel: OAuth ends in the same callback, and what connects without a
// redirect goes through the method behind that callback.
@Injectable()
export class PlatformConnectionsService {
  constructor(
    private _organizations: PlatformOrganizationsService,
    private _networks: PlatformNetworksService,
    private _session: PlatformConnectSession,
    private _channels: PlatformChannelsService,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _panel: IntegrationsController,
    private _callback: NoAuthIntegrationsController
  ) {}

  private async network(identifier: string, type: NetworkType) {
    const network = await this._networks.get(identifier);
    if (!network) {
      throw new HttpException(
        { msg: 'This network is not available', code: 'network_not_available' },
        400
      );
    }

    if (network.type !== type) {
      throw new HttpException(
        {
          msg: `This network connects with "${network.type}", not with "${type}"`,
          code: 'wrong_connection_type',
        },
        400
      );
    }

    if (!network.configured) {
      throw new HttpException(
        {
          msg: 'The application of this network has no credentials yet',
          code: 'network_not_configured',
        },
        400
      );
    }
    return network;
  }

  // The channel to connect again. One that never finished choosing its page
  // has no page to go back to: it starts over as a new connection
  private async reconnected(orgId: string, integration: string, id?: string) {
    if (!id) {
      return undefined;
    }

    const channel = await this._channels.load(orgId, id);
    if (channel.providerIdentifier !== integration) {
      throw new HttpException(
        { msg: 'The channel to connect again is of another network' },
        400
      );
    }
    return this._channels.needsSelection(channel) ? undefined : channel;
  }

  async authorize(org: Organization, body: AuthorizeChannelDto) {
    await this._organizations.assertCanConnect(org.id);
    this._session.assertRedirectAllowed(body.redirectUrl);
    await this.network(body.integration, 'oauth');
    const channel = await this.reconnected(
      org.id,
      body.integration,
      body.refresh
    );

    // a network being replaced by another one (MIGRATE_PROVIDERS) reconnects
    // through the new one, like in the panel
    const provider = this._integrationManager.getSocialIntegration(
      (channel &&
        this._integrationManager.getMigrationTarget(body.integration)) ||
        body.integration
    );
    const { url, state, codeVerifier } = await this._channels.onPlatform(() =>
      provider.generateAuthUrl()
    );

    // the keys that the callback of the panel reads
    await this.saveCallbackState(state, org.id, {
      login: codeVerifier,
      refresh: channel?.internalId,
    });
    await this._session.start(state, {
      integration: body.integration,
      redirectUrl: body.redirectUrl,
      state: body.state,
    });

    return { url, expiresIn: CONNECT_TTL_SECONDS };
  }

  private async saveCallbackState(
    state: string,
    orgId: string,
    { login, refresh }: { login?: string; refresh?: string }
  ) {
    for (const [key, value] of Object.entries({
      organization: orgId,
      login,
      refresh,
    })) {
      if (value) {
        await ioRedis.set(`${key}:${state}`, value, 'EX', CONNECT_TTL_SECONDS);
      }
    }
  }

  // The networks that connect without a redirect: what the browser would post
  // from the callback page, posted from here
  private async connectWithCode(
    org: Organization,
    integration: string,
    code: string,
    options: { timezone?: number; refresh?: string }
  ) {
    const channel = await this.reconnected(
      org.id,
      integration,
      options.refresh
    );
    const state = makeSecureId(32);
    await this.saveCallbackState(state, org.id, {
      login: makeSecureId(10),
      refresh: channel?.internalId,
    });

    const { id } = await this._callback.connectSocialMedia(integration, {
      state,
      code,
      timezone: String(options.timezone || ''),
    });
    return this._channels.get(org.id, id);
  }

  async connectWithFields(org: Organization, body: ConnectFieldsDto) {
    await this._organizations.assertCanConnect(org.id);
    const { fields = [] } = await this.network(body.integration, 'fields');

    const values: Record<string, string> = {};
    for (const { key, label, validation, defaultValue } of fields) {
      const value = body.fields[key] ?? defaultValue;
      if (typeof value !== 'string' || !matchesDeclared(validation, value)) {
        throw new HttpException({ msg: `${label} is invalid`, field: key }, 400);
      }
      values[key] = value;
    }

    return this.connectWithCode(
      org,
      body.integration,
      Buffer.from(JSON.stringify(values)).toString('base64'),
      body
    );
  }

  // Telegram has no sign in: a word that only this organization knows is sent
  // from the chat, which proves that whoever connects it can write there
  async startTelegram(org: Organization, body: StartTelegramDto) {
    await this._organizations.assertCanConnect(org.id);
    await this.network('telegram', 'code');
    await this.reconnected(org.id, 'telegram', body.refresh);

    const token = makeSecureId(32);
    const word = makeSecureId(10);
    await this.saveTelegram(token, {
      orgId: org.id,
      word,
      timezone: body.timezone,
      refresh: body.refresh,
    });

    return {
      token,
      botName: process.env.TELEGRAM_BOT_NAME,
      command: `/connect ${word}`,
      expiresIn: TELEGRAM_TTL_SECONDS,
    };
  }

  private saveTelegram(token: string, session: TelegramSession) {
    return ioRedis.set(
      `platformTelegram:${token}`,
      JSON.stringify(session),
      'EX',
      TELEGRAM_TTL_SECONDS
    );
  }

  async checkTelegram(org: Organization, token: string) {
    await this._organizations.assertCanConnect(org.id);
    const session: TelegramSession | null = JSON.parse(
      (await ioRedis.get(`platformTelegram:${token}`)) || 'null'
    );
    if (!session || session.orgId !== org.id) {
      throw new HttpException(
        { msg: 'This connection expired, start again', code: 'link_expired' },
        404
      );
    }

    const telegram = this._integrationManager.getSocialIntegration(
      'telegram'
    ) as unknown as TelegramProvider;
    const { chatId, lastChatId }: { chatId?: number; lastChatId?: number } =
      await this._channels.onPlatform(() =>
        telegram.getBotId({ word: session.word, id: session.offset })
      );

    if (!chatId) {
      if (lastChatId) {
        await this.saveTelegram(token, { ...session, offset: lastChatId });
      }
      return { status: 'waiting' };
    }

    await ioRedis.del(`platformTelegram:${token}`);
    return {
      status: 'connected',
      integration: await this.connectWithCode(
        org,
        'telegram',
        String(chatId),
        session
      ),
    };
  }

  private async loadOptions(org: Organization, id: string) {
    const channel = await this._channels.load(org.id, id);
    if (!channel.inBetweenSteps && !this._channels.needsSelection(channel)) {
      throw new HttpException(
        {
          msg: 'This channel is already connected to its page or account',
          code: 'selection_not_needed',
        },
        409
      );
    }

    const saved = await this._session.getOptions(id);
    if (saved) {
      return saved;
    }

    const provider = this._integrationManager.getSocialIntegration(
      channel.providerIdentifier
    ) as SocialProvider & Record<string, unknown>;
    const method = ['pages', 'companies'].find(
      (name) => typeof provider?.[name] === 'function'
    );
    const list =
      method &&
      (await this._panel.functionIntegration(org, {
        id,
        name: method,
        data: {},
      }));

    // the panel answers false when the login does not work anymore
    if (!Array.isArray(list)) {
      throw new HttpException(
        {
          msg: 'The network did not give the list, connect the channel again',
          code: 'channel_reconnect_needed',
        },
        409
      );
    }
    return this._session.saveOptions(id, list);
  }

  private describeOption(option: ChannelOption) {
    const picture = option.picture as any;
    return {
      id: String(option.id),
      name: option.name ?? null,
      username: option.username ?? null,
      address: option.address ?? null,
      picture:
        (typeof picture === 'string' ? picture : picture?.data?.url) || null,
      // "not_granted": it was left out in the permissions of the platform
      disabledReason: option.disabledReason ?? null,
    };
  }

  async options(org: Organization, id: string) {
    return {
      options: (await this.loadOptions(org, id)).map(this.describeOption),
    };
  }

  // Chosen from the list of that login, never an id that only the caller knows
  async choose(org: Organization, id: string, optionId: string) {
    await this._organizations.assertCanConnect(org.id);
    const option = (await this.loadOptions(org, id)).find(
      (current) => String(current.id) === optionId
    );
    if (!option) {
      throw new HttpException({ msg: 'Option not found' }, 404);
    }

    if (option.disabledReason) {
      throw new HttpException(
        {
          msg: 'The permissions for this option were not granted, connect again and select it',
          code: 'option_not_granted',
        },
        400
      );
    }

    await this._channels.onPlatform(() =>
      this._integrationService.saveProviderPage(org.id, id, {
        ...option,
        page: option.page ?? option.id,
      })
    );
    await this._session.clearOptions(id);

    // A page that already was a channel keeps that channel, with its posts,
    // and the one of this connection disappears: the id can be another one
    const channel = await this._integrationService.getIntegrationByInternalId(
      org.id,
      optionId
    );
    return this._channels.get(org.id, channel?.id || id);
  }
}
