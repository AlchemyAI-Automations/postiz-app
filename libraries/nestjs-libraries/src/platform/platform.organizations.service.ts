import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PlatformOrganizationRow,
  PlatformOrganizationsRepository,
} from '@gitroom/nestjs-libraries/platform/platform.organizations.repository';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  CreatePlatformOrganizationDto,
  ListPlatformOrganizationsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.organizations.dto';
import { ORGANIZATION_PAUSED_MESSAGE } from '@gitroom/nestjs-libraries/platform/platform.post.error';

// The organizations that Creatia creates, one per client. They have no users:
// nothing that connects or publishes asks for one, and nobody signs in to
// them. Never add the super admin user as a member: canUseSuperAdminApi would
// then give the client organization the powers of the super admin one.
@Injectable()
export class PlatformOrganizationsService {
  constructor(
    private _repository: PlatformOrganizationsRepository,
    private _integrationService: IntegrationService,
    private _autopostService: AutopostService
  ) {}

  private describe(row: PlatformOrganizationRow) {
    return {
      id: row.organization.id,
      externalId: row.externalId,
      name: row.organization.name,
      paused: !!row.pausedAt,
      pausedAt: row.pausedAt,
      channels: row.organization._count.Integration,
      createdAt: row.organization.createdAt,
      deletedAt: row.organization.deletedAt,
    };
  }

  // Idempotent by externalId, which the database keeps unique: two requests at
  // the same time end in the same organization. A deleted one comes back.
  async create({ externalId, name }: CreatePlatformOrganizationDto) {
    const existing = await this._repository.getByExternalId(externalId);
    if (!existing) {
      try {
        const row = await this._repository.create(externalId, name);
        return { created: true, ...this.describe(row) };
      } catch (err) {
        if (
          !(err instanceof Prisma.PrismaClientKnownRequestError) ||
          err.code !== 'P2002'
        ) {
          throw err;
        }
      }
    }

    const row =
      existing || (await this._repository.getByExternalId(externalId))!;

    return {
      created: false,
      ...this.describe(
        row.organization.deletedAt
          ? await this._repository.update(row.organization.id, {
              name,
              deletedAt: null,
            })
          : row
      ),
    };
  }

  async list(query: ListPlatformOrganizationsDto) {
    const { page = 0, limit = 50, externalId, includeDeleted } = query;
    const { rows, total } = await this._repository.list({
      page,
      limit,
      externalId,
      includeDeleted: includeDeleted === 'true',
    });

    return {
      organizations: rows.map((row) => this.describe(row)),
      total,
      page,
      limit,
      hasMore: page * limit + rows.length < total,
    };
  }

  // Only organizations created here: the super admin organization, or one that
  // was made in the panel, cannot be paused or deleted by mistake
  private async load(id: string) {
    const row = await this._repository.get(id);
    if (!row || row.organization.deletedAt) {
      throw new HttpException({ msg: 'Organization not found' }, 404);
    }
    return row;
  }

  async get(id: string) {
    return this.describe(await this.load(id));
  }

  async rename(id: string, name: string) {
    await this.load(id);
    return this.describe(await this._repository.update(id, { name }));
  }

  async pause(id: string) {
    const row = await this.load(id);
    if (row.pausedAt) {
      return this.describe(row);
    }

    const paused = await this._repository.update(id, { pausedAt: new Date() });
    await this._integrationService.changeActiveCron(id);
    return this.describe(paused);
  }

  async resume(id: string) {
    const row = await this.load(id);
    if (!row.pausedAt) {
      return this.describe(row);
    }

    const resumed = await this._repository.update(id, { pausedAt: null });
    for (const autopost of await this._autopostService.getAutoposts(id)) {
      if (autopost.active) {
        await this._autopostService.processCron(true, id, autopost.id);
      }
    }
    return this.describe(resumed);
  }

  async delete(id: string) {
    const { organization } = await this.load(id);
    if (!(await this._repository.deleteWithoutChannels(id))) {
      throw new HttpException(
        {
          msg: 'The organization still has channels, delete them first',
          code: 'organization_has_channels',
          channels: organization._count.Integration,
        },
        409
      );
    }

    await this._autopostService.stopAll(id);
    return { id, deleted: true };
  }

  private async isPaused(organizationId: string) {
    return !!(await this._repository.getState(organizationId))?.platform
      ?.pausedAt;
  }

  async assertCanConnect(organizationId: string) {
    const state = await this._repository.getState(organizationId);
    if (!state || state.deletedAt) {
      throw new HttpException({ msg: 'Organization not found' }, 404);
    }

    if (state.platform?.pausedAt) {
      throw new HttpException(
        {
          msg: 'This organization is paused, resume it before connecting channels',
          code: 'organization_paused',
        },
        409
      );
    }
  }

  // Called by the publishing activities. BadBody is what every version of the
  // post workflow - frozen once on main - takes as a final answer: the post
  // ends in ERROR with this message and is never retried or published late.
  async assertCanPublish(integration: {
    organizationId: string;
    providerIdentifier: string;
  }) {
    if (await this.isPaused(integration.organizationId)) {
      throw new BadBody(
        integration.providerIdentifier,
        '{}',
        '{}',
        ORGANIZATION_PAUSED_MESSAGE
      );
    }
  }

  isPlugPaused(plug: { plugId: string } | { orgId: string }) {
    return 'plugId' in plug
      ? this._repository.isPausedByPlug(plug.plugId)
      : this.isPaused(plug.orgId);
  }
}
