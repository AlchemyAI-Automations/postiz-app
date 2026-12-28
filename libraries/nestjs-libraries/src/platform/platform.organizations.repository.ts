import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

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
    private _organization: PrismaRepository<'organization'>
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
    data: { name?: string; pausedAt?: Date | null; deletedAt?: null }
  ) {
    const { pausedAt, ...organization } = data;

    return this._platform.model.platformOrganization.update({
      where: { organizationId },
      select: platformOrganizationSelect,
      data: {
        ...(pausedAt !== undefined ? { pausedAt } : {}),
        ...(Object.keys(organization).length
          ? { organization: { update: organization } }
          : {}),
      },
    });
  }

  // One statement, so a channel that is connected meanwhile is never left
  // inside a deleted organization
  async deleteWithoutChannels(organizationId: string) {
    const { count } = await this._organization.model.organization.updateMany({
      where: {
        id: organizationId,
        deletedAt: null,
        platform: { isNot: null },
        Integration: { none: { deletedAt: null } },
      },
      data: { deletedAt: new Date() },
    });

    return count === 1;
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

  async isPausedByPlug(plugId: string) {
    return !!(await this._platform.model.platformOrganization.findFirst({
      where: {
        pausedAt: { not: null },
        organization: { plugs: { some: { id: plugId } } },
      },
      select: { organizationId: true },
    }));
  }
}
