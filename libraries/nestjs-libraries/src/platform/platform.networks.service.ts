import { Injectable } from '@nestjs/common';
import {
  IntegrationManager,
  socialIntegrationList,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

// The environment variables with the application credentials of every network.
// Two lists mean that either of them is enough. A network that connects with
// fields has no application, so it is not here.
const networkCredentials: Record<string, string[][]> = {
  x: [['X_API_KEY', 'X_API_SECRET']],
  linkedin: [['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET']],
  'linkedin-page': [['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET']],
  reddit: [['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET']],
  facebook: [['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']],
  instagram: [['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']],
  'instagram-standalone': [['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET']],
  threads: [['THREADS_APP_ID', 'THREADS_APP_SECRET']],
  youtube: [['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET']],
  gmb: [
    ['GOOGLE_GMB_CLIENT_ID', 'GOOGLE_GMB_CLIENT_SECRET'],
    ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
  ],
  tiktok: [['TIKTOK_CLIENT_ID', 'TIKTOK_CLIENT_SECRET']],
  'tiktok-business': [
    ['TIKTOK_BUSINESS_CLIENT_ID', 'TIKTOK_BUSINESS_CLIENT_SECRET'],
  ],
  pinterest: [['PINTEREST_CLIENT_ID', 'PINTEREST_CLIENT_SECRET']],
  dribbble: [['DRIBBBLE_CLIENT_ID', 'DRIBBBLE_CLIENT_SECRET']],
  slack: [['SLACK_ID', 'SLACK_SECRET']],
  kick: [['KICK_CLIENT_ID', 'KICK_SECRET']],
  twitch: [['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET']],
  mastodon: [['MASTODON_CLIENT_ID', 'MASTODON_CLIENT_SECRET']],
  tumblr: [['TUMBLR_CLIENT_ID', 'TUMBLR_CLIENT_SECRET']],
  vk: [['VK_ID']],
  whop: [['WHOP_CLIENT_ID']],
  mewe: [['MEWE_APP_ID', 'MEWE_API_KEY']],
  wrapcast: [
    ['NEYNAR_CLIENT_ID', 'NEYNAR_SECRET_KEY', 'NEYNAR_APP_FID', 'NEYNAR_APP_MNEMONIC'],
  ],
};

// Networks whose provider does not keep one client away from another. They
// are never offered to a client, not even when the instance has them on for
// our own use. See "Networks that are not offered" in PLATFORM_API.md
const unsafeNetworks = [
  {
    identifier: 'discord',
    name: 'Discord',
    type: 'oauth' as const,
    reason:
      'One bot serves every client, and the channel of a post is not checked against the connected server',
  },
  {
    identifier: 'telegram',
    name: 'Telegram',
    type: 'unsupported' as const,
    reason:
      'One bot serves every client, and nothing proves that who connects a chat administers it',
  },
  {
    identifier: 'lemmy',
    name: 'Lemmy',
    type: 'fields' as const,
    reason:
      'An account is identified without its server, so two different ones can look the same',
  },
];

export const isUnsafeNetwork = (identifier: string) =>
  unsafeNetworks.some((network) => network.identifier === identifier);

// oauth        the person signs in on the platform
// fields       the person types what `fields` asks for
// unsupported  needs the browser extension, a wallet or an instance address
export type NetworkType = 'oauth' | 'fields' | 'unsupported';

const networkType = (provider: SocialProvider): NetworkType =>
  provider.customFields
    ? 'fields'
    : provider.isWeb3 || provider.isChromeExtension || provider.externalUrl
    ? 'unsupported'
    : 'oauth';

@Injectable()
export class PlatformNetworksService {
  constructor(private _integrationManager: IntegrationManager) {}

  private async describe(provider: SocialProvider) {
    const type = networkType(provider);

    return {
      identifier: provider.identifier,
      name: provider.name.replace(/\n/g, ' '),
      type,
      available: type !== 'unsupported',
      configured:
        type === 'fields' ||
        !!networkCredentials[provider.identifier]?.some((names) =>
          names.every((name) => !!process.env[name])
        ),
      // after signing in, a page or account has to be chosen
      needsSelection: !!provider.isBetweenSteps,
      ...(provider.customFields
        ? { fields: await provider.customFields() }
        : {}),
    };
  }

  private available() {
    return socialIntegrationList.filter(
      ({ identifier }) =>
        !isUnsafeNetwork(identifier) &&
        !this._integrationManager.isHiddenProvider(identifier)
    );
  }

  async list() {
    return [
      ...(await Promise.all(this.available().map((p) => this.describe(p)))),
      ...unsafeNetworks.map((network) => ({
        ...network,
        available: false,
        configured: false,
        needsSelection: false,
      })),
    ];
  }

  async get(identifier: string) {
    const provider = this.available().find((p) => p.identifier === identifier);
    return provider ? this.describe(provider) : undefined;
  }
}
