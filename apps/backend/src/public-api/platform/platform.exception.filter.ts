import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { SubscriptionException } from '@gitroom/backend/services/auth/permissions/permission.exception.class';

// The queries are scoped by organization, so an id of another one is a row
// that does not exist: 404 instead of the 500 of an unknown database error.
// This one alone is what the upstream public controller uses.
@Catch(Prisma.PrismaClientKnownRequestError)
export class PlatformNotFoundFilter extends BaseExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    if (exception.code !== 'P2025') {
      return super.catch(exception, host);
    }

    host
      .switchToHttp()
      .getResponse<Response>()
      .status(404)
      .json({ msg: 'Not found' });
  }
}

// Every error of the platform API is { msg, code? }, the shape that the public
// API already had for its own errors
@Catch(HttpException, NotEnoughScopes)
export class PlatformExceptionFilter {
  catch(exception: HttpException | NotEnoughScopes, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof NotEnoughScopes) {
      response
        .status(409)
        .json({ msg: exception.message, code: 'connect_failed' });
      return;
    }

    const status = exception.getStatus();
    if (exception instanceof SubscriptionException) {
      response
        .status(status)
        .json({ msg: 'The plan does not allow it', code: 'plan_limit' });
      return;
    }

    const body = exception.getResponse() as any;
    if (body?.msg) {
      response.status(status).json(body);
      return;
    }

    // class-validator gives a list, the services of Postiz a text
    const messages = [body?.message ?? exception.message].flat();
    response.status(status).json({
      msg: messages.join('. '),
      ...(messages.length > 1 ? { errors: messages } : {}),
    });
  }
}
