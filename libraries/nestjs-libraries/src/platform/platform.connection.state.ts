import { Integration } from '@prisma/client';

const TEN_YEARS = 10 * 365 * 24 * 60 * 60 * 1000;

// What tells whether a channel can publish. Most tokens live for hours and are
// renewed on their own: only `refreshNeeded` asks for a person.
export const connectionState = (
  integration: Pick<
    Integration,
    'refreshNeeded' | 'inBetweenSteps' | 'tokenExpiration'
  >,
  needsPageSelection: boolean
) => ({
  refreshNeeded: integration.refreshNeeded,
  inBetweenSteps: integration.inBetweenSteps || needsPageSelection,
  // a network without an expiration is stored with one decades away
  tokenExpiration:
    integration.tokenExpiration &&
    integration.tokenExpiration.getTime() - Date.now() < TEN_YEARS
      ? integration.tokenExpiration
      : null,
});
