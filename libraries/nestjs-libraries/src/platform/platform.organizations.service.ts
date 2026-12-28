import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PlatformOrganizationRow,
  PlatformOrganizationsRepository,
} from '@gitroom/nestjs-libraries/platform/platform.organizations.repository';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import {
  CreatePlatformOrganizationDto,
  ListPlatformOrganizationsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.organizations.dto';
import {
  organizationNotFound,
  organizationPaused,
} from '@gitroom/nestjs-libraries/platform/platform.connecting';

const ASK_AGAIN_MS = 55 * 1000;
// To confirm a channel that somebody connected in a browser
const CONFIRM_MS = 24 * 60 * 60 * 1000;

// The organizations that Creatia creates, one per client. They have no users:
// nothing that connects or publishes asks for one, and nobody signs in to
// them. Never add the super admin user as a member: canUseSuperAdminApi would
// then give the client organization the powers of the super admin one.
@Injectable()
export class PlatformOrganizationsService {
  private _exist = false;
  private _askedAt = 0;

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
      paused: !!row.pauses.length,
      pausedAt: row.pauses[0]?.startedAt || null,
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
      throw organizationNotFound();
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
    await this.load(id);
    const paused = await this._repository.setPaused(id, true);
    await this._integrationService.changeActiveCron(id);
    return this.describe(paused);
  }

  async resume(id: string) {
    const { pauses } = await this.load(id);
    const resumed = await this._repository.setPaused(id, false);
    // the pause ended their workflows
    for (const autopost of pauses.length
      ? await this._autopostService.getAutoposts(id)
      : []) {
      if (autopost.active) {
        await this._autopostService.processCron(true, id, autopost.id);
      }
    }
    return this.describe(resumed);
  }

  async delete(id: string) {
    await this.load(id);
    const channels = await this._repository.deleteWithoutChannels(id);
    if (channels) {
      throw new HttpException(
        {
          msg: 'The organization still has channels, delete them first',
          code: 'organization_has_channels',
          channels,
        },
        409
      );
    }

    await this._autopostService.stopAll(id);
    return { id, deleted: true };
  }

  // An early answer for the person. What decides is the transaction that
  // writes the channel (platform.connecting.ts)
  async assertCanConnect(id: string) {
    const state = await this._repository.getState(id);
    if (!state || state.deletedAt) {
      throw organizationNotFound();
    }
    if (state.platform?.pauses.length) {
      throw organizationPaused();
    }
    return { isPlatform: !!state.platform };
  }

  // Asked once a minute while there is none, whoever wants to know
  async exist() {
    if (!this._exist && Date.now() - this._askedAt >= ASK_AGAIN_MS) {
      this._askedAt = Date.now();
      this._exist = await this._repository.exist();
    }
    return this._exist;
  }

  discardUnconfirmedChannels() {
    return this._repository.discardUnconfirmedChannels(
      new Date(Date.now() - CONFIRM_MS)
    );
  }
}
