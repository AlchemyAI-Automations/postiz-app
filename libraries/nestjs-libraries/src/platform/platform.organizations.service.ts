import { Injectable } from '@nestjs/common';
import {
  PlatformOrganizationRow,
  PlatformOrganizationsRepository,
} from '@gitroom/nestjs-libraries/platform/platform.organizations.repository';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import {
  CreatePlatformOrganizationDto,
  ListPlatformOrganizationsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';

// The organizations that Creatia creates, one per client. They have no users:
// nothing that connects or publishes asks for one, and nobody signs in to
// them. Never add the super admin user as a member: canUseSuperAdminApi would
// then give the client organization the powers of the super admin one.
@Injectable()
export class PlatformOrganizationsService {
  constructor(
    private _repository: PlatformOrganizationsRepository,
    private _autopostService: AutopostService
  ) {}

  private describe({ externalId, organization }: PlatformOrganizationRow) {
    const { _count, ...rest } = organization;
    return { ...rest, externalId, channels: _count.Integration };
  }

  // Idempotent by externalId, which the database keeps unique: two requests at
  // the same time end in the same organization. A deleted one comes back.
  async create({ externalId, name }: CreatePlatformOrganizationDto) {
    const created = await this._repository
      .create(externalId, name)
      .catch((err) => {
        if (err?.code !== 'P2002') {
          throw err;
        }
        return null;
      });
    if (created) {
      return { created: true, ...this.describe(created) };
    }

    const row = (await this._repository.get({ externalId }))!;
    const { id, deletedAt } = row.organization;
    return {
      created: false,
      ...this.describe(
        deletedAt
          ? await this._repository.update(id, { name, deletedAt: null })
          : row
      ),
    };
  }

  async list(query: ListPlatformOrganizationsDto) {
    const [rows, total] = await this._repository.list(query);
    return { organizations: rows.map((row) => this.describe(row)), total };
  }

  // Only organizations created here: the super admin organization, or one that
  // was made in the panel, cannot be renamed or deleted by mistake
  async get(id: string) {
    const row = await this._repository.get({ organizationId: id });
    if (!row || row.organization.deletedAt) {
      throw platformError(404, 'Organization not found');
    }
    return this.describe(row);
  }

  async rename(id: string, name: string) {
    await this.get(id);
    return this.describe(await this._repository.update(id, { name }));
  }

  async delete(id: string) {
    await this.get(id);
    if (await this._repository.deleteWithoutChannels(id)) {
      throw platformError(
        409,
        'The organization still has channels, delete them first',
        'organization_has_channels'
      );
    }

    await this._autopostService.stopAll(id);
    return { id, deleted: true };
  }

  async channelsThatNeedAttention() {
    const channels = await this._repository.channelsThatNeedAttention();
    return channels.map(
      ({ organization, customName, providerIdentifier, ...channel }) => ({
        ...channel,
        name: customName || channel.name,
        identifier: providerIdentifier,
        externalId: organization.platform!.externalId,
      })
    );
  }
}
