// The outside world of the end to end tests, all inside this process:
// two WordPress sites, the Graph API of Facebook, the Telegram bot API, the
// bucket of the media by reference and the events receiver of Creatia.
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';

type Received = { headers: http.IncomingHttpHeaders; raw: string; at: number };

const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => resolve(raw));
  });

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

export const secrets = {
  blogPassword: 'blog-password-that-nobody-may-see',
  facebookUserToken: 'EAAuserTokenThatNobodyMaySee000000000001',
  facebookPageToken: 'EAApageTokenThatNobodyMaySee000000000001',
};

export class FakeNetworks {
  // WordPress, by host
  blogAnswer: Record<string, 'ok' | 'forbidden' | 'expired'> = {};
  blogPosts: { host: string; title: string }[] = [];
  // Creatia
  events: Received[] = [];
  failNextEvents = 0;
  // Facebook
  facebookPages = ['page-1', 'page-2'];
  // Telegram
  telegramMessages: { update_id: number; text: string; chat: number }[] = [];

  private servers: http.Server[] = [];

  async start() {
    const web = http.createServer((req, res) => this.web(req, res));
    const api = https.createServer(
      {
        key: readFileSync('/tmp/fake-ca/server.pvt'),
        cert: readFileSync('/tmp/fake-ca/server.crt'),
      },
      (req, res) =>
        req.headers.host === 'api.telegram.org'
          ? this.telegram(req, res)
          : this.facebook(req, res)
    );
    await new Promise<void>((done) => web.listen(80, '127.0.0.1', done));
    await new Promise<void>((done) => api.listen(443, '127.0.0.1', done));
    this.servers = [web, api];
  }

  async stop() {
    for (const server of this.servers) {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  }

  private async web(req: http.IncomingMessage, res: http.ServerResponse) {
    const raw = await readBody(req);
    const host = req.headers.host!;

    if (host === 'media.fake.test') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': '64' });
      return res.end(req.method === 'HEAD' ? undefined : Buffer.alloc(64));
    }

    if (host === 'creatia.fake.test') {
      if (this.failNextEvents > 0) {
        this.failNextEvents--;
        return json(res, 503, {});
      }
      this.events.push({ headers: req.headers, raw, at: Date.now() });
      return json(res, 200, {});
    }

    const password = Buffer.from(
      (req.headers.authorization || '').replace('Basic ', ''),
      'base64'
    )
      .toString()
      .split(':')[1];
    if (password !== secrets.blogPassword) {
      return json(res, 401, { code: 'incorrect_password' });
    }

    if (req.url === '/wp-json/wp/v2/users/me') {
      return json(res, 200, { id: 1, name: `Blog ${host}`, avatar_urls: {} });
    }

    const answer = this.blogAnswer[host] || 'ok';
    if (answer === 'expired') {
      return json(res, 401, { code: 'rest_not_logged_in' });
    }
    if (answer === 'forbidden') {
      return json(res, 403, { code: 'rest_cannot_create' });
    }

    this.blogPosts.push({ host, title: JSON.parse(raw).title });
    return json(res, 201, {
      id: this.blogPosts.length,
      link: `http://${host}/post-${this.blogPosts.length}`,
    });
  }

  private facebook(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url!, 'https://graph.facebook.com');
    const path = url.pathname.replace(/^\/v[\d.]+/, '');
    const picture = { data: { url: '' } };

    if (path === '/oauth/access_token') {
      return json(res, 200, { access_token: secrets.facebookUserToken });
    }
    if (path === '/me/permissions') {
      return json(res, 200, {
        data: [
          'pages_show_list',
          'business_management',
          'pages_manage_posts',
          'pages_manage_engagement',
          'pages_read_engagement',
          'read_insights',
        ].map((permission) => ({ permission, status: 'granted' })),
      });
    }
    if (path === '/me') {
      return json(res, 200, { id: 'fb-user', name: 'Person', picture });
    }
    if (path === '/me/accounts') {
      return json(res, 200, {
        data: this.facebookPages.map((id) => ({
          id,
          name: `Page ${id}`,
          username: id,
          access_token: secrets.facebookPageToken,
          picture,
        })),
      });
    }
    if (path === '/me/businesses') {
      return json(res, 200, { data: [{ id: 'business' }] });
    }
    if (path === '/business/owned_pages') {
      return json(res, 200, {
        data: [{ id: 'page-without-permission', name: 'Not granted', picture }],
      });
    }
    return json(res, 200, { data: [] });
  }

  private async telegram(req: http.IncomingMessage, res: http.ServerResponse) {
    const form = new URLSearchParams(await readBody(req));
    const method = req.url!.split('/').pop()!.split('?')[0];
    const ok = (result: unknown) => json(res, 200, { ok: true, result });

    if (method === 'getUpdates') {
      const offset = Number(form.get('offset') || 0);
      return ok(
        this.telegramMessages
          .filter((message) => message.update_id >= offset)
          .map(({ update_id, text, chat }) => ({
            update_id,
            channel_post: { message_id: 1, text, chat: { id: chat } },
          }))
      );
    }
    if (method === 'getMe') {
      return ok({ id: 99, is_bot: true });
    }
    if (method === 'getChatMember') {
      return ok({ status: 'administrator', can_delete_messages: true });
    }
    if (method === 'getChat') {
      return ok({ id: Number(form.get('chat_id')), title: 'Channel', username: 'channel' });
    }
    return ok({ message_id: 2 });
  }
}
