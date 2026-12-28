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
  Authorization,
  PlatformConnectSession,
  ReturnAddress,
} from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import {
  platformConnection,
  runPlatformConnection,
} from '@gitroom/nestjs-libraries/platform/platform.gate';
import { redactForClient } from '@gitroom/nestjs-libraries/platform/platform.post.error';

type ConnectedChannel = {
  id: string;
  inBetweenSteps: boolean;
  pages?: unknown[];
};

const CALLBACK_TTL_SECONDS = 600;
const WAIT_SECONDS = 25;

// Runs the callback of the panel for a connection of Creatia. The panel keeps
// the organization, the verifier and the account to reconnect under the state
// that the platform saw, and that state alone lets anybody choose the page of
// the channel. Here they live under one that never leaves this process, and
// only while the callback runs.
export async function withCallbackState<T>(
  { orgId, codeVerifier, refresh }: Omit<Authorization, 'provider'>,
  callback: (state: string) => Promise<T>,
  // the one of Creatia, when a browser is connecting
  creatiaState?: string
): Promise<T> {
  const state = makeSecureId(43);
  const keys = {
    [`organization:${state}`]: orgId,
    [`login:${state}`]: codeVerifier,
    [`refresh:${state}`]: refresh,
  };
  try {
    for (const [key, value] of Object.entries(keys)) {
      if (value) {
        await ioRedis.set(key, value, 'EX', CALLBACK_TTL_SECONDS);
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
  constructor(
    private _session: PlatformConnectSession,
    private _organizations: PlatformOrganizationsService
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler
  ): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<Request>();
    const returnAddress = await this._session.getReturnAddress(
      request.body?.state
    );
    return returnAddress
      ? from(this.goBack(request, returnAddress, next))
      : next.handle();
  }

  private async goBack(
    request: Request,
    returnAddress: ReturnAddress,
    next: CallHandler
  ) {
    const state = request.body.state;
    if (returnAddress.resultUrl) {
      return { platformRedirect: returnAddress.resultUrl };
    }

    // Before anything else, a cancellation included
    const claim = await this._session.claim(state);
    if ('claimedAt' in claim) {
      return {
        platformRedirect: await this.waitForResult(state, claim.claimedAt),
      };
    }

    const { authorization } = claim;
    const result: Record<string, string> = authorization
      ? await this.connect(
          request,
          authorization,
          returnAddress.state,
          next
        ).catch((err) => {
          console.error(
            `Could not connect ${returnAddress.integration} for Creatia: ${redactForClient(
              String(err?.message || err)
            )}`
          );
          return this.describeError(err);
        })
      : { status: 'error', error: 'link_expired' };
    return { platformRedirect: await this.finish(state, returnAddress, result) };
  }

  private async finish(
    state: string,
    returnAddress: ReturnAddress,
    result: Record<string, string>
  ) {
    const resultUrl = this._session.resultUrl(returnAddress, result);
    await this._session.saveReturnAddress(state, { ...returnAddress, resultUrl });
    return resultUrl;
  }

  // The same callback twice (a reload): the second one waits for the first,
  // and never says that it failed while it goes on
  private async waitForResult(state: string, claimedAt: number) {
    for (let second = 0; ; second++) {
      const current = (await this._session.getReturnAddress(state))!;
      if (current.resultUrl) {
        return current.resultUrl;
      }
      if (Date.now() - claimedAt > CALLBACK_TTL_SECONDS * 1000) {
        return this._session.resultUrl(current, {
          status: 'error',
          error: 'connect_failed',
        });
      }
      if (second === WAIT_SECONDS) {
        return this._session.resultUrl(current, { status: 'processing' });
      }
      await timer(1000);
    }
  }

  private async connect(
    request: Request,
    authorization: Authorization,
    creatiaState: string,
    next: CallHandler
  ): Promise<Record<string, string>> {
    // the person said no on the platform
    if (request.body.error || !request.body.code) {
      return { status: 'error', error: 'access_denied' };
    }

    // the callback of a network with the state of another one
    if (request.params.integration !== authorization.provider) {
      return { status: 'error', error: 'connect_failed' };
    }

    await this._organizations.assertCanConnect(authorization.orgId);
    const channel = await withCallbackState(
      authorization,
      (state) => {
        request.body.state = state;
        return lastValueFrom(next.handle()).catch((err) => {
          throw platformConnection()?.isWrongAccount
            ? new HttpException({ msg: err?.message, code: 'wrong_account' }, 409)
            : err;
        }) as Promise<ConnectedChannel>;
      },
      creatiaState
    );

    if (channel.inBetweenSteps && Array.isArray(channel.pages)) {
      await this._session.saveOptions(channel.id, channel.pages);
    }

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
