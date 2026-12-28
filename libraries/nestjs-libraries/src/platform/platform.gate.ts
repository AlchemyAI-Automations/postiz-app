import { AsyncLocalStorage } from 'async_hooks';
import { Context } from '@temporalio/activity';
import { CancelledFailure } from '@temporalio/common';

type Gate = { check?: () => Promise<void> };

const gate = new AsyncLocalStorage<Gate>();

// The server gave this activity up (its workflow was terminated, or it did not
// answer in time and is already being repeated): whatever it sends now is a
// second publication. A worker that is shutting down is not that case.
export const assertNotAbandoned = () => {
  let details;
  try {
    details = Context.current().cancellationDetails;
  } catch (err) {
    return;
  }

  if (details?.notFound || details?.timedOut || details?.cancelRequested) {
    throw new CancelledFailure('The activity was given up before sending');
  }
};

export const runWithGate = <T>(
  check: Gate['check'],
  send: () => Promise<T>
): Promise<T> => gate.run({ check }, send);

// SocialAbstract.fetch calls it before every request that can change something
// on the network. Publishing takes several of them, with minutes in between:
// a story per item, a thread, a photo and then its post.
export const beforeProviderRequest = async (method?: string) => {
  const current = gate.getStore();
  if (!current || !method || method.toUpperCase() === 'GET') {
    return;
  }

  assertNotAbandoned();
  await current.check?.();
};
