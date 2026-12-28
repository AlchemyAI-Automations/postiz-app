import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { lockOrganization } from '@gitroom/nestjs-libraries/platform/platform.connecting';

const platformOrganizationSelect = {
  externalId: true,
  // the one that has not ended, if any
  pauses: { where: { endedAt: null }, select: { startedAt: true } },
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
  select: typeof platformOrganizationSelect;
}>;

@Injectable()
export class PlatformOrganizationsRepository {
  constructor(
    private _platform: PrismaRepository<'platformOrganization'>,
    private _organization: PrismaRepository<'organization'>,
    private _transaction: PrismaTransaction
  ) {}

  create(externalId: string, name: string) {
    return this._platform.model.platformOrganization.create({
      select: platformOrganizationSelect,
      data: {
        externalId,
        organization: {
          create: {
            name,
            // Without Stripe nothing asks for a subscription. With it, the
            // workflows only publish for an organization that has one, the
            // same that createMaxUser gives
            ...(process.env.STRIPE_SECRET_KEY ||
            process.env.STRIPE_PUBLISHABLE_KEY
              ? {
                  subscription: {
                    create: {
                      totalChannels: 1000000,
                      subscriptionTier: 'ULTIMATE' as const,
                      isLifetime: true,
                      period: 'YEARLY' as const,
                    },
                  },
                }
              : {}),
          },
        },
      },
    });
  }

  get(organizationId: string) {
    return this._platform.model.platformOrganization.findUnique({
      where: { organizationId },
      select: platformOrganizationSelect,
    });
  }

  getByExternalId(externalId: string) {
    return this._platform.model.platformOrganization.findUnique({
      where: { externalId },
      select: platformOrganizationSelect,
    });
  }

  async list(query: {
    page: number;
    limit: number;
    externalId?: string;
    includeDeleted: boolean;
  }) {
    const where: Prisma.PlatformOrganizationWhereInput = {
      ...(query.externalId ? { externalId: query.externalId } : {}),
      ...(query.includeDeleted ? {} : { organization: { deletedAt: null } }),
    };

    const [rows, total] = await Promise.all([
      this._platform.model.platformOrganization.findMany({
        where,
        select: platformOrganizationSelect,
        orderBy: [{ createdAt: 'asc' }, { organizationId: 'asc' }],
        skip: query.page * query.limit,
        take: query.limit,
      }),
      this._platform.model.platformOrganization.count({ where }),
    ]);

    return { rows, total };
  }

  update(
    organizationId: string,
    organization: { name: string; deletedAt?: null }
  ) {
    return this._platform.model.platformOrganization.update({
      where: { organizationId },
      select: platformOrganizationSelect,
      data: { organization: { update: organization } },
    });
  }

  // Nothing else changes: every publication asks if its date was in a pause,
  // whenever somebody gets to it
  setPaused(organizationId: string, isPaused: boolean) {
    return this._transaction.model.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      const open = { organizationId, endedAt: null as Date | null };
      if (!isPaused) {
        await tx.platformPause.updateMany({
          where: open,
          data: { endedAt: new Date() },
        });
      } else if (!(await tx.platformPause.count({ where: open }))) {
        await tx.platformPause.create({ data: { organizationId } });
      }
      return tx.platformOrganization.findUniqueOrThrow({
        where: { organizationId },
        select: platformOrganizationSelect,
      });
    });
  }

  // A channel that is being connected holds the row of the organization until
  // it is written: it is counted here, or its connection finds a deleted
  // organization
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

  getState(organizationId: string) {
    return this._organization.model.organization.findUnique({
      where: { id: organizationId },
      select: {
        deletedAt: true,
        platform: {
          select: { pauses: { where: { endedAt: null }, select: { id: true } } },
        },
      },
    });
  }

  async exist() {
    return !!(await this._platform.model.platformOrganization.findFirst({
      select: { organizationId: true },
    }));
  }

  // Connected by somebody who never came back to Creatia, or who was not the
  // person of the session: nobody has to keep their tokens
  discardUnconfirmedChannels(before: Date) {
    return this._transaction.model.$transaction(async (tx) => {
      const where = { createdAt: { lt: before } };
      await tx.integration.updateMany({
        where: { platformUnconfirmed: where },
        data: { deletedAt: new Date(), token: '', refreshToken: '' },
      });
      await tx.platformUnconfirmedChannel.deleteMany({ where });
    });
  }
}
