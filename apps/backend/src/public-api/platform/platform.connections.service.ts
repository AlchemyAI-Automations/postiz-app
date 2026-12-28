import { Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { GenerateAuthUrlResponse } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { NoAuthIntegrationsController } from '@gitroom/backend/api/routes/no.auth.integrations.controller';
import { withCallbackState } from '@gitroom/backend/public-api/platform/platform.connect.interceptor';
import { PlatformConnecting } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import { PlatformNetworksService } from '@gitroom/nestjs-libraries/platform/platform.networks.service';
import {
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
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// Connecting a channel without the panel. The connection itself is the one of
// the panel: OAuth ends in the same callback, and what connects without a
// redirect goes through the method behind that callback.
@Injectable()
export class PlatformConnectionsService {
  constructor(
    private _networks: PlatformNetworksService,
    private _session: PlatformConnectSession,
    private _channels: PlatformChannelsService,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _connecting: PlatformConnecting,
    private _panel: IntegrationsController,
    private _callback: NoAuthIntegrationsController
  ) {}

  private async network(identifier: string, type: 'oauth' | 'fields') {
    const network = (await this._networks.list()).find(
      (current) =>
        current.identifier === identifier &&
        current.type === type &&
        current.configured
    );
    if (!network) {
      throw platformError(
        400,
        'This network cannot be connected like this, see GET /networks',
        'network_not_available'
      );
    }
    return network;
  }

  // The account to connect again. A channel that never finished choosing its
  // page has none: it starts over as a new connection
  private async accountOf(orgId: string, integration: string, id?: string) {
    if (!id) {
      return undefined;
    }

    const channel = await this._channels.load(orgId, id);
    if (channel.providerIdentifier !== integration) {
      throw platformError(400, 'The channel to connect again is of another network');
    }
    return this._channels.needsSelection(channel)
      ? undefined
      : channel.internalId;
  }

  async authorize(org: Organization, body: AuthorizeChannelDto) {
    this._session.assertRedirectAllowed(body.redirectUrl);
    await this.network(body.integration, 'oauth');
    const refresh = await this.accountOf(org.id, body.integration, body.refresh);
    // the ones that nobody came back for, of any organization
    await this._connecting.discardUnconfirmed();

    const provider = this._integrationManager.getSocialIntegration(
      body.integration
    );
    const { url, state, codeVerifier } = await this._channels.onPlatform(
      async () => this.withStrongState(await provider.generateAuthUrl())
    );
    const isStarted = await this._session.start(state, {
      orgId: org.id,
      provider: provider.identifier,
      codeVerifier,
      refresh,
      redirectUrl: body.redirectUrl,
      state: body.state,
    });
    if (!isStarted) {
      throw platformError(503, 'The connection could not be started, try again');
    }
    return { url, expiresIn: CONNECT_TTL_SECONDS };
  }

  // The state proves that a callback is of this connection, and the ones of the
  // providers have six characters. X makes its own, the token of OAuth 1
  private withStrongState(auth: GenerateAuthUrlResponse) {
    if (new URL(auth.url).searchParams.get('state') !== auth.state) {
      if (auth.state.length < 20) {
        throw new Error('This network does not give a safe state');
      }
      return auth;
    }

    const state = makeSecureId(43);
    const own = `state=${encodeURIComponent(auth.state)}`;
    return { ...auth, state, url: auth.url.replace(own, `state=${state}`) };
  }

  // What the browser would post from the callback page, posted from here
  async connectWithFields(org: Organization, body: ConnectFieldsDto) {
    const { fields = [] } = await this.network(body.integration, 'fields');
    const values: Record<string, string> = {};
    for (const { key, label, validation, defaultValue } of fields) {
      const value = body.fields[key] ?? defaultValue;
      if (typeof value !== 'string' || !matchesDeclared(validation, value)) {
        throw platformError(400, `${label} is invalid`);
      }
      // the credentials of the other fields go to this address
      if (/^\s*http:/i.test(value)) {
        throw platformError(400, `${label} has to use https`, 'https_required');
      }
      values[key] = value;
    }

    const { id } = await withCallbackState(
      {
        orgId: org.id,
        codeVerifier: makeSecureId(10),
        refresh: await this.accountOf(org.id, body.integration, body.refresh),
      },
      (state) =>
        this._callback.connectSocialMedia(body.integration, {
          state,
          code: Buffer.from(JSON.stringify(values)).toString('base64'),
          timezone: String(body.timezone || ''),
        })
    );
    return this._channels.get(org.id, id);
  }

  // The answer to `status=connected` or `select`: nothing works before it
  async confirm(org: Organization, id: string, state: string) {
    const { providerIdentifier } = await this._channels.load(org.id, id);
    if (!(await this._connecting.confirm(org.id, id, state))) {
      throw platformError(
        409,
        'This channel was connected with another state, or more than a day ago',
        'state_mismatch'
      );
    }

    // the one that started with the connection did not find the channel
    await this._refreshIntegrationService
      .startRefreshWorkflow(
        org.id,
        id,
        this._integrationManager.getSocialIntegration(providerIdentifier)
      )
      .catch((err) => console.log(err));
    return this._channels.get(org.id, id);
  }

  // As the network gives them, with their tokens
  private async loadOptions(org: Organization, id: string): Promise<any[]> {
    const channel = await this._channels.load(org.id, id);
    await this._channels.assertConfirmed(id);
    if (!this._channels.needsSelection(channel)) {
      throw platformError(
        409,
        'This channel is already connected to its page or account',
        'selection_not_needed'
      );
    }

    const provider: any = this._integrationManager.getSocialIntegration(
      channel.providerIdentifier
    );
    const list = await this._channels.onPlatform(() =>
      this._panel.functionIntegration(org, {
        id,
        name: provider?.pages ? 'pages' : 'companies',
        data: {},
      })
    );
    // the panel answers false when the network refuses it
    if (!Array.isArray(list)) {
      throw platformError(
        409,
        'The network did not give the list, connect the channel again',
        'channel_reconnect_needed'
      );
    }
    return list;
  }

  async options(org: Organization, id: string) {
    return (await this.loadOptions(org, id)).map((option) => ({
      id: String(option.id),
      name: option.name ?? null,
      username: option.username ?? null,
      address: option.address ?? null,
      picture:
        option.picture?.data?.url ||
        (typeof option.picture === 'string' ? option.picture : null),
      // "not_granted": it was left out in the permissions of the platform
      disabledReason: option.disabledReason ?? null,
    }));
  }

  // Chosen from the list of that login, never an id that only the caller knows
  async choose(org: Organization, id: string, optionId: string) {
    const option = (await this.loadOptions(org, id)).find(
      (current) => String(current.id) === optionId
    );
    if (!option) {
      throw platformError(404, 'Option not found');
    }
    if (option.disabledReason) {
      throw platformError(
        400,
        'The permissions for this option were not granted, connect again and select it',
        'option_not_granted'
      );
    }

    await this._channels.onPlatform(() =>
      this._integrationService
        .saveProviderPage(org.id, id, {
          ...option,
          page: option.page ?? option.id,
        })
        .catch((err) => {
          // the unique id of the account in the organization
          throw err?.code === 'P2002'
            ? platformError(
                409,
                'This account is already connected as another channel',
                'already_connected'
              )
            : err;
        })
    );

    // A page that already was a channel keeps that channel, with its posts,
    // and the one of this connection disappears: the id can be another one
    const channel = await this._integrationService.getIntegrationByInternalId(
      org.id,
      optionId
    );
    return this._channels.get(org.id, channel?.id || id);
  }
}
