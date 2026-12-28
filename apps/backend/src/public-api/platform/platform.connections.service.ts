import { HttpException, Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import {
  GenerateAuthUrlResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { NoAuthIntegrationsController } from '@gitroom/backend/api/routes/no.auth.integrations.controller';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import {
  AuthorizationActions,
  Sections,
  SubscriptionException,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { withCallbackState } from '@gitroom/backend/public-api/platform/platform.connect.interceptor';
import { PlatformConnecting } from '@gitroom/nestjs-libraries/platform/platform.connecting';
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
} from '@gitroom/nestjs-libraries/dtos/platform/platform.connections.dto';

// A state is what proves that a callback is of this connection. The ones that
// the providers make have six characters.
const STATE_LENGTH = 43;
const MIN_FOREIGN_STATE_LENGTH = 20;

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
    private _permissionsService: PermissionsService,
    private _connecting: PlatformConnecting,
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

  // The limit of channels of the plan. The policy guard of the panel leaves out
  // every path with "/auth" in it, and it cannot tell a reconnection
  private async assertPlanAllows(org: Organization, refresh?: string) {
    const ability = await this._permissionsService.check(
      org.id,
      org.createdAt,
      'USER',
      [[AuthorizationActions.Create, Sections.CHANNEL]],
      refresh
    );
    if (!ability.can(AuthorizationActions.Create, Sections.CHANNEL)) {
      throw new SubscriptionException({
        section: Sections.CHANNEL,
        action: AuthorizationActions.Create,
      });
    }
  }

  async authorize(org: Organization, body: AuthorizeChannelDto) {
    await this._organizations.assertCanConnect(org.id);
    this._session.assertRedirectAllowed(body.redirectUrl);
    await this.network(body.integration, 'oauth');
    // MIGRATE_PROVIDERS moves a channel to another network outside of the
    // transaction that connects it: the panel does it, a client does not
    if (this._integrationManager.getMigrationTarget(body.integration)) {
      throw new HttpException(
        {
          msg: 'This network is being replaced by another one, connect that one as a new channel',
          code: 'network_replaced',
        },
        409
      );
    }
    const channel = await this.reconnected(
      org.id,
      body.integration,
      body.refresh
    );
    await this.assertPlanAllows(org, channel?.internalId);

    const provider = this._integrationManager.getSocialIntegration(
      body.integration
    );
    const { url, state, codeVerifier } = await this._channels.onPlatform(
      async () => this.withStrongState(await provider.generateAuthUrl())
    );

    const isStarted = await this._session.start(
      state,
      {
        orgId: org.id,
        provider: provider.identifier,
        codeVerifier,
        refresh: channel?.internalId,
      },
      {
        integration: body.integration,
        redirectUrl: body.redirectUrl,
        state: body.state,
      }
    );
    if (!isStarted) {
      throw new HttpException(
        { msg: 'The connection could not be started, try again' },
        503
      );
    }

    return { url, expiresIn: CONNECT_TTL_SECONDS };
  }

  // X makes its own state (the token of OAuth 1) and does not take another one
  private withStrongState(auth: GenerateAuthUrlResponse) {
    const parameter = `state=${encodeURIComponent(auth.state)}`;
    if (new URL(auth.url).searchParams.get('state') === auth.state) {
      const state = makeSecureId(STATE_LENGTH);
      return {
        ...auth,
        state,
        url: auth.url.replace(parameter, `state=${state}`),
      };
    }

    if (auth.state.length < MIN_FOREIGN_STATE_LENGTH) {
      throw new Error('This network does not give a safe state');
    }
    return auth;
  }

  // What the browser would post from the callback page, posted from here
  async connectWithFields(org: Organization, body: ConnectFieldsDto) {
    await this._organizations.assertCanConnect(org.id);
    const { fields = [] } = await this.network(body.integration, 'fields');

    const values: Record<string, string> = {};
    for (const { key, label, validation, defaultValue } of fields) {
      const value = body.fields[key] ?? defaultValue;
      if (typeof value !== 'string' || !matchesDeclared(validation, value)) {
        throw new HttpException({ msg: `${label} is invalid`, field: key }, 400);
      }
      // the credentials of the other fields go to this address
      if (/^\s*http:/i.test(value)) {
        throw new HttpException(
          { msg: `${label} has to use https`, field: key, code: 'https_required' },
          400
        );
      }
      values[key] = value;
    }

    const channel = await this.reconnected(
      org.id,
      body.integration,
      body.refresh
    );
    await this.assertPlanAllows(org, channel?.internalId);

    const { id } = await withCallbackState(
      {
        orgId: org.id,
        codeVerifier: makeSecureId(10),
        refresh: channel?.internalId,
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
    await this._channels.load(org.id, id);
    if (!(await this._connecting.confirm(org.id, id, state))) {
      throw new HttpException(
        {
          msg: 'This channel was connected with another state',
          code: 'state_mismatch',
        },
        409
      );
    }
    return this._channels.get(org.id, id);
  }

  private async loadOptions(org: Organization, id: string) {
    const channel = await this._channels.load(org.id, id);
    await this._channels.assertConfirmed(id);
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
      this._integrationService
        .saveProviderPage(org.id, id, {
          ...option,
          page: option.page ?? option.id,
        })
        .catch((err) => {
          // the unique id of the account in the organization
          throw err?.code === 'P2002'
            ? new HttpException(
                {
                  msg: 'This account is already connected as another channel',
                  code: 'already_connected',
                },
                409
              )
            : err;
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
