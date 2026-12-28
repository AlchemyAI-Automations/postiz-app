import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { ListPlatformPostsDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.posts.dto';
import { describePostError } from '@gitroom/nestjs-libraries/platform/platform.post.error';

const platformPostSelect = {
  id: true,
  group: true,
  batchId: true,
  state: true,
  publishDate: true,
  updatedAt: true,
  intervalInDays: true,
  releaseId: true,
  releaseURL: true,
  content: true,
  error: true,
  integration: {
    select: {
      id: true,
      name: true,
      customName: true,
      picture: true,
      providerIdentifier: true,
    },
  },
  tags: {
    where: { tag: { deletedAt: null } },
    select: { tag: { select: { id: true, name: true, color: true } } },
  },
} satisfies Prisma.PostSelect;

const CHANGES_DELAY_MS = 60_000;

type PlatformPostRow = Prisma.PostGetPayload<{
  select: typeof platformPostSelect;
}>;

// The state of the posts for Creatia: one row per post and channel, always
// with the reason of a failure. Comments of a thread are part of their post.
@Injectable()
export class PlatformPostsRepository {
  constructor(
    private _post: PrismaRepository<'post'>,
    private _postsRepository: PostsRepository
  ) {}

  private describe({ integration, tags, error, ...post }: PlatformPostRow) {
    return {
      ...post,
      // the stored error stays on the row after a retry succeeds
      ...(post.state === 'ERROR'
        ? describePostError(
            error,
            this._postsRepository.curatedError(error, integration)
          )
        : { error: null, errorCode: null }),
      integration: {
        id: integration.id,
        identifier: integration.providerIdentifier,
        name: integration.customName || integration.name,
        picture: integration.picture,
      },
      tags: tags.map(({ tag }) => tag),
    };
  }

  async list(organizationId: string, query: ListPlatformPostsDto) {
    const { page = 0, limit = 50 } = query;
    const where: Prisma.PostWhereInput = {
      organizationId,
      deletedAt: null,
      parentPostId: null,
      ...(query.startDate || query.endDate
        ? {
            publishDate: {
              ...(query.startDate ? { gte: new Date(query.startDate) } : {}),
              ...(query.endDate ? { lte: new Date(query.endDate) } : {}),
            },
          }
        : {}),
      ...(query.state?.length ? { state: { in: query.state } } : {}),
      ...(query.integration?.length
        ? { integrationId: { in: query.integration } }
        : {}),
      ...(query.group ? { group: query.group } : {}),
      ...(query.batch ? { batchId: query.batch } : {}),
    };

    const [rows, total] = await Promise.all([
      this._post.model.post.findMany({
        where,
        select: platformPostSelect,
        orderBy: [{ publishDate: 'asc' }, { id: 'asc' }],
        skip: page * limit,
        take: limit,
      }),
      this._post.model.post.count({ where }),
    ]);

    return {
      posts: rows.map((row) => this.describe(row)),
      total,
      page,
      limit,
      hasMore: page * limit + rows.length < total,
    };
  }

  // The posts that changed since a checkpoint, oldest change first. The
  // checkpoint is the last row that was read, not a page: a post that changes
  // meanwhile moves to the end and comes again, and no other one is skipped.
  // The window ends a minute ago, because `updatedAt` is written before its
  // transaction is visible. A longer one would still be missed: PLATFORM_API.md
  // asks for a full reading now and then.
  async changes(
    organizationId: string,
    after: { updatedAt: Date; id: string },
    limit: number
  ) {
    const until = new Date(Date.now() - CHANGES_DELAY_MS);
    const rows = await this._post.model.post.findMany({
      where: {
        organizationId,
        parentPostId: null,
        updatedAt: { gte: after.updatedAt, lte: until },
        OR: [
          { updatedAt: { gt: after.updatedAt } },
          { updatedAt: after.updatedAt, id: { gt: after.id } },
        ],
      },
      select: { ...platformPostSelect, deletedAt: true },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    return {
      posts: page.map(({ deletedAt, ...row }) => ({
        ...this.describe(row),
        deleted: !!deletedAt,
      })),
      last: page.at(-1),
      hasMore: rows.length > limit,
    };
  }

  async get(organizationId: string, id: string) {
    const row = await this._post.model.post.findFirst({
      where: { id, organizationId, deletedAt: null, parentPostId: null },
      select: platformPostSelect,
    });

    return row ? this.describe(row) : null;
  }

  getThread(organizationId: string, group: string) {
    return this._post.model.post.findMany({
      where: { organizationId, group, deletedAt: null },
      select: {
        id: true,
        parentPostId: true,
        content: true,
        delay: true,
        image: true,
        settings: true,
        releaseURL: true,
      },
    });
  }

  // For the events: any organization, because the id comes from a workflow
  async getForEvent(id: string) {
    const row = await this._post.model.post.findFirst({
      where: { id, deletedAt: null, parentPostId: null },
      select: {
        ...platformPostSelect,
        organizationId: true,
        organization: { select: { platform: { select: { externalId: true } } } },
      },
    });

    if (!row) {
      return null;
    }

    const { organizationId, organization, ...post } = row;
    return {
      ...this.describe(post),
      orgId: organizationId,
      externalId: organization.platform?.externalId || null,
    };
  }
}
