import { AsyncLocalStorage } from 'async_hooks';

// Without any import: SocialAbstract needs it, and everything needs that one.
//
// What is different while something is done for a client of Creatia. None of it
// is set for anybody else, and then nothing here does anything.

type Connection = {
  attempt: string;
  // the one of Creatia, when it happens in a browser: it has to be confirmed
  state?: string;
  isWrongAccount?: boolean;
};
const connecting = new AsyncLocalStorage<Connection>();

export const runPlatformConnection = <T>(
  connection: Connection,
  connect: () => Promise<T>
): Promise<T> => connecting.run(connection, connect);

export const platformConnection = () => connecting.getStore();

// The login does not have the account of the channel to connect again
export const markWrongAccount = () => {
  const connection = connecting.getStore();
  if (connection) {
    connection.isWrongAccount = true;
  }
};

// A login of Facebook gives the same account id for Facebook and for
// Instagram: until its page is chosen, a channel has the id of its attempt, so
// two connections at the same time are two channels
export const PENDING_PREFIX = 'pending:';

export const isPendingChannel = (internalId: string) =>
  internalId.startsWith(PENDING_PREFIX);

const gate = new AsyncLocalStorage<() => Promise<void>>();

// Runs a call to a provider that publishes for a client of Creatia. `check`
// throws when it is not allowed anymore.
export const runWithGate = <T>(
  check: () => Promise<void>,
  call: () => Promise<T>
): Promise<T> => gate.run(check, call);

// Right before a request that can change something on the network. Publishing
// takes several of them, with minutes in between: a photo and then its post, a
// story per item, the likes and then the repost. A provider with its own HTTP
// client calls it itself. For everybody else there is no gate.
export const beforeProviderRequest = async () => {
  await gate.getStore()?.();
};

// What SocialAbstract.fetch does different for a client of Creatia, or
// undefined. A password never follows a redirect: the address was checked, and
// where it points to was not.
export const platformRequest = (
  options: RequestInit
): Promise<RequestInit> | undefined => {
  if (!gate.getStore() && !platformConnection()) {
    return undefined;
  }

  const { Authorization = '' } = (options.headers || {}) as Record<string, string>;
  const isReading = !options.method || options.method.toUpperCase() === 'GET';
  return (isReading ? Promise.resolve() : beforeProviderRequest()).then(() => ({
    ...options,
    ...(Authorization.startsWith('Basic ') ? { redirect: 'error' as const } : {}),
  }));
};
