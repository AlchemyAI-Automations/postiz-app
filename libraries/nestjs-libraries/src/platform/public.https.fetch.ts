import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';

const MAX_REDIRECTS = 3;
const MAX_BYTES = 10 * 1024 * 1024;

// For the addresses that a client writes (a webhook, a feed). They were
// checked when they were saved, and a redirect can take the request anywhere
// afterwards: every hop has to be https, and the dispatcher pins and checks the
// address it resolves to.
export async function fetchPublicHttps(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const isGet = !init.method || init.method === 'GET';

  for (let hop = 0; ; hop++) {
    if (new URL(url).protocol !== 'https:') {
      throw new Error('Only public https addresses are allowed');
    }

    const response = await fetch(url, {
      ...init,
      redirect: 'manual',
      // @ts-ignore — undici option, not in lib.dom fetch types
      dispatcher: getSsrfSafeDispatcher(),
    });
    const location = response.headers.get('location');
    // 301, 302 and 303 turn a POST into a GET without its body: useless here
    const isFollowed =
      [307, 308].includes(response.status) ||
      (isGet && [301, 302, 303].includes(response.status));
    if (!location || !isFollowed) {
      return response;
    }

    await response.body?.cancel();
    if (hop === MAX_REDIRECTS) {
      throw new Error('Too many redirects');
    }
    url = new URL(location, url).toString();
  }
}

export async function readAtMost(
  response: Response,
  bytes = MAX_BYTES
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;

  // @ts-ignore — the body of undici is iterable, lib.dom does not say it
  for await (const chunk of response.body || []) {
    size += chunk.length;
    if (size > bytes) {
      throw new Error('The answer is too big');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
