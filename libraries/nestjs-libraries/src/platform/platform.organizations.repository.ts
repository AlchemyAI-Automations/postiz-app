import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PENDING } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { lockOrganization } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { ListPlatformOrganizationsDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

const select = {
  externalId: true,
  organization: {
    select: {
      id: true,
      name: true,
      createdAt: true,
      deletedAt: true,
      _count: { select: { Integration: { where: { deletedAt: null } } } },
    },
  },
} satisfies Prisma.PlatformOrganizationSelect;

export type PlatformOrganizationRow = Prisma.PlatformOrganizationGetPayload<{
  select: typeof select;
}>;

@Injectable()
export class PlatformOrganizationsRepository {
  constructor(
    private _platform: PrismaRepository<'platformOrganization'>,
    private _integration: PrismaRepository<'integration'>,
    private _transaction: PrismaTransaction
  ) {}

  create(externalId: string, name: string) {
    return this._platform.model.platformOrganization.create({
      data: { externalId, organization: { create: { name } } },
      select,
    });
  }

  get(where: { organizationId: string } | { externalId: string }) {
    return this._platform.model.platformOrganization.findUnique({
      where,
      select,
    });
  }

  list({ page = 0, limit = 50, externalId }: ListPlatformOrganizationsDto) {
    const where: Prisma.PlatformOrganizationWhereInput = {
      externalId,
      organization: { deletedAt: null },
    };
    return Promise.all([
      this._platform.model.platformOrganization.findMany({
        where,
        select,
        orderBy: [{ createdAt: 'asc' }, { organizationId: 'asc' }],
        skip: page * limit,
        take: limit,
      }),
      this._platform.model.platformOrganization.count({ where }),
    ]);
  }

  update(organizationId: string, data: { name: string; deletedAt?: null }) {
    return this._platform.model.platformOrganization.update({
      where: { organizationId },
      data: { organization: { update: data } },
      select,
    });
  }

  // How many channels it still has: it is only deleted without any
  deleteWithoutChannels(organizationId: string) {
    return this._transaction.model.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      const channels = await tx.integration.count({
        where: { organizationId, deletedAt: null },
      });
      if (!channels) {
        await tx.organization.update({
          where: { id: organizationId },
          data: { deletedAt: new Date() },
        });
      }
      return channels;
    });
  }

  channelsThatNeedAttention() {
    return this._integration.model.integration.findMany({
      where: {
        deletedAt: null,
        platformUnconfirmed: null,
        organization: { deletedAt: null, platform: { isNot: null } },
        OR: [
          { refreshNeeded: true },
          { inBetweenSteps: true },
          { internalId: { startsWith: PENDING } },
        ],
      },
      select: {
        id: true,
        name: true,
        customName: true,
        providerIdentifier: true,
        organizationId: true,
        organization: { select: { platform: { select: { externalId: true } } } },
        refreshNeeded: true,
        disabled: true,
      },
      orderBy: { id: 'asc' },
    });
  }
}
