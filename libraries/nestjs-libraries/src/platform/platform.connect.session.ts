import { HttpException, Injectable } from '@nestjs/common';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

export const CONNECT_TTL_SECONDS = 3600;
// The way back outlives the permission to connect: somebody who takes two
// hours on the platform still returns to Creatia, with `link_expired`
const RETURN_TTL_SECONDS = 24 * 3600;

// Everything about one attempt to connect, in one record that works once
export type Authorization = {
  orgId: string;
  // the network whose callback has to answer
  provider: string;
  codeVerifier: string;
  // the account to connect again (its id on the network)
  refresh?: string;
};

// Where the browser goes when it is over, whatever happened
export type ReturnAddress = {
  integration: string;
  redirectUrl: string;
  state: string;
  // already decided: loading the callback again gives the same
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

  // False when that state already exists: it is never written over
  async start(
    state: string,
    authorization: Authorization,
    returnAddress: ReturnAddress
  ) {
    const isNew = await ioRedis.set(
      `platformAuthorization:${state}`,
      JSON.stringify(authorization),
      'EX',
      CONNECT_TTL_SECONDS,
      'NX'
    );
    if (!isNew) {
      return false;
    }

    await this.saveReturnAddress(state, returnAddress);
    return true;
  }

  // Of the callbacks with one state, the first one is the only one that gets
  // in, before anything else happens. The others are told since when: whether
  // it has a result, or never will, is not decided by reading twice.
  async claim(
    state: string
  ): Promise<{ claimedAt: number } | { authorization: Authorization | null }> {
    const key = `platformClaim:${state}`;
    if (!(await ioRedis.set(key, Date.now(), 'EX', RETURN_TTL_SECONDS, 'NX'))) {
      return { claimedAt: Number(await ioRedis.get(key)) };
    }
    return {
      authorization: JSON.parse(
        (await ioRedis.getdel(`platformAuthorization:${state}`)) || 'null'
      ),
    };
  }

  async getReturnAddress(state: unknown): Promise<ReturnAddress | null> {
    return typeof state === 'string' && state
      ? JSON.parse((await ioRedis.get(`platformReturn:${state}`)) || 'null')
      : null;
  }

  async saveReturnAddress(state: string, returnAddress: ReturnAddress) {
    await ioRedis.set(
      `platformReturn:${state}`,
      JSON.stringify(returnAddress),
      'EX',
      RETURN_TTL_SECONDS
    );
  }

  resultUrl(returnAddress: ReturnAddress, result: Record<string, string>) {
    const url = new URL(returnAddress.redirectUrl);
    for (const [key, value] of Object.entries({
      ...result,
      integration: returnAddress.integration,
      state: returnAddress.state,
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
