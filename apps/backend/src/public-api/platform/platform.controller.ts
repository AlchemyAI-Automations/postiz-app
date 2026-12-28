import {
  applyDecorators,
  ArgumentsHost,
  CanActivate,
  Catch,
  Controller,
  ExecutionContext,
  HttpException,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';

// The queries are scoped by organization, so an id of another one is a row
// that does not exist: 404 instead of the 500 of an unknown database error.
// This one alone is what the public controller of upstream uses.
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
class PlatformExceptionFilter {
  catch(exception: HttpException | NotEnoughScopes, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof NotEnoughScopes) {
      response
        .status(409)
        .json({ msg: exception.message, code: 'connect_failed' });
      return;
    }

    const body = exception.getResponse() as any;
    response.status(exception.getStatus()).json(
      body?.msg
        ? body
        : // class-validator gives a list, the services of Postiz a text
          { msg: [body?.message ?? exception.message].flat().join('. ') }
    );
  }
}

// An application with OAuth was approved to publish and to read. The person
// never agreed to what these routes do, so they need the key.
class PlatformKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.switchToHttp().getRequest().isOAuthApp) {
      throw new HttpException({ msg: 'Unauthorized' }, 403);
    }
    return true;
  }
}

// AlchemyAI: the controllers of the platform API, see
// alchemyai/PLATFORM_API.md
export const PlatformController = () =>
  applyDecorators(
    ApiTags('Public API'),
    Controller('/public/v1'),
    UseGuards(PlatformKeyGuard),
    UseFilters(PlatformExceptionFilter, PlatformNotFoundFilter)
  );
