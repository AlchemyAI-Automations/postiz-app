import { redactSecrets } from '@gitroom/nestjs-libraries/integrations/social.abstract';

export const ORGANIZATION_PAUSED_MESSAGE =
  'This organization is paused, the post was not published';

export const CHANNEL_DELETED_MESSAGE =
  'The channel of this post was deleted, the post was not published';

export const TOO_LATE_MESSAGE =
  'The date of this post passed while the service was not available, it was not published';

export const NOT_SENT_MESSAGE =
  'The post could not be prepared and was not sent to the network, it can be published again';

export const INTERRUPTED_MESSAGE =
  'We could not confirm whether this post was published, check the account before publishing it again';

export type PostErrorCode =
  | 'channel_reconnect_needed'
  | 'channel_disabled'
  | 'channel_deleted'
  | 'organization_paused'
  | 'too_late'
  | 'not_sent'
  | 'rejected'
  | 'unconfirmed'
  | 'post_unavailable'
  | 'already_published'
  | 'unknown';

// What the workflows write in Post.error when the platform was never asked
const internalErrors: Record<string, [PostErrorCode, string]> = {
  'Refresh channel needed': [
    'channel_reconnect_needed',
    'The channel has to be connected again',
  ],
  'Channel disabled': ['channel_disabled', 'The channel is disabled'],
  'No Post': ['post_unavailable', 'The post was deleted or is not available'],
  'Already posted': [
    'already_published',
    'The post was not in the queue anymore when its time came',
  ],
  // and what platform.publications.service.ts does, for the posts of Creatia
  [ORGANIZATION_PAUSED_MESSAGE]: [
    'organization_paused',
    ORGANIZATION_PAUSED_MESSAGE,
  ],
  [CHANNEL_DELETED_MESSAGE]: ['channel_deleted', CHANNEL_DELETED_MESSAGE],
  [TOO_LATE_MESSAGE]: ['too_late', TOO_LATE_MESSAGE],
  [NOT_SENT_MESSAGE]: ['not_sent', NOT_SENT_MESSAGE],
  [INTERRUPTED_MESSAGE]: ['unconfirmed', INTERRUPTED_MESSAGE],
};

const unconfirmedErrors = [
  'Could not confirm the post status',
  'Could not publish after several attempts',
];

// redactSecrets knows the usual parameter names. Platforms also repeat a token
// on its own (Meta: "Malformed access token EAAB..."), and no text for a
// person needs a run of 32 or more characters without a space.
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
): { error: string | null; errorCode: PostErrorCode | null } {
  if (!raw) {
    return { error: null, errorCode: null };
  }

  if (curated) {
    return {
      error: redactForClient(curated),
      // the providers say it as a rejection: "X may have already published..."
      errorCode:
        unconfirmedErrors.includes(raw) || /may have already/i.test(curated)
          ? 'unconfirmed'
          : 'rejected',
    };
  }

  if (internalErrors[raw]) {
    const [errorCode, error] = internalErrors[raw];
    return { error, errorCode };
  }

  let cause: any;
  try {
    const parsed = JSON.parse(raw);
    cause = {
      ...(parsed?.failure?.cause || {}),
      ...(parsed?.cause?.failure || {}),
      ...(parsed?.cause || {}),
    };
  } catch (err) {
    cause = {};
  }

  // the platform may have published it: nobody should repeat it blindly
  if (cause.timeoutType || cause.timeoutFailureInfo) {
    return {
      error:
        'The platform did not answer in time, check the account before publishing again',
      errorCode: 'unconfirmed',
    };
  }

  if (
    (cause.type || cause.applicationFailureInfo?.type) === 'refresh_token'
  ) {
    return {
      error: 'The channel has to be connected again',
      errorCode: 'channel_reconnect_needed',
    };
  }

  return {
    error: 'The post could not be published',
    errorCode: 'unknown',
  };
}
