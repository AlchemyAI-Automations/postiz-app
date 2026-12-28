import { Injectable } from '@nestjs/common';
import {
  IntegrationManager,
  socialIntegrationList,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

// The environment variables with the credentials of the application of each
// network, `A|B` when either is enough. One with fields has no application
const META = ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'];
const LINKEDIN = ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'];
const credentials: Record<string, string[]> = {
  x: ['X_API_KEY', 'X_API_SECRET'],
  linkedin: LINKEDIN,
  'linkedin-page': LINKEDIN,
  reddit: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
  facebook: META,
  instagram: META,
  'instagram-standalone': ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'],
  youtube: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
  gmb: [
    'GOOGLE_GMB_CLIENT_ID|YOUTUBE_CLIENT_ID',
    'GOOGLE_GMB_CLIENT_SECRET|YOUTUBE_CLIENT_SECRET',
  ],
  tiktok: ['TIKTOK_CLIENT_ID', 'TIKTOK_CLIENT_SECRET'],
};

// Networks whose provider does not keep one client away from another. They are
// not offered, not even when the instance has them on for our own use. See
// "Networks that are not offered" in PLATFORM_API.md
const unsafeNetworks = ['discord', 'telegram', 'lemmy'];

@Injectable()
export class PlatformNetworksService {
  constructor(private _integrationManager: IntegrationManager) {}

  private async describe(provider: SocialProvider) {
    const fields = await provider.customFields?.();
    return {
      identifier: provider.identifier,
      name: provider.name.replace(/\n/g, ' '),
      type: fields ? 'fields' : 'oauth',
      configured:
        !!fields ||
        !!credentials[provider.identifier]?.every((names) =>
          names.split('|').some((name) => process.env[name])
        ),
      // after signing in, a page or account has to be chosen
      needsSelection: !!provider.isBetweenSteps,
      ...(fields ? { fields } : {}),
    };
  }

  // Not the ones that need a wallet, the browser extension or the address of an
  // instance: they cannot be connected through the API
  list() {
    return Promise.all(
      socialIntegrationList
        .filter(
          (provider) =>
            !unsafeNetworks.includes(provider.identifier) &&
            !this._integrationManager.isHiddenProvider(provider.identifier) &&
            !provider.isWeb3 &&
            !provider.isChromeExtension &&
            !provider.externalUrl
        )
        .map((provider) => this.describe(provider))
    );
  }
}
