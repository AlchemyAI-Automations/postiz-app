import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { WebhooksDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { v4 as uuidv4 } from 'uuid';
import { uniq } from 'lodash';

@Injectable()
export class WebhooksRepository {
  constructor(private _webhooks: PrismaRepository<'webhooks'>) {}

  getTotal(orgId: string) {
    return this._webhooks.model.webhooks.count({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
  }

  // AlchemyAI: without the channels of another organization, that could be
  // linked before the write was checked. A webhook that had one is marked and
  // never called: with its filter gone it would get the posts of every channel
  async getWebhooks(orgId: string) {
    const webhooks = await this._webhooks.model.webhooks.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
      include: {
        integrations: {
          select: {
            integration: {
              select: {
                id: true,
                picture: true,
                name: true,
                organizationId: true,
              },
            },
          },
        },
      },
    });

    return webhooks.map((webhook) => {
      const integrations = webhook.integrations
        .filter(({ integration }) => integration.organizationId === orgId)
        .map(({ integration: { organizationId, ...integration } }) => ({
          integration,
        }));
      return {
        ...webhook,
        integrations,
        isInconsistent: integrations.length !== webhook.integrations.length,
      };
    });
  }

  deleteWebhook(orgId: string, id: string) {
    return this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  async createWebhook(orgId: string, body: WebhooksDto) {
    // AlchemyAI: in one write. Without its channels a webhook gets the posts of
    // all of them, so it can never exist (or stay) without the ones it asked for
    const channels = uniq(body.integrations.map(({ id }) => id)).map((id) => ({
      integrationId: id,
    }));
    const { id } = await this._webhooks.model.webhooks.upsert({
      where: {
        id: body.id || uuidv4(),
        organizationId: orgId,
      },
      create: {
        organizationId: orgId,
        url: body.url,
        name: body.name,
        integrations: {
          create: channels,
        },
      },
      update: {
        url: body.url,
        name: body.name,
        integrations: {
          deleteMany: {},
          create: channels,
        },
      },
    });

    return { id };
  }
}
