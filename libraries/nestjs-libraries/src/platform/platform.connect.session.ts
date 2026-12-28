import { Injectable } from '@nestjs/common';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

export const CONNECT_TTL_SECONDS = 3600;
// The way back outlives the permission to connect: somebody who takes two
// hours on the platform still returns to Creatia, with `link_expired`
const RETURN_TTL_SECONDS = 24 * 3600;

// One attempt to connect, kept under the state that the platform sees
export type PlatformLink = {
  orgId: string;
  // the network whose callback has to answer
  provider: string;
  codeVerifier: string;
  // the account to connect again (its id on the network)
  refresh?: string;
  // where the browser goes when it is over, and the state of Creatia
  redirectUrl: string;
  state: string;
  expiresAt: number;
  // already decided: loading the callback again gives the same
  resultUrl?: string;
};

@Injectable()
export class PlatformConnectSession {
  // The browser carries the result of the connection there, so only the exact
  // origins of CREATIA_REDIRECT_ORIGINS are accepted, none when it is not set
  assertRedirectAllowed(redirectUrl: unknown) {
    const origins = (process.env.CREATIA_REDIRECT_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim().replace(/\/$/, ''));
    try {
      const url = new URL(String(redirectUrl));
      if (
        /^https?:$/.test(url.protocol) &&
        origins.includes(url.origin) &&
        !url.username &&
        !url.password &&
        !url.hash
      ) {
        return;
      }
    } catch (err) {}

    throw platformError(
      400,
      'The redirect URL is not in the allowed list',
      'redirect_not_allowed'
    );
  }

  // False when that state already exists: it is never written over
  async start(state: string, link: Omit<PlatformLink, 'expiresAt'>) {
    const expiresAt = Date.now() + CONNECT_TTL_SECONDS * 1000;
    return !!(await ioRedis.set(
      `platformLink:${state}`,
      JSON.stringify({ ...link, expiresAt }),
      'EX',
      RETURN_TTL_SECONDS,
      'NX'
    ));
  }

  async get(state: unknown): Promise<PlatformLink | null> {
    return typeof state === 'string' && state
      ? JSON.parse((await ioRedis.get(`platformLink:${state}`)) || 'null')
      : null;
  }

  // Of the callbacks with one state only the first one gets in, before
  // anything else happens
  async claim(state: string) {
    return !!(await ioRedis.set(
      `platformClaim:${state}`,
      '1',
      'EX',
      RETURN_TTL_SECONDS,
      'NX'
    ));
  }

  async finish(
    state: string,
    link: PlatformLink,
    result: Record<string, string>
  ) {
    const resultUrl = this.resultUrl(link, result);
    await ioRedis.set(
      `platformLink:${state}`,
      JSON.stringify({ ...link, codeVerifier: '', resultUrl }),
      'EX',
      RETURN_TTL_SECONDS
    );
    return resultUrl;
  }

  resultUrl(
    { redirectUrl, provider, state }: PlatformLink,
    result: Record<string, string>
  ) {
    const url = new URL(redirectUrl);
    for (const [key, value] of Object.entries({
      ...result,
      integration: provider,
      state,
    })) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }
}
