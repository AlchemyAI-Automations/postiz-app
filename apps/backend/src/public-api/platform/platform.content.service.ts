import { HttpException, Injectable } from '@nestjs/common';
import { AutoPost, Sets, Signatures } from '@prisma/client';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';
import { SignatureService } from '@gitroom/nestjs-libraries/database/prisma/signatures/signature.service';
import { SignatureDto } from '@gitroom/nestjs-libraries/dtos/signature/signature.dto';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { AutopostDto } from '@gitroom/nestjs-libraries/dtos/autopost/autopost.dto';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { WebhooksDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { fetchPublicHttps } from '@gitroom/nestjs-libraries/platform/public.https.fetch';

// The services of the panel save with an upsert: an id that is not of the
// organization creates a new row instead of failing. Here it is a 404, and so
// is a channel of another organization inside of an autopost or a webhook.
@Injectable()
export class PlatformContentService {
  constructor(
    private _setsService: SetsService,
    private _signatureService: SignatureService,
    private _autopostService: AutopostService,
    private _webhooksService: WebhooksService,
    private _postsService: PostsService,
    private _integrationService: IntegrationService
  ) {}

  private own<T extends { id: string }>(rows: T[], id: string, name: string) {
    const row = rows.find((current) => current.id === id);
    if (!row) {
      throw new HttpException({ msg: `${name} not found` }, 404);
    }
    return row;
  }

  private async ownChannels(orgId: string, channels: { id: string }[]) {
    if (!Array.isArray(channels)) {
      throw new HttpException({ msg: 'integrations must be a list' }, 400);
    }

    const own = await this._integrationService.getIntegrationsList(orgId);
    for (const channel of channels) {
      this.own(own, channel?.id, 'Integration');
    }

    const ids = channels.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) {
      throw new HttpException({ msg: 'integrations has a repeated id' }, 400);
    }
    return ids.map((id) => ({ id }));
  }

  private describeSet({ id, name, content, createdAt, updatedAt }: Sets) {
    return { id, name, content, createdAt, updatedAt };
  }

  async sets(orgId: string) {
    return (await this._setsService.getSets(orgId)).map(this.describeSet);
  }

  async saveSet(orgId: string, { name, content }: SetsDto, id?: string) {
    if (id) {
      this.own(await this.sets(orgId), id, 'Set');
    }
    const saved = await this._setsService.createSet(orgId, {
      id,
      name,
      content,
    });
    return this.own(await this.sets(orgId), saved.id, 'Set');
  }

  async deleteSet(orgId: string, id: string) {
    this.own(await this.sets(orgId), id, 'Set');
    await this._setsService.deleteSet(orgId, id);
    return { id, deleted: true };
  }

  private describeSignature({ id, content, autoAdd, createdAt }: Signatures) {
    return { id, content, autoAdd, createdAt };
  }

  async signatures(orgId: string) {
    return (await this._signatureService.getSignaturesByOrgId(orgId)).map(
      this.describeSignature
    );
  }

  async defaultSignature(orgId: string) {
    const signature = await this._signatureService.getDefaultSignature(orgId);
    return { signature: signature ? this.describeSignature(signature) : null };
  }

  async saveSignature(orgId: string, body: SignatureDto, id?: string) {
    if (id) {
      this.own(await this.signatures(orgId), id, 'Signature');
    }
    const saved = await this._signatureService.createOrUpdateSignature(
      orgId,
      body,
      id
    );
    return this.own(await this.signatures(orgId), saved.id, 'Signature');
  }

  async deleteSignature(orgId: string, id: string) {
    this.own(await this.signatures(orgId), id, 'Signature');
    await this._signatureService.deleteSignature(orgId, id);
    return { id, deleted: true };
  }

  private describeAutopost({
    organizationId,
    deletedAt,
    integrations,
    ...autopost
  }: AutoPost) {
    return { ...autopost, integrations: JSON.parse(integrations || '[]') };
  }

  async autoposts(orgId: string) {
    return (await this._autopostService.getAutoposts(orgId)).map(
      this.describeAutopost
    );
  }

  async saveAutopost(orgId: string, body: AutopostDto, id?: string) {
    if (id) {
      this.own(await this.autoposts(orgId), id, 'Autopost');
    }
    const saved = await this._autopostService.createAutopost(
      orgId,
      {
        ...body,
        lastUrl: body.lastUrl || '',
        integrations: await this.ownChannels(orgId, body.integrations),
      },
      id
    );
    return this.own(await this.autoposts(orgId), saved.id, 'Autopost');
  }

  async activateAutopost(orgId: string, id: string, active: boolean) {
    const autopost = this.own(await this.autoposts(orgId), id, 'Autopost');
    await this._autopostService.changeActive(orgId, id, active);
    return { ...autopost, active };
  }

  async deleteAutopost(orgId: string, id: string) {
    this.own(await this.autoposts(orgId), id, 'Autopost');
    await this._autopostService.deleteAutopost(orgId, id);
    return { id, deleted: true };
  }

  testFeed(url: string) {
    return this._autopostService.loadXML(url);
  }

  async webhooks(orgId: string) {
    return (await this._webhooksService.getWebhooks(orgId)).map((webhook) => ({
      id: webhook.id,
      name: webhook.name,
      url: webhook.url,
      // an empty list means every channel
      integrations: webhook.integrations.map(({ integration }) => integration),
      // it had a channel of another organization, and it is never called:
      // save it again with the ones it needs
      inconsistent: webhook.isInconsistent,
      createdAt: webhook.createdAt,
    }));
  }

  async saveWebhook(orgId: string, body: WebhooksDto, id?: string) {
    if (id) {
      this.own(await this.webhooks(orgId), id, 'Webhook');
    }
    const saved = await this._webhooksService.createWebhook(orgId, {
      id: id as string,
      name: body.name,
      url: body.url,
      integrations: await this.ownChannels(orgId, body.integrations),
    });
    return this.own(await this.webhooks(orgId), saved.id, 'Webhook');
  }

  async deleteWebhook(orgId: string, id: string) {
    this.own(await this.webhooks(orgId), id, 'Webhook');
    await this._webhooksService.deleteWebhook(orgId, id);
    return { id, deleted: true };
  }

  // The same body that a published post sends, with a post that does not exist
  async testWebhook(orgId: string, id: string) {
    const webhook = this.own(await this.webhooks(orgId), id, 'Webhook');
    if (webhook.inconsistent) {
      throw new HttpException(
        {
          msg: 'This webhook had a channel of another organization, save it again',
          code: 'webhook_inconsistent',
        },
        409
      );
    }
    const [channel] = webhook.integrations;

    try {
      const response = await fetchPublicHttps(webhook.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          {
            id: 'test',
            content: 'Test',
            publishDate: new Date().toISOString(),
            releaseURL: 'https://example.com/test',
            state: 'PUBLISHED',
            integration: {
              id: channel?.id || 'test',
              name: channel?.name || 'Test',
              providerIdentifier: 'test',
              picture: channel?.picture || null,
              type: 'social',
            },
          },
        ]),
        signal: AbortSignal.timeout(15000),
      });
      await response.body?.cancel();
      return { delivered: response.ok, status: response.status };
    } catch (err) {
      return { delivered: false, status: null };
    }
  }

  async tags(orgId: string) {
    return (await this._postsService.getTags(orgId)).map(
      ({ id, name, color }) => ({ id, name, color })
    );
  }

  async createTag(orgId: string, body: CreateTagDto) {
    const { id, name, color } = await this._postsService.createTag(orgId, body);
    return { id, name, color };
  }

  async editTag(orgId: string, tagId: string, body: CreateTagDto) {
    this.own(await this.tags(orgId), tagId, 'Tag');
    const { id, name, color } = await this._postsService.editTag(
      tagId,
      orgId,
      body
    );
    return { id, name, color };
  }

  async deleteTag(orgId: string, id: string) {
    this.own(await this.tags(orgId), id, 'Tag');
    await this._postsService.deleteTag(id, orgId);
    return { id, deleted: true };
  }
}
