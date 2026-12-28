import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request } from 'express';
import { catchError, from, lastValueFrom, Observable, switchMap } from 'rxjs';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  ConnectSession,
  PlatformConnectSession,
} from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import { redactForClient } from '@gitroom/nestjs-libraries/platform/platform.post.error';

type ConnectedChannel = {
  id: string;
  inBetweenSteps: boolean;
  pages?: unknown[];
};

// Wraps the callback of the platforms (POST /integrations/social-connect/:id).
// A connection that Creatia started ends with the browser going back to
// Creatia, connected or not: the answer is only { platformRedirect }, and the
// callback page follows it. Every other connection keeps its own flow.
@Injectable()
export class PlatformConnectInterceptor implements NestInterceptor {
  constructor(
    private _session: PlatformConnectSession,
    private _organizations: PlatformOrganizationsService
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler
  ): Promise<Observable<unknown>> {
    const { body } = context.switchToHttp().getRequest<Request>();
    const state = body?.state;
    const session = await this._session.get(state);

    if (!session) {
      await this.assertCanConnect(state);
      return next.handle();
    }

    if (session.resultUrl) {
      return from([{ platformRedirect: session.resultUrl }]);
    }

    return from(this.connect(session, body, next)).pipe(
      catchError((err) => {
        console.error(
          `Could not connect ${session.integration} for Creatia: ${redactForClient(
            String(err?.message || err)
          )}`
        );
        return from([this.describeError(session, err)]);
      }),
      switchMap(async (result) => {
        const platformRedirect = this._session.resultUrl(session, result);
        if (result.status !== 'error') {
          await this._session.start(state, {
            ...session,
            resultUrl: platformRedirect,
          });
        }
        return { platformRedirect };
      })
    );
  }

  // The link can be older than the pause, or than the end, of the organization
  private async assertCanConnect(state: unknown) {
    const orgId =
      typeof state === 'string' && state
        ? await ioRedis.get(`organization:${state}`)
        : null;
    if (orgId) {
      await this._organizations.assertCanConnect(orgId);
    }
  }

  private async connect(
    session: ConnectSession,
    body: { state: string; code?: string; error?: string },
    next: CallHandler
  ): Promise<Record<string, string>> {
    await this.assertCanConnect(body.state);

    // the person said no on the platform
    if (body.error || !body.code) {
      return { status: 'error', error: 'access_denied' };
    }

    if (!(await ioRedis.get(`login:${body.state}`))) {
      return { status: 'error', error: 'link_expired' };
    }

    const channel = (await lastValueFrom(next.handle())) as ConnectedChannel;

    if (channel.inBetweenSteps && Array.isArray(channel.pages)) {
      await this._session.saveOptions(channel.id, channel.pages);
    }

    return {
      status: channel.inBetweenSteps ? 'select' : 'connected',
      integrationId: channel.id,
    };
  }

  private describeError(
    session: ConnectSession,
    err: unknown
  ): Record<string, string> {
    const code =
      err instanceof HttpException && (err.getResponse() as any)?.code;
    // the texts that upstream writes for the person who is connecting
    const message = err instanceof NotEnoughScopes ? err.message : '';

    return {
      status: 'error',
      error:
        code ||
        (/needs to be refreshed/.test(message)
          ? 'wrong_account'
          : 'connect_failed'),
      ...(message ? { message: redactForClient(message) } : {}),
    };
  }
}
