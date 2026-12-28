import { HttpException, Injectable } from '@nestjs/common';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

export const CONNECT_TTL_SECONDS = 3600;

// What Creatia asked for when it sent someone to a platform, kept under the
// state that the platform gives back
export type ConnectSession = {
  integration: string;
  redirectUrl: string;
  state: string;
  // the address the browser was already sent to: loading the callback twice
  // must not turn a connected channel into an error
  resultUrl?: string;
};

// A channel option without anything that could be a credential
export type ChannelOption = Record<string, unknown> & { id: string };

const redirectOrigins = () =>
  (process.env.CREATIA_REDIRECT_ORIGINS || '')
    .split(',')
    .map((entry) => {
      try {
        return new URL(entry.trim()).origin;
      } catch (err) {
        return '';
      }
    })
    .filter((origin) => origin && origin !== 'null');

@Injectable()
export class PlatformConnectSession {
  hasRedirectOrigins() {
    return redirectOrigins().length > 0;
  }

  // The browser carries the result of the connection there, so only the exact
  // origins of CREATIA_REDIRECT_ORIGINS are accepted, none when it is not set
  assertRedirectAllowed(redirectUrl: unknown) {
    try {
      const url = new URL(String(redirectUrl));
      if (
        redirectOrigins().includes(url.origin) &&
        !url.username &&
        !url.password &&
        !url.hash
      ) {
        return;
      }
    } catch (err) {}

    throw new HttpException(
      {
        msg: 'The redirect URL is not in the allowed list',
        code: 'redirect_not_allowed',
      },
      400
    );
  }

  async start(state: string, session: ConnectSession) {
    await ioRedis.set(
      `platformConnect:${state}`,
      JSON.stringify(session),
      'EX',
      CONNECT_TTL_SECONDS
    );
  }

  async get(state: unknown): Promise<ConnectSession | null> {
    return typeof state === 'string' && state
      ? JSON.parse((await ioRedis.get(`platformConnect:${state}`)) || 'null')
      : null;
  }

  resultUrl(session: ConnectSession, result: Record<string, string>) {
    const url = new URL(session.redirectUrl);
    for (const [key, value] of Object.entries({
      ...result,
      integration: session.integration,
      state: session.state,
    })) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }

  // The pages or accounts that a login can choose from. Facebook returns the
  // token of every page in the list, so what looks like a credential is
  // dropped before anything is stored or shown
  async saveOptions(integrationId: string, list: unknown[]) {
    const options = (list || [])
      .filter((option: any) => option?.id)
      .map((option) =>
        JSON.parse(
          JSON.stringify(option, (key, value) =>
            /token|secret|password/i.test(key) ? undefined : value
          )
        )
      ) as ChannelOption[];

    await ioRedis.set(
      `platformOptions:${integrationId}`,
      JSON.stringify(options),
      'EX',
      600
    );
    return options;
  }

  async getOptions(integrationId: string): Promise<ChannelOption[] | null> {
    return JSON.parse(
      (await ioRedis.get(`platformOptions:${integrationId}`)) || 'null'
    );
  }

  async clearOptions(integrationId: string) {
    await ioRedis.del(`platformOptions:${integrationId}`);
  }
}
