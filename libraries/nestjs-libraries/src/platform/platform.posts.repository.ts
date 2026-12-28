import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { ListPlatformPostsDto } from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';
import { describePostError } from '@gitroom/nestjs-libraries/platform/platform.post.error';

const select = {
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

type PostRow = Prisma.PostGetPayload<{ select: typeof select }>;

export type ChangesPosition = { updatedAt: Date; id: string };

// The state of the posts for Creatia: one row per post and channel, always
// with the reason of a failure. Comments of a thread are part of their post.
@Injectable()
export class PlatformPostsRepository {
  constructor(
    private _post: PrismaRepository<'post'>,
    private _postsRepository: PostsRepository
  ) {}

  private describe({ integration, error, tags, ...post }: PostRow) {
    return {
      ...post,
      // the stored error stays on the row after a retry succeeds
      ...describePostError(
        post.state === 'ERROR' ? error : null,
        this._postsRepository.curatedError(error, integration)
      ),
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
      publishDate: {
        ...(query.startDate ? { gte: new Date(query.startDate) } : {}),
        ...(query.endDate ? { lte: new Date(query.endDate) } : {}),
      },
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
        select,
        orderBy: [{ publishDate: 'asc' }, { id: 'asc' }],
        skip: page * limit,
        take: limit,
      }),
      this._post.model.post.count({ where }),
    ]);
    return { posts: rows.map((row) => this.describe(row)), total };
  }

  // The posts of every client that changed after a position, oldest first
  async changes(after: ChangesPosition, limit: number) {
    const rows = await this._post.model.post.findMany({
      where: {
        organization: { platform: { isNot: null } },
        parentPostId: null,
        updatedAt: { gte: after.updatedAt },
        OR: [
          { updatedAt: { gt: after.updatedAt } },
          { id: { gt: after.id } },
        ],
      },
      select: {
        ...select,
        deletedAt: true,
        organizationId: true,
        organization: { select: { platform: { select: { externalId: true } } } },
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    return rows.map(({ deletedAt, organizationId, organization, ...row }) => ({
      ...this.describe(row),
      organizationId,
      externalId: organization.platform!.externalId,
      deleted: !!deletedAt,
    }));
  }

  async get(organizationId: string, id: string) {
    const row = await this._post.model.post.findFirst({
      where: { id, organizationId, deletedAt: null, parentPostId: null },
      select,
    });
    return row ? this.describe(row) : null;
  }

  // Like PostsRepository.changeDate, only while the post is as it was seen
  async changeDate(
    organizationId: string,
    { id, state, publishDate }: Pick<PostRow, 'id' | 'state' | 'publishDate'>,
    date: Date
  ) {
    const { count } = await this._post.model.post.updateMany({
      where: { id, organizationId, state, publishDate, deletedAt: null },
      data: {
        publishDate: date,
        state: state === 'DRAFT' ? 'DRAFT' : 'QUEUE',
        releaseId: null,
        releaseURL: null,
      },
    });
    return !!count;
  }
}
