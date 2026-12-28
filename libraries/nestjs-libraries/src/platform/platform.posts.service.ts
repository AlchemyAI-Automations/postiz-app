import { HttpException, Injectable } from '@nestjs/common';
import { pick } from 'lodash';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId as organizationIdKey,
  postId as postIdKey,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import {
  ChangesPosition,
  PlatformPostsRepository,
  PostSchedule,
} from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import {
  ChangePlatformPostDateDto,
  ListPlatformPostChangesDto,
  ListPlatformPostsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// How long after its `updatedAt` a change can appear in the database
const SETTLE_MS = 5 * 60 * 1000;
// A post this close to its moment is not moved: it could be going out
const TOO_CLOSE_MS = 2 * 60 * 1000;
// Moving a post is one at a time. Temporal has to answer well before the turn
// ends, so a request that was held up never touches what a later one did
const TURN_SECONDS = 60;
const TEMPORAL_MS = 15 * 1000;

const postChanged = () =>
  platformError(
    409,
    'This post is going out, or it changed meanwhile: read it again',
    'post_changed'
  );

@Injectable()
export class PlatformPostsService {
  constructor(
    private _repository: PlatformPostsRepository,
    private _postsService: PostsService,
    private _temporalService: TemporalService
  ) {}

  list(orgId: string, query: ListPlatformPostsDto) {
    return this._repository.list(orgId, query);
  }

  // `updatedAt` is written before the others can see the change. So at the end
  // of a reading the cursor stays a few minutes behind, and what is that recent
  // comes again the next time: repeated is fine, lost is not
  async changes({ since, limit = 100 }: ListPlatformPostChangesDto) {
    const [date, ...id] = since.split('_');
    let position: ChangesPosition = {
      updatedAt: new Date(date),
      id: id.join('_'),
    };
    if (isNaN(position.updatedAt.getTime())) {
      throw platformError(400, 'since is not valid');
    }

    const rows = await this._repository.changes(position, limit + 1);
    const posts = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const settled = new Date(Date.now() - SETTLE_MS);
    position = posts.at(-1) || position;
    if (!hasMore && position.updatedAt > settled) {
      position = { updatedAt: settled, id: '' };
    }
    return {
      posts,
      hasMore,
      cursor: `${position.updatedAt.toISOString()}_${position.id}`,
    };
  }

  async load(orgId: string, id: string) {
    const post = await this._repository.get(orgId, id);
    if (!post) {
      throw platformError(404, 'Post not found');
    }
    return post;
  }

  async get(orgId: string, id: string) {
    const post = await this.load(orgId, id);
    const thread = await this._postsService.getPostsRecursively(id, false, orgId);
    return {
      ...post,
      settings: JSON.parse(thread[0]?.settings || '{}'),
      // the first one is the post, the rest are its comments
      thread: thread.map(({ id, content, delay, image, releaseURL }) => ({
        id,
        content,
        delay,
        image: JSON.parse(image || '[]'),
        releaseURL,
      })),
    };
  }

  // A post that already went out only runs again when the caller says so, and
  // one that is going out is left alone
  async changeDate(orgId: string, id: string, body: ChangePlatformPostDateDto) {
    const key = `platformMovingPost:${id}`;
    const turn = makeId(20);
    if (!(await ioRedis.set(key, turn, 'EX', TURN_SECONDS, 'NX'))) {
      throw postChanged();
    }
    try {
      return await this.move(orgId, id, body, Date.now() + TEMPORAL_MS);
    } finally {
      if ((await ioRedis.get(key)) === turn) {
        await ioRedis.del(key);
      }
    }
  }

  private async move(
    orgId: string,
    id: string,
    { date, republish }: ChangePlatformPostDateDto,
    deadline: number
  ) {
    const post = await this.load(orgId, id);
    if (!republish && ['PUBLISHED', 'ERROR'].includes(post.state)) {
      throw platformError(
        409,
        'This post was already sent to the network, pass "republish": true to publish it again',
        'republish_required'
      );
    }
    if (
      post.state === 'QUEUE' &&
      post.publishDate.getTime() - TOO_CLOSE_MS <= Date.now()
    ) {
      throw postChanged();
    }

    const before: PostSchedule = pick(post, [
      'state',
      'publishDate',
      'releaseId',
      'releaseURL',
    ]);
    const after: PostSchedule = {
      state: post.state === 'DRAFT' ? 'DRAFT' : 'QUEUE',
      publishDate: new Date(date),
      releaseId: null,
      releaseURL: null,
    };
    let isWritten = false;
    try {
      const queue = post.integration.identifier.split('-')[0].toLowerCase();
      await this._temporalService.client
        .getRawClient()!
        .withDeadline(deadline, async () => {
          const series = await this.runsOfSeries(id);
          isWritten = await this._repository.reschedule(orgId, id, before, after);
          if (!isWritten) {
            throw postChanged();
          }
          await this.replaceWorkflow(orgId, id, queue, after.state, series);
        });
    } catch (err: any) {
      // Temporal did not confirm it: the workflow of before goes on, and the
      // date that it has is the one of before
      if (
        isWritten &&
        !(await this._repository.reschedule(orgId, id, after, before))
      ) {
        throw postChanged();
      }
      if (err instanceof HttpException) {
        throw err;
      }
      console.error(`Could not move the post ${id}: ${err?.message}`);
      throw platformError(503, 'The date did not change, try again');
    }
    return this.load(orgId, id);
  }

  // What repeats goes on in a workflow with another name each time
  private async runsOfSeries(id: string) {
    const runs: { workflowId: string; runId: string }[] = [];
    for await (const run of this._temporalService.client
      .getRawClient()!
      .workflow.list({ query: `postId="${id}" AND ExecutionStatus="Running"` })) {
      if (run.workflowId.startsWith(`post_${id}_`)) {
        runs.push(run);
      }
    }
    return runs;
  }

  // PostsService.startWorkflow does the same and does not say when it fails
  private async replaceWorkflow(
    orgId: string,
    id: string,
    taskQueue: string,
    state: PostSchedule['state'],
    series: { workflowId: string; runId?: string }[]
  ) {
    const { workflow } = this._temporalService.client.getRawClient()!;
    const workflowId = `post_${id}`;
    for (const run of state === 'DRAFT' ? [...series, { workflowId }] : series) {
      await workflow
        .getHandle(run.workflowId, run.runId)
        .terminate()
        .catch((err) => {
          if (err?.name !== 'WorkflowNotFoundError') {
            throw err;
          }
        });
    }
    if (state === 'DRAFT') {
      return;
    }

    await workflow.start('postWorkflowV112', {
      workflowId,
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
      args: [{ taskQueue, postId: id, organizationId: orgId }],
      typedSearchAttributes: new TypedSearchAttributes([
        { key: postIdKey, value: id },
        { key: organizationIdKey, value: orgId },
      ]),
    });
  }
}
