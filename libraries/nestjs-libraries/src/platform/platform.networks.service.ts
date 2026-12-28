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
  discord: [
    ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN_ID'],
  ],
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
  telegram: [['TELEGRAM_TOKEN', 'TELEGRAM_BOT_NAME']],
};

// oauth        the person signs in on the platform
// fields       the person types what `fields` asks for
// code         the person sends a code from the chat that is connected
// unsupported  needs the browser extension, a wallet or an instance address
export type NetworkType = 'oauth' | 'fields' | 'code' | 'unsupported';

const networkType = (provider: SocialProvider): NetworkType =>
  provider.customFields
    ? 'fields'
    : provider.identifier === 'telegram'
    ? 'code'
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
      (provider) => !this._integrationManager.isHiddenProvider(provider.identifier)
    );
  }

  list() {
    return Promise.all(this.available().map((p) => this.describe(p)));
  }

  async get(identifier: string) {
    const provider = this.available().find((p) => p.identifier === identifier);
    return provider ? this.describe(provider) : undefined;
  }
}
