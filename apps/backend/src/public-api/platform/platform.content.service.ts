import { Injectable, ValidationPipe } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';
import { SignatureService } from '@gitroom/nestjs-libraries/database/prisma/signatures/signature.service';
import { SignatureDto } from '@gitroom/nestjs-libraries/dtos/signature/signature.dto';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { AutopostRepository } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.repository';
import { AutopostDto } from '@gitroom/nestjs-libraries/dtos/autopost/autopost.dto';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { WebhooksDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';

export const contentKinds = [
  'tags',
  'sets',
  'signatures',
  'autoposts',
  'webhooks',
] as const;
export type ContentKind = (typeof contentKinds)[number];

// What an organization keeps besides its posts, in the services of the panel.
// They save with an upsert: an id that is not of the organization creates a new
// row instead of failing. Here it is a 404, and so is a channel of another
// organization inside of an autopost or a webhook.
@Injectable()
export class PlatformContentService {
  constructor(
    private _setsService: SetsService,
    private _signatureService: SignatureService,
    private _autopostService: AutopostService,
    private _autopostRepository: AutopostRepository,
    private _webhooksService: WebhooksService,
    private _postsService: PostsService,
    private _integrationService: IntegrationService,
    private _temporalService: TemporalService
  ) {}

  private kinds: Record<
    ContentKind,
    {
      dto: new () => object;
      load: (org: string) => Promise<any[]>;
      save: (org: string, body: any, id?: string) => Promise<{ id: string }>;
      delete: (org: string, id: string) => Promise<unknown>;
    }
  > = {
    tags: {
      dto: CreateTagDto,
      load: (org) => this._postsService.getTags(org),
      save: (org, body, id) =>
        id
          ? this._postsService.editTag(id, org, body)
          : this._postsService.createTag(org, body),
      delete: (org, id) => this._postsService.deleteTag(id, org),
    },
    sets: {
      dto: SetsDto,
      load: (org) => this._setsService.getSets(org),
      save: (org, body, id) => this._setsService.createSet(org, { ...body, id }),
      delete: (org, id) => this._setsService.deleteSet(org, id),
    },
    signatures: {
      dto: SignatureDto,
      load: (org) => this._signatureService.getSignaturesByOrgId(org),
      save: (org, body, id) =>
        this._signatureService.createOrUpdateSignature(org, body, id),
      delete: (org, id) => this._signatureService.deleteSignature(org, id),
    },
    autoposts: {
      dto: AutopostDto,
      load: (org) => this._autopostService.getAutoposts(org),
      save: async (org, body, id) => {
        const saved = await this._autopostRepository.createAutopost(
          org,
          { ...body, lastUrl: body.lastUrl || '' },
          id
        );
        await this.runAutopost(org, saved.id, saved.active).catch(async (err) => {
          // or trying again would make another one. Temporal may have started
          // it without saying so
          if (!id) {
            await this._autopostRepository.deleteAutopost(org, saved.id);
            await this.runAutopost(org, saved.id, false);
          }
          throw err;
        });
        return saved;
      },
      delete: (org, id) => this._autopostService.deleteAutopost(org, id),
    },
    webhooks: {
      dto: WebhooksDto,
      load: (org) => this._webhooksService.getWebhooks(org),
      save: (org, body, id) =>
        this._webhooksService.createWebhook(org, { ...body, id }),
      delete: (org, id) => this._webhooksService.deleteWebhook(org, id),
    },
  };

  async list(orgId: string, kind: ContentKind) {
    return (await this.kinds[kind].load(orgId)).map(
      ({ organizationId, orgId: org, deletedAt, integrations, ...row }) => ({
        ...row,
        // the channels, none means all: a text in an autopost, a relation in a
        // webhook
        ...(kind === 'autoposts'
          ? { integrations: JSON.parse(integrations || '[]') }
          : kind === 'webhooks'
          ? {
              integrations: integrations.map(({ integration }: any) => ({
                id: integration.id,
              })),
            }
          : {}),
      })
    );
  }

  private async own(orgId: string, kind: ContentKind, id: string) {
    const row = (await this.list(orgId, kind)).find((own) => own.id === id);
    if (!row) {
      throw platformError(404, `Not found in ${kind}`);
    }
    return row;
  }

  async save(orgId: string, kind: ContentKind, rawBody: unknown, id?: string) {
    const { dto, save } = this.kinds[kind];
    const body = await new ValidationPipe({ transform: true }).transform(
      rawBody,
      { type: 'body', metatype: dto }
    );
    if (id) {
      await this.own(orgId, kind, id);
    }

    if (kind === 'autoposts' || kind === 'webhooks') {
      if (!Array.isArray(body.integrations)) {
        throw platformError(400, 'integrations must be a list');
      }
      const own = await this._integrationService.getIntegrationsList(orgId);
      const ids = [...new Set(body.integrations.map((item: any) => item?.id))];
      if (!ids.every((channel) => own.some(({ id }) => id === channel))) {
        throw platformError(404, 'Integration not found');
      }
      body.integrations = ids.map((channel) => ({ id: channel }));
    }
    return this.own(orgId, kind, (await save(orgId, body, id)).id);
  }

  async delete(orgId: string, kind: ContentKind, id: string) {
    await this.own(orgId, kind, id);
    await this.kinds[kind].delete(orgId, id);
    return { id, deleted: true };
  }

  // The service of the panel does not say when it could not start. One that did
  // not stop asks if it is active before it does anything
  private async runAutopost(orgId: string, id: string, active: boolean) {
    const isDone = await this._temporalService.client
      .getRawClient()!
      .withDeadline(Date.now() + 15000, () =>
        this._autopostService.processCron(active, orgId, id)
      );
    if (active && !isDone) {
      throw platformError(503, 'The autopost did not start, try again');
    }
  }

  async activateAutopost(orgId: string, id: string, active: boolean) {
    await this.own(orgId, 'autoposts', id);
    await this._autopostRepository.changeActive(orgId, id, active);
    await this.runAutopost(orgId, id, active);
    return this.own(orgId, 'autoposts', id);
  }

  // The request that a published post makes, with one that does not exist
  async testWebhook(orgId: string, id: string) {
    const { url } = await this.own(orgId, 'webhooks', id);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          {
            id: 'test',
            content: 'Test',
            releaseURL: 'https://example.com/test',
            state: 'PUBLISHED',
          },
        ]),
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: getSsrfSafeDispatcher(),
        signal: AbortSignal.timeout(15000),
      });
      await response.body?.cancel();
      return { delivered: response.ok, status: response.status };
    } catch (err) {
      return { delivered: false, status: null };
    }
  }
}
