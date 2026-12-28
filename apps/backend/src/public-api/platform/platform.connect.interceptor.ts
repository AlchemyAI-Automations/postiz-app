import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { timer } from '@gitroom/helpers/utils/timer';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  PlatformConnectSession,
  PlatformLink,
} from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import {
  platformConnection,
  runPlatformConnection,
} from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { redactForClient } from '@gitroom/nestjs-libraries/platform/platform.post.error';

// Runs the callback of the panel for a connection of Creatia. The panel keeps
// the organization, the verifier and the account to reconnect under the state
// that the platform saw, and that state alone lets anybody choose the page of
// the channel. Here they live under one that never leaves this process, and
// only while the callback runs.
export async function withCallbackState<T>(
  link: Pick<PlatformLink, 'orgId' | 'codeVerifier' | 'refresh'>,
  callback: (state: string) => Promise<T>,
  // the one of Creatia, when a browser is connecting
  creatiaState?: string
): Promise<T> {
  const state = makeSecureId(43);
  const keys = {
    [`organization:${state}`]: link.orgId,
    [`login:${state}`]: link.codeVerifier,
    [`refresh:${state}`]: link.refresh,
  };
  try {
    for (const [key, value] of Object.entries(keys)) {
      if (value) {
        await ioRedis.set(key, value, 'EX', 600);
      }
    }
    return await runPlatformConnection(
      { attempt: makeSecureId(16), state: creatiaState },
      () => callback(state)
    );
  } finally {
    await ioRedis.del(...Object.keys(keys));
  }
}

// Wraps the callback of the platforms (POST /integrations/social-connect/:id).
// A connection that Creatia started ends with the browser going back to
// Creatia, connected or not: the answer is only { platformRedirect }, and the
// callback page follows it. Every other connection keeps its own flow.
@Injectable()
export class PlatformConnectInterceptor implements NestInterceptor {
  constructor(private _session: PlatformConnectSession) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler
  ): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<Request>();
    const link = await this._session.get(request.body?.state);
    return link ? from(this.goBack(request, link, next)) : next.handle();
  }

  private async goBack(
    request: Request,
    link: PlatformLink,
    next: CallHandler
  ) {
    const state = request.body.state;
    // Before anything else, a cancellation included
    if (link.resultUrl || !(await this._session.claim(state))) {
      return { platformRedirect: await this.waitForResult(state, link) };
    }

    const result = await this.connect(request, link, next).catch((err) => {
      console.error(
        `Could not connect ${link.provider} for Creatia: ${redactForClient(
          String(err?.message || err)
        )}`
      );
      return this.describeError(err);
    });
    return { platformRedirect: await this._session.finish(state, link, result) };
  }

  // The same callback twice (a reload): the second one waits for the first,
  // and never says that it failed while it goes on
  private async waitForResult(state: string, link: PlatformLink) {
    for (let second = 0; second < 25; second++) {
      const current = await this._session.get(state);
      if (current?.resultUrl) {
        return current.resultUrl;
      }
      await timer(1000);
    }
    return this._session.resultUrl(link, { status: 'processing' });
  }

  private async connect(
    request: Request,
    link: PlatformLink,
    next: CallHandler
  ): Promise<Record<string, string>> {
    if (link.expiresAt < Date.now()) {
      return { status: 'error', error: 'link_expired' };
    }
    // the person said no on the platform
    if (request.body.error || !request.body.code) {
      return { status: 'error', error: 'access_denied' };
    }
    // the callback of a network with the state of another one
    if (request.params.integration !== link.provider) {
      return { status: 'error', error: 'connect_failed' };
    }

    const channel = await withCallbackState(
      link,
      async (state) => {
        request.body.state = state;
        try {
          return await lastValueFrom(next.handle());
        } catch (err: any) {
          throw platformConnection()?.isWrongAccount
            ? new HttpException({ msg: err?.message, code: 'wrong_account' }, 409)
            : err;
        }
      },
      link.state
    );
    return {
      status: channel.inBetweenSteps ? 'select' : 'connected',
      integrationId: channel.id,
    };
  }

  private describeError(err: unknown): Record<string, string> {
    const { code, msg } = ((err instanceof HttpException &&
      err.getResponse()) || {}) as { code?: string; msg?: string };
    // the texts that upstream writes for the person who is connecting
    const message = err instanceof NotEnoughScopes ? err.message : code && msg;

    return {
      status: 'error',
      error: code || 'connect_failed',
      ...(message ? { message: redactForClient(message) } : {}),
    };
  }
}
