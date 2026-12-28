import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { SocialAbstract } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ThreadsProvider } from '@gitroom/nestjs-libraries/integrations/social/threads.provider';
import { PinterestProvider } from '@gitroom/nestjs-libraries/integrations/social/pinterest.provider';
import { DribbbleProvider } from '@gitroom/nestjs-libraries/integrations/social/dribbble.provider';
import { DiscordProvider } from '@gitroom/nestjs-libraries/integrations/social/discord.provider';
import { SlackProvider } from '@gitroom/nestjs-libraries/integrations/social/slack.provider';
import { KickProvider } from '@gitroom/nestjs-libraries/integrations/social/kick.provider';
import { TwitchProvider } from '@gitroom/nestjs-libraries/integrations/social/twitch.provider';
import { MastodonProvider } from '@gitroom/nestjs-libraries/integrations/social/mastodon.provider';
import { BlueskyProvider } from '@gitroom/nestjs-libraries/integrations/social/bluesky.provider';
import { LemmyProvider } from '@gitroom/nestjs-libraries/integrations/social/lemmy.provider';
import { TiktokBusinessProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.business.provider';
import { VkProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.provider';
import { MediumProvider } from '@gitroom/nestjs-libraries/integrations/social/medium.provider';
import { DevToProvider } from '@gitroom/nestjs-libraries/integrations/social/dev.to.provider';
import { HashnodeProvider } from '@gitroom/nestjs-libraries/integrations/social/hashnode.provider';
import { ListmonkProvider } from '@gitroom/nestjs-libraries/integrations/social/listmonk.provider';
import { WhopProvider } from '@gitroom/nestjs-libraries/integrations/social/whop.provider';
import { MeweProvider } from '@gitroom/nestjs-libraries/integrations/social/mewe.provider';
import { TumblrProvider } from '@gitroom/nestjs-libraries/integrations/social/tumblr.provider';

// AlchemyAI: networks that are off by default (commented in
// integration.manager.ts) and can be turned on one by one with
// EXTRA_NETWORKS="threads,pinterest", without a new build. Nothing here runs
// until its identifier is in that list. The ones that need a wallet or the
// browser extension are left out: they cannot be connected through the API.
const networks: Record<string, () => SocialAbstract & SocialProvider> = {
  threads: () => new ThreadsProvider(),
  pinterest: () => new PinterestProvider(),
  dribbble: () => new DribbbleProvider(),
  discord: () => new DiscordProvider(),
  slack: () => new SlackProvider(),
  kick: () => new KickProvider(),
  twitch: () => new TwitchProvider(),
  mastodon: () => new MastodonProvider(),
  bluesky: () => new BlueskyProvider(),
  lemmy: () => new LemmyProvider(),
  'tiktok-business': () => new TiktokBusinessProvider(),
  vk: () => new VkProvider(),
  medium: () => new MediumProvider(),
  devto: () => new DevToProvider(),
  hashnode: () => new HashnodeProvider(),
  listmonk: () => new ListmonkProvider(),
  whop: () => new WhopProvider(),
  mewe: () => new MeweProvider(),
  tumblr: () => new TumblrProvider(),
};

export const extraNetworkIdentifiers = Object.keys(networks);

export const extraNetworks = () =>
  [
    ...new Set(
      (process.env.EXTRA_NETWORKS || '').split(',').map((id) => id.trim())
    ),
  ]
    .filter((id) => extraNetworkIdentifiers.includes(id))
    .map((id) => networks[id]());
