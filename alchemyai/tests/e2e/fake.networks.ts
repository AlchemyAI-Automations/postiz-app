// The outside world of the end to end tests, all inside this process: the four
// networks of the live instance, two WordPress sites, a list manager, a short
// link service, the bucket of the media by reference, public pages of others
// and the events receiver of Creatia. 127.0.0.2 is the internet for the servers
// under test (alchemyai/verify/public.loopback.cjs) and 127.0.0.1 their private
// network, where a server counts whoever gets in.
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

export type FakeRequest = {
  host: string;
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  raw: string;
  at: number;
};
type Answer = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
};
type Rule = (
  request: FakeRequest
) => Answer | undefined | Promise<Answer | undefined>;

export const secrets = {
  blogPassword: 'blog-password-that-nobody-may-see',
  facebookUserToken: 'EAAuserTokenThatNobodyMaySee000000000001',
  facebookPageToken: 'EAApageTokenThatNobodyMaySee000000000001',
  linkedinToken: 'linkedin-token-that-nobody-may-see',
};

// 1080 x 1080, white: Instagram looks at the size of the picture
const picture = (() => {
  const crc = (data: Buffer) => {
    let value = ~0;
    for (const byte of data) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit++) {
        value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
      }
    }
    return ~value >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1080, 0);
  header.writeUInt32BE(1080, 4);
  header.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(1081 * 1080, 255).map((v, i) => (i % 1081 ? v : 0)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
})();

export class FakeNetworks {
  requests: FakeRequest[] = [];
  // whoever got to the private network of the servers
  privateRequests: string[] = [];
  // Facebook
  facebookPages = ['page-1', 'page-2'];
  // the clicks of every short link, and who made it
  shortLinks: Record<string, { tenantId: string; clicks: number }> = {};

  private rules: Rule[] = [];
  private servers: http.Server[] = [];
  private count = 0;

  // The last rule that answers wins over the usual answer. Returns how to
  // take it out
  on(rule: Rule) {
    this.rules.unshift(rule);
    return () => {
      this.rules = this.rules.filter((current) => current !== rule);
    };
  }

  // What a test that failed left behind
  forgetRules() {
    this.rules = [];
  }

  to(host: string, method = '', path: string | RegExp = '') {
    return this.requests.filter(
      (request) =>
        request.host === host &&
        (!method || request.method === method) &&
        (typeof path === 'string'
          ? request.path.includes(path)
          : path.test(request.path))
    );
  }

  // Every attempt to deliver an event, answered or not
  get deliveries() {
    return this.to('creatia.fake.test', 'POST', '/api/postiz/events').map(
      (request) => ({ ...request, body: JSON.parse(request.raw) })
    );
  }

  async start() {
    const tls = {
      key: readFileSync('/tmp/fake-ca/server.pvt'),
      cert: readFileSync('/tmp/fake-ca/server.crt'),
    };
    const listen = (server: http.Server, port: number, address: string) => {
      this.servers.push(server);
      return new Promise<void>((done) => server.listen(port, address, done));
    };
    const visible: http.RequestListener = (req, res) => this.receive(req, res);
    const hidden: http.RequestListener = (req, res) => {
      this.privateRequests.push(`${req.method} ${req.headers.host}${req.url}`);
      res.end('private');
    };
    await listen(http.createServer(visible), 80, '127.0.0.2');
    await listen(https.createServer(tls, visible), 443, '127.0.0.2');
    await listen(http.createServer(hidden), 80, '127.0.0.1');
    await listen(https.createServer(tls, hidden), 443, '127.0.0.1');
  }

  async stop() {
    for (const server of this.servers) {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  }

  private async receive(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const url = new URL(req.url!, `https://${req.headers.host}`);
    const request: FakeRequest = {
      host: url.hostname,
      method: req.method!,
      path: url.pathname,
      query: url.searchParams,
      headers: req.headers,
      raw: Buffer.concat(chunks).toString(),
      at: Date.now(),
    };
    this.requests.push(request);

    let answer: Answer | undefined;
    for (const rule of this.rules) {
      answer = await rule(request);
      if (answer) {
        break;
      }
    }
    const { status = 200, body, headers = {} } = answer || this.usual(request);
    const isBinary = Buffer.isBuffer(body);
    res.writeHead(status, {
      ...(isBinary ? {} : { 'content-type': 'application/json' }),
      ...headers,
    });
    res.end(
      request.method === 'HEAD'
        ? undefined
        : isBinary
        ? body
        : typeof body === 'string'
        ? body
        : JSON.stringify(body ?? {})
    );
  }

  private next() {
    return String(++this.count);
  }

  private usual(request: FakeRequest): Answer {
    if (request.host.startsWith('blog-')) {
      return this.wordpress(request);
    }
    if (request.host === 'graph.facebook.com') {
      return this.facebook(request);
    }
    if (request.host === 'media.fake.test') {
      return {
        body: picture,
        headers: {
          'content-type': 'image/png',
          'content-length': String(picture.length),
        },
      };
    }
    if (request.host === 'dub.fake.test') {
      const link = this.shortLinks[request.query.get('key')!];
      return { body: link && { url: 'https://example.com/', ...link } };
    }
    if (request.host === 'api.x.com' && request.path === '/2/tweets') {
      return { status: 201, body: { data: { id: this.next() } } };
    }
    if (request.host.endsWith('linkedin.com')) {
      return this.linkedin(request);
    }
    if (request.host === 'lists.fake.test') {
      return {
        body: { data: { 'app.site_name': 'Lists', 'app.logo_url': '' } },
      };
    }
    return {};
  }

  private wordpress({ host, path, raw, headers }: FakeRequest): Answer {
    const password = Buffer.from(
      (headers.authorization || '').replace('Basic ', ''),
      'base64'
    )
      .toString()
      .split(':')[1];
    if (password !== secrets.blogPassword) {
      return { status: 401, body: { code: 'incorrect_password' } };
    }
    if (path === '/wp-json/wp/v2/users/me') {
      return { body: { id: 1, name: `Blog ${host}`, avatar_urls: {} } };
    }
    const id = this.next();
    return { status: 201, body: { id, link: `https://${host}/post-${id}` } };
  }

  private linkedin({ path }: FakeRequest): Answer {
    if (path === '/oauth/v2/accessToken') {
      const turn = this.next();
      return {
        body: {
          access_token: `${secrets.linkedinToken}-${turn}`,
          refresh_token: `${secrets.linkedinToken}-refresh-${turn}`,
          expires_in: 5184000,
          scope: 'openid,profile,w_member_social',
        },
      };
    }
    if (path === '/v2/userinfo') {
      return { body: { sub: 'li-person', name: 'Person', picture: '' } };
    }
    if (path === '/v2/me') {
      return { body: { vanityName: 'person' } };
    }
    if (path === '/rest/posts') {
      return {
        status: 201,
        headers: { 'x-restli-id': `urn:li:share:${this.next()}` },
      };
    }
    return { status: 201, body: { object: `urn:li:comment:${this.next()}` } };
  }

  private facebook({ path: fullPath, method, query }: FakeRequest): Answer {
    const path = fullPath.replace(/^\/v[\d.]+/, '');
    const picture = { data: { url: '' } };

    if (path === '/oauth/access_token') {
      return { body: { access_token: secrets.facebookUserToken } };
    }
    if (path === '/me/permissions') {
      return {
        body: {
          data: [
            'pages_show_list',
            'business_management',
            'pages_manage_posts',
            'pages_manage_engagement',
            'pages_read_engagement',
            'read_insights',
            'instagram_basic',
            'instagram_content_publish',
            'instagram_manage_comments',
            'instagram_manage_insights',
          ].map((permission) => ({ permission, status: 'granted' })),
        },
      };
    }
    if (path === '/me') {
      return { body: { id: 'fb-user', name: 'Person', picture } };
    }
    if (path === '/me/accounts') {
      return {
        body: {
          data: this.facebookPages.map((id) => ({
            id,
            name: `Page ${id}`,
            username: id,
            access_token: secrets.facebookPageToken,
            picture,
            instagram_business_account: { id: `ig-of-${id}` },
          })),
        },
      };
    }
    if (path === '/me/businesses') {
      return { body: { data: [{ id: 'business' }] } };
    }
    if (path === '/business/owned_pages') {
      return {
        body: {
          data: [
            { id: 'page-without-permission', name: 'Not granted', picture },
          ],
        },
      };
    }
    if (method === 'GET' && query.get('fields') === 'status_code,status') {
      return { body: { status_code: 'FINISHED' } };
    }
    if (method === 'GET' && query.get('fields') === 'permalink') {
      return { body: { permalink: `https://www.instagram.com/p${path}` } };
    }
    if (method === 'GET' && query.get('fields')?.startsWith('access_token')) {
      return { body: { access_token: secrets.facebookPageToken } };
    }
    if (method === 'GET') {
      const id = path.slice(1);
      return {
        body: id === 'business/client_pages' ? { data: [] } : { id, name: `Account ${id}`, username: id },
      };
    }

    const id = `${path.split('/')[1]}_${this.next()}`;
    return {
      body: { id, post_id: id, permalink_url: `https://www.facebook.com/${id}` },
    };
  }
}

export const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 12);
