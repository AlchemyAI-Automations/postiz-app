// The rules of the platform API that need no server: which address the browser
// may go back to, what a failure says, and the signature
// of the events. The rest is checked end to end in alchemyai/tests/e2e.
import 'reflect-metadata';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: new Map(),
}));
jest.mock(
  '@gitroom/nestjs-libraries/platform/platform.posts.repository',
  () => ({ PlatformPostsRepository: class {} })
);

import { PlatformConnectSession } from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import {
  describePostError,
  INTERRUPTED_MESSAGE,
  ORGANIZATION_PAUSED_MESSAGE,
  redactForClient,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';
import {
  PlatformEventsService,
  signPlatformEvent,
} from '@gitroom/nestjs-libraries/platform/platform.events.service';

afterEach(() => {
  delete process.env.CREATIA_REDIRECT_ORIGINS;
  delete process.env.CREATIA_EVENTS_URL;
  delete process.env.CREATIA_EVENTS_SECRET;
});

describe('the redirect address', () => {
  const session = new PlatformConnectSession();
  const isAllowed = (url: unknown) => {
    try {
      session.assertRedirectAllowed(url);
      return true;
    } catch (err) {
      return false;
    }
  };

  it('is refused while there is no list', () => {
    expect(isAllowed('https://creatia.example/callback')).toBe(false);
    process.env.CREATIA_REDIRECT_ORIGINS = ' , not a url, null';
    expect(session.hasRedirectOrigins()).toBe(false);
    expect(isAllowed('null')).toBe(false);
  });

  it('needs an exact origin of the list', () => {
    process.env.CREATIA_REDIRECT_ORIGINS =
      'https://creatia.example/, http://localhost:3000';
    expect(isAllowed('https://creatia.example/a?b=c')).toBe(true);
    expect(isAllowed('http://localhost:3000/a')).toBe(true);
    for (const url of [
      'http://creatia.example/a',
      'https://creatia.example:444/a',
      'https://creatia.example.evil.example/a',
      'https://evil.example/https://creatia.example/',
      'https://creatia.example@evil.example/',
      'https://user@creatia.example/',
      'https://creatia.example/#token',
      '//creatia.example/a',
      undefined,
    ]) {
      expect([url, isAllowed(url)]).toEqual([url, false]);
    }
  });

  it('keeps its own query and cannot fake the result', () => {
    const url = new URL(
      session.resultUrl(
        {
          integration: 'facebook',
          redirectUrl: 'https://creatia.example/a?step=2&status=connected',
          state: 'a b&c',
        },
        { status: 'error', error: 'access_denied' }
      )
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      step: '2',
      status: 'error',
      error: 'access_denied',
      integration: 'facebook',
      state: 'a b&c',
    });
  });
});

describe('what a failure says', () => {
  const failure = (type: string, message: string) =>
    JSON.stringify({
      cause: {
        type,
        failure: { message },
        details: [{ json: '{"access_token":"EAAsecret"}' }],
      },
    });

  it('has a code for what never reached the network', () => {
    expect(describePostError(null, null)).toEqual({ error: null, errorCode: null });
    expect(describePostError('Refresh channel needed', null).errorCode).toBe('channel_reconnect_needed');
    expect(describePostError('Channel disabled', null).errorCode).toBe('channel_disabled');
    expect(describePostError('No Post', null).errorCode).toBe('post_unavailable');
    expect(describePostError(ORGANIZATION_PAUSED_MESSAGE, null).errorCode).toBe('organization_paused');
  });

  it('separates a rejection from an answer that never came', () => {
    expect(describePostError(failure('bad_body', 'Too long'), 'Too long')).toEqual({
      error: 'Too long',
      errorCode: 'rejected',
    });
    expect(
      describePostError('Could not confirm the post status', 'Your post was sent').errorCode
    ).toBe('unconfirmed');
    expect(
      describePostError(JSON.stringify({ cause: { timeoutType: 'HEARTBEAT' } }), null).errorCode
    ).toBe('unconfirmed');
    expect(describePostError(INTERRUPTED_MESSAGE, null).errorCode).toBe('unconfirmed');
    // the providers say it as if the network had refused it
    const warning = 'X may have already published this post, please check your account before posting again';
    expect(describePostError(failure('bad_body', warning), warning).errorCode).toBe('unconfirmed');
    expect(describePostError(failure('refresh_token', ''), null).errorCode).toBe(
      'channel_reconnect_needed'
    );
  });

  it('never repeats the stored failure', () => {
    const { error, errorCode } = describePostError(
      failure('bad_body', 'Unknown Error'),
      null
    );
    expect(errorCode).toBe('unknown');
    expect(error).not.toMatch(/EAA|Unknown/);
  });

  it('hides credentials, also the ones without a name', () => {
    expect(
      redactForClient('failed https://graph.example/me?access_token=abc123&x=1')
    ).toBe('failed https://graph.example/me?access_token=[redacted]&x=1');
    expect(
      redactForClient(`Malformed access token EAAB${'x'.repeat(60)}`)
    ).toBe('Malformed access token [redacted]');
    expect(redactForClient('Authorization: Bearer short')).not.toMatch(/short/);
    expect(redactForClient('word '.repeat(300))).toHaveLength(500);
  });
});

describe('the events', () => {
  const service = () => {
    const findMany = jest.fn(async (): Promise<unknown[]> => []);
    const events = new PlatformEventsService(
      { model: { platformEvent: { findMany, deleteMany: jest.fn() } } } as any,
      {} as any,
      {} as any
    );
    return { findMany, events };
  };

  it('do not even look at the database until the address and the secret are set', async () => {
    const { findMany, events } = service();
    await events.dispatch();
    process.env.CREATIA_EVENTS_URL = 'https://creatia.example/events';
    await events.dispatch();
    expect(findMany).not.toHaveBeenCalled();
    process.env.CREATIA_EVENTS_SECRET = 'secret';
    await events.dispatch();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('are signed over the timestamp and the body', () => {
    // echo -n '1700000000.{"a":1}' | openssl dgst -sha256 -hmac secret
    expect(signPlatformEvent('secret', '1700000000', '{"a":1}')).toBe(
      'sha256=49f24e537407743fa4a0242bb63b94b9a47ee99cbbe071ccd8a22550ae411686'
    );
    expect(signPlatformEvent('secret', '1700000001', '{"a":1}')).not.toBe(
      signPlatformEvent('secret', '1700000000', '{"a":1}')
    );
  });
});
