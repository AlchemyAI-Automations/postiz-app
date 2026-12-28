import { redactSecrets } from '@gitroom/nestjs-libraries/integrations/social.abstract';

const RECONNECT = {
  errorCode: 'channel_reconnect_needed',
  error: 'The channel has to be connected again',
};

// What the workflows write in Post.error when the network was never asked
const internalErrors: Record<string, { errorCode: string; error: string }> = {
  'Refresh channel needed': RECONNECT,
  'Channel disabled': {
    errorCode: 'channel_disabled',
    error: 'The channel is disabled',
  },
  'No Post': {
    errorCode: 'post_unavailable',
    error: 'The post was deleted or is not available',
  },
  'Already posted': {
    errorCode: 'already_published',
    error: 'The post was not in the queue anymore when its time came',
  },
};

// redactSecrets knows what surrounds a credential. This is for a text that a
// person reads, and none needs a run of 32 or more characters without a space.
export const redactForClient = (text: string) =>
  redactSecrets(text)
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
    .slice(0, 500);

// `curated` is PostsRepository.curatedError(raw): the messages that upstream
// considers safe to show. Everything else becomes a code with a text of ours,
// never the stored failure, which carries request and response bodies.
export function describePostError(
  raw: string | null,
  curated: string | null
): { error: string | null; errorCode: string | null } {
  if (!raw) {
    return { error: null, errorCode: null };
  }

  if (curated) {
    return {
      error: redactForClient(curated),
      // the two texts of the workflow, and the one of the providers: "X may
      // have already published this post, please check your account..."
      errorCode: /couldn't confirm|may have already/i.test(curated)
        ? 'unconfirmed'
        : 'rejected',
    };
  }

  if (internalErrors[raw]) {
    return internalErrors[raw];
  }

  let cause: any = {};
  try {
    const { failure, cause: own } = JSON.parse(raw);
    cause = { ...failure?.cause, ...own?.failure, ...own };
  } catch (err) {}

  const isLoginRefused =
    (cause.type || cause.applicationFailureInfo?.type) === 'refresh_token';
  // The network may have published it: nobody should repeat it blindly. These
  // two activities only run once the network has the post
  if (
    cause.timeoutType ||
    cause.timeoutFailureInfo ||
    (isLoginRefused &&
      /"activityType":"(checkPostStatus|finalizePost)"/.test(raw))
  ) {
    return {
      errorCode: 'unconfirmed',
      error:
        'It is not known whether the network published it, check the account before publishing again',
    };
  }

  return isLoginRefused
    ? RECONNECT
    : { errorCode: 'unknown', error: 'The post could not be published' };
}
