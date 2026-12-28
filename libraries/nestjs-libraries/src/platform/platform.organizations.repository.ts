import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { lockOrganization } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { ORGANIZATION_PAUSED_MESSAGE } from '@gitroom/nestjs-libraries/platform/platform.post.error';
import { recordPostsFailed } from '@gitroom/nestjs-libraries/platform/platform.transition';

const platformOrganizationSelect = {
  externalId: true,
  pausedAt: true,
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

  pause(organizationId: string) {
    return this._transaction.model.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      // a second pause does not move the start of the first one
      await tx.platformOrganization.updateMany({
        where: { organizationId, pausedAt: null },
        data: { pausedAt: new Date() },
      });
      return tx.platformOrganization.findUniqueOrThrow({
        where: { organizationId },
        select: platformOrganizationSelect,
      });
    });
  }

  // What expired during the pause fails here, in the same transaction, and not
  // when its workflow gets to it: with the worker down for a while, that would
  // be after the resume, and it would go out late. The dates of the pause stay
  // for the posts that repeat, whose next times are not rows.
  resume(organizationId: string) {
    return this._transaction.model.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      const { pausedAt } = await tx.platformOrganization.findUniqueOrThrow({
        where: { organizationId },
        select: { pausedAt: true },
      });
      if (pausedAt) {
        const now = new Date();
        const missed = await tx.post.updateManyAndReturn({
          where: {
            organizationId,
            state: 'QUEUE',
            deletedAt: null,
            parentPostId: null,
            publishRunId: null,
            publishDate: { lte: now },
          },
          data: { state: 'ERROR', error: ORGANIZATION_PAUSED_MESSAGE },
          select: { id: true },
        });
        await recordPostsFailed(
          tx,
          missed.map(({ id }) => id)
        );
        await tx.platformOrganization.update({
          where: { organizationId },
          data: { pausedAt: null, lastPausedAt: pausedAt, resumedAt: now },
        });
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
        platform: { select: { pausedAt: true } },
      },
    });
  }
}
