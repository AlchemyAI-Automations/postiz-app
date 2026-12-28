// The rules of the platform API that need no server: which address the browser
// may go back to, what a failure says and what never leaves in it. The rest is
// checked end to end in alchemyai/tests/e2e.
import 'reflect-metadata';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: new Map(),
}));

import { PlatformConnectSession } from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import {
  describePostError,
  redactForClient,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ListmonkProvider } from '@gitroom/nestjs-libraries/integrations/social/listmonk.provider';

afterEach(() => {
  delete process.env.CREATIA_REDIRECT_ORIGINS;
  jest.restoreAllMocks();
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
    expect(isAllowed('null')).toBe(false);
    expect(isAllowed('data:text/html,x')).toBe(false);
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
    const link = {
      provider: 'facebook',
      redirectUrl: 'https://creatia.example/a?step=2&status=connected',
      state: 'a b&c',
      orgId: 'org',
      codeVerifier: '',
      expiresAt: 0,
    };
    const url = new URL(session.resultUrl(link, { status: 'error', error: 'access_denied' }));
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
  const failure = (type: string, message: string, activityType = 'postSocialPending') =>
    JSON.stringify({ activityType, cause: { type, failure: { message } } });
  const codeOf = (raw: string, curated: string | null = null) =>
    describePostError(raw, curated).errorCode;

  it('has a code for what never reached the network', () => {
    expect(describePostError(null, null)).toEqual({ error: null, errorCode: null });
    expect(codeOf('Refresh channel needed')).toBe('channel_reconnect_needed');
    expect(codeOf('Channel disabled')).toBe('channel_disabled');
    expect(codeOf('No Post')).toBe('post_unavailable');
    expect(codeOf(failure('refresh_token', ''))).toBe('channel_reconnect_needed');
  });

  it('separates a rejection from what nobody can confirm', () => {
    expect(describePostError(failure('bad_body', 'Too long'), 'Too long')).toEqual({
      error: 'Too long',
      errorCode: 'rejected',
    });
    // the texts of the workflow and of the providers, and an answer that never came
    const sent = "Your post was sent to X, but we couldn't confirm it was published. Please check";
    expect(codeOf('Could not confirm the post status', sent)).toBe('unconfirmed');
    const warning = 'X may have already published this post, please check your account before posting again';
    expect(codeOf(failure('bad_body', warning), warning)).toBe('unconfirmed');
    expect(codeOf(JSON.stringify({ cause: { timeoutType: 'HEARTBEAT' } }))).toBe('unconfirmed');
    // the login expired once the network had the post
    expect(codeOf(failure('refresh_token', '', 'checkPostStatus'))).toBe('unconfirmed');
    const unknown = describePostError(failure('bad_body', 'EAAsecret'), null);
    expect(unknown).toEqual({ error: 'The post could not be published', errorCode: 'unknown' });
  });
});

describe('credentials', () => {
  const token = `EAAB${'x'.repeat(60)}`;

  it('are hidden from a text for a person, also the ones without a name', () => {
    expect(redactForClient('failed https://graph.example/me?access_token=abc123&x=1')).toBe(
      'failed https://graph.example/me?access_token=[redacted]&x=1'
    );
    expect(redactForClient(`Malformed access token ${token}`)).toBe('Malformed access token [redacted]');
    expect(redactForClient('Authorization: Bearer short')).not.toMatch(/short/);
    expect(redactForClient('The access token expired, connect the channel again')).toBe(
      'The access token expired, connect the channel again'
    );
    expect(redactForClient('word '.repeat(300))).toHaveLength(500);
  });

  // what goes to Temporal, to Post.error, to the logs and to the timeline
  it('are not in the failure that is stored', () => {
    const answer = JSON.stringify({ error: { message: `Malformed access token ${token}`, code: 190 } });
    const error = new BadBody('facebook', answer, JSON.stringify({ access_token: token }), `Bad token ${token}`);
    expect(JSON.stringify([error.message, error.details])).not.toContain('EAAB');
    expect((error.details as any)[0].json).toContain('"code":190');
  });

  it('of a list manager are not in the log', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('refused'));
    const code = Buffer.from(JSON.stringify({ url: 'https://lists.example', username: 'a', password: 'p' })).toString('base64');
    expect(await new ListmonkProvider().authenticate({ code, codeVerifier: '' })).toBe('Invalid credentials');
    expect(log).not.toHaveBeenCalled();
  });
});
