import { HttpException, Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { PlatformConnectSession } from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';

// The two routes that upstream already had to connect a channel are for our own
// organizations. Their state is short, it is not bound to a network, and it
// lets whoever has it choose the page: a client connects with `authorize`.
@Injectable()
export class PlatformConnectMiddleware implements NestMiddleware {
  constructor(
    private _session: PlatformConnectSession,
    private _organizations: PlatformOrganizationsService
  ) {}

  async use(req: Request, _res: Response, next: NextFunction) {
    const { isPlatform } = await this._organizations.assertCanConnect(
      // @ts-ignore
      req.org.id
    );
    if (isPlatform) {
      throw new HttpException(
        {
          msg: 'Use POST /integrations/authorize for this organization',
          code: 'use_authorize',
        },
        400
      );
    }

    if (req.body?.redirectUrl && this._session.hasRedirectOrigins()) {
      this._session.assertRedirectAllowed(req.body.redirectUrl);
    }

    next();
  }
}
