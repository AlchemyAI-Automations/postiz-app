import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { PlatformConnectSession } from '@gitroom/nestjs-libraries/platform/platform.connect.session';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';

// The two routes that upstream already had to connect a channel keep working
// as they are, with the rules of the platform: no paused organization, and
// only the redirect origins that are allowed once there is a list
@Injectable()
export class PlatformConnectMiddleware implements NestMiddleware {
  constructor(
    private _session: PlatformConnectSession,
    private _organizations: PlatformOrganizationsService
  ) {}

  async use(req: Request, _res: Response, next: NextFunction) {
    // @ts-ignore
    await this._organizations.assertCanConnect(req.org.id);

    if (req.body?.redirectUrl && this._session.hasRedirectOrigins()) {
      this._session.assertRedirectAllowed(req.body.redirectUrl);
    }

    next();
  }
}
