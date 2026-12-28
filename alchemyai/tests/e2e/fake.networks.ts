// The outside world of the end to end tests, all inside this process: the four
// networks that publish today, two WordPress sites, a short link service, the
// bucket of the media by reference and the public pages of others. 127.0.0.2 is
// the internet for the servers under test (alchemyai/verify/public.loopback.cjs)
// and 127.0.0.1 their private network, where a server counts whoever gets in.
//
// The four networks are strict. A request with the token of another account,
// without its version header, or with a picture or a container that they did
// not give before, is refused. What becomes public is written down.
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

export type FakeRequest = {
  host: string;
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  raw: string;
};
type Answer = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  // the connection ends without an answer
  isCut?: boolean;
};
type Rule = (
  request: FakeRequest
) => Answer | undefined | Promise<Answer | undefined>;
export type Publication = {
  network: string;
  account: string;
  text: string;
  media: string[];
};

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

const refused = (message: string, status = 400): Answer => ({
  status,
  body: { error: { message: `fake network: ${message}`, code: 100 } },
});

export class FakeNetworks {
  requests: FakeRequest[] = [];
  publications: Publication[] = [];
  // whoever got to the private network of the servers
  privateRequests: string[] = [];
  // the account of every token that can publish
  accounts: Record<string, string> = {};
  // Facebook, for whoever connects
  facebookPages = ['page-1', 'page-2'];
  // the clicks of every short link, and who made it
  shortLinks: Record<string, { tenantId: string; clicks: number }> = {};

  // the pictures and containers that were given, before they are published
  private given: Record<string, { account: string; media: string; text: string; isReady: boolean }> = {};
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

  to(host: string, method = '', path = '') {
    return this.requests.filter(
      (request) =>
        request.host === host &&
        (!method || request.method === method) &&
        request.path.includes(path)
    );
  }

  published(text: string) {
    return this.publications
      .filter((publication) => publication.text.includes(text))
      .sort((a, b) => a.network.localeCompare(b.network));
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
    await listen(https.createServer(tls, visible), 443, '127.0.0.2');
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
    };
    this.requests.push(request);

    let answer: Answer | undefined;
    for (const rule of this.rules) {
      answer = await rule(request);
      if (answer) {
        break;
      }
    }
    if (answer?.isCut) {
      res.destroy();
      return;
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
        : isBinary || typeof body === 'string'
        ? body
        : JSON.stringify(body ?? {})
    );
  }

  private give(prefix: string, account: string, media: string, text = '', isReady = true) {
    const id = `${prefix}${++this.count}`;
    this.given[id] = { account, media, text, isReady };
    return id;
  }

  // Null when one of them was not given to that account, or not uploaded
  private take(account: string, ids: string[]) {
    const items = ids.map((id) => this.given[id]);
    return items.every((item) => item?.isReady && item.account === account)
      ? items
      : null;
  }

  private publish(network: string, account: string, text: string, media: string[]) {
    this.publications.push({ network, account, text, media });
    return String(++this.count);
  }

  private usual(request: FakeRequest): Answer {
    const { host, path, query } = request;
    if (host.startsWith('blog-')) {
      return this.wordpress(request);
    }
    if (host === 'graph.facebook.com') {
      return this.meta(request);
    }
    if (host === 'api.x.com') {
      return this.x(request);
    }
    if (host.endsWith('linkedin.com')) {
      return this.linkedin(request);
    }
    if (host === 'media.fake.test') {
      return {
        body: picture,
        headers: {
          'content-type': 'image/png',
          'content-length': String(picture.length),
        },
      };
    }
    if (host === 'dub.fake.test') {
      const link = this.shortLinks[query.get('key')!];
      return { body: link && { url: 'https://example.com/', ...link } };
    }
    return path ? {} : refused('nothing here', 404);
  }

  private wordpress({ host, path, raw, headers }: FakeRequest): Answer {
    const [, password] = Buffer.from((headers.authorization || '').replace('Basic ', ''), 'base64').toString().split(':');
    if (password !== secrets.blogPassword) {
      return { status: 401, body: { code: 'incorrect_password' } };
    }
    if (path === '/wp-json/wp/v2/users/me') {
      return { body: { id: 1, name: `Blog ${host}`, avatar_urls: {} } };
    }
    const id = this.publish('wordpress', host, JSON.parse(raw).title, []);
    return { status: 201, body: { id, link: `https://${host}/post-${id}` } };
  }

  private x({ path, raw, headers }: FakeRequest): Answer {
    const token = /oauth_token="([^"]+)"/.exec(headers.authorization || '')?.[1];
    const account = this.accounts[token || ''];
    if (!account) {
      return refused('not signed by an account', 401);
    }
    if (path === '/2/media/upload/initialize') {
      const id = this.give('', account, JSON.parse(raw).media_type, '', false);
      return { body: { data: { id } } };
    }
    const [, id, step] = /^\/2\/media\/upload\/(\d+)\/(append|finalize)$/.exec(path) || [];
    if (id) {
      this.given[id].isReady ||= step === 'append' && raw.includes('PNG');
      return { body: { data: { id } } };
    }
    if (path !== '/2/tweets') {
      return refused(path, 404);
    }
    const { text, media } = JSON.parse(raw);
    const pictures = this.take(account, media?.media_ids || []);
    return pictures
      ? { status: 201, body: { data: { id: this.publish('x', account, text, pictures.map((p) => p.media)) } } }
      : refused('a media that is not there');
  }

  private linkedin({ path, method, raw, headers, query }: FakeRequest): Answer {
    if (path === '/oauth/v2/accessToken') {
      const turn = ++this.count;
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

    const account = this.accounts[(headers.authorization || '').replace('Bearer ', '')];
    if (!account) {
      return refused('not signed by an account', 401);
    }
    if (headers['linkedin-version'] !== '202601' || headers['x-restli-protocol-version'] !== '2.0.0') {
      return refused('without its versions', 426);
    }
    if (path === '/rest/images' && query.get('action') === 'initializeUpload') {
      const { owner } = JSON.parse(raw).initializeUploadRequest;
      const image = this.give('urn:li:image:', account, 'image/png', '', false);
      return owner === `urn:li:person:${account}`
        ? { body: { value: { image, uploadUrl: `https://www.linkedin.com/dms-uploads/${image}` } } }
        : refused('the owner is another person');
    }
    if (method === 'PUT' && path.startsWith('/dms-uploads/')) {
      this.given[path.split('/')[2]].isReady = raw.includes('PNG');
      return { status: 201 };
    }
    if (path !== '/rest/posts') {
      return refused(path, 404);
    }
    const { author, commentary, content } = JSON.parse(raw);
    const pictures = this.take(account, content?.media ? [content.media.id] : []);
    if (!pictures || author !== `urn:li:person:${account}`) {
      return refused('a picture or an author of somebody else');
    }
    const id = this.publish('linkedin', account, commentary, pictures.map((p) => p.media));
    return { status: 201, headers: { 'x-restli-id': `urn:li:share:${id}` } };
  }

  // Facebook and Instagram
  private meta(request: FakeRequest): Answer {
    const path = request.path.replace(/^\/v[\d.]+/, '');
    return request.method === 'POST'
      ? this.metaPublishes(path, request)
      : this.metaAnswers(path, request);
  }

  private metaPublishes(path: string, { query, raw }: FakeRequest): Answer {
    const [, target, action] = path.split('/');
    // a comment goes to the post, and that one is named after its account
    const [account] = target.split('_');
    if (this.accounts[query.get('access_token') || ''] !== account) {
      return refused('the token is of another account');
    }
    const body = raw ? JSON.parse(raw) : {};
    if (action === 'photos') {
      return body.url && body.published === false
        ? { body: { id: this.give(`${account}_`, account, body.url) } }
        : refused('no picture');
    }
    if (action === 'comments') {
      const id = `${target}_${this.publish('facebook comment', account, body.message, [])}`;
      return { body: { id, permalink_url: `https://www.facebook.com/${id}` } };
    }
    if (action === 'media') {
      const url = query.get('image_url');
      return url
        ? { body: { id: this.give('', account, url, query.get('caption') || '') } }
        : refused('no picture');
    }

    const isFeed = action === 'feed';
    if (!isFeed && action !== 'media_publish') {
      return refused(path, 404);
    }
    const items = this.take(
      account,
      isFeed
        ? (body.attached_media || []).map((media: any) => media.media_fbid)
        : [query.get('creation_id') || '']
    );
    if (!items) {
      return refused('a container that was not given');
    }
    const id = `${account}_${this.publish(
      isFeed ? 'facebook' : 'instagram',
      account,
      isFeed ? body.message : items[0].text,
      items.map((item) => item.media)
    )}`;
    return { body: { id, permalink_url: `https://www.facebook.com/${id}` } };
  }

  private metaAnswers(path: string, { query }: FakeRequest): Answer {
    const picture = { data: { url: '' } };
    const fields = query.get('fields') || '';
    if (path === '/oauth/access_token') {
      return { body: { access_token: secrets.facebookUserToken } };
    }
    if (path === '/me/permissions') {
      const permissions = [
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
      ];
      return { body: { data: permissions.map((permission) => ({ permission, status: 'granted' })) } };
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
      return { body: { data: [{ id: 'page-without-permission', name: 'Not granted', picture }] } };
    }
    if (path === '/business/client_pages') {
      return { body: { data: [] } };
    }
    if (fields === 'status_code,status') {
      return { body: { status_code: this.given[path.slice(1)] ? 'FINISHED' : 'ERROR' } };
    }
    if (fields === 'permalink') {
      return { body: { permalink: `https://www.instagram.com/p${path}` } };
    }
    const id = path.slice(1);
    return { body: { id, name: `Account ${id}`, username: id, access_token: secrets.facebookPageToken } };
  }
}
