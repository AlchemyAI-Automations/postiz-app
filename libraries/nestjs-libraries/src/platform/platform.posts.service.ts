import { ConflictException, HttpException, Injectable } from '@nestjs/common';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PlatformPostsRepository } from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import {
  ChangePlatformPostDateDto,
  ListPlatformPostChangesDto,
  ListPlatformPostsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.posts.dto';

const toCursor = ({ updatedAt, id }: { updatedAt: Date; id: string }) =>
  Buffer.from(JSON.stringify([updatedAt.toISOString(), id])).toString(
    'base64url'
  );

const fromCursor = (cursor: string) => {
  try {
    const [updatedAt, id] = JSON.parse(
      Buffer.from(cursor, 'base64url').toString()
    );
    if (typeof id === 'string' && !isNaN(Date.parse(updatedAt))) {
      return { updatedAt: new Date(updatedAt), id };
    }
  } catch (err) {}
  throw new HttpException({ msg: 'The cursor is not valid' }, 400);
};

@Injectable()
export class PlatformPostsService {
  constructor(
    private _repository: PlatformPostsRepository,
    private _postsService: PostsService
  ) {}

  list(orgId: string, query: ListPlatformPostsDto) {
    return this._repository.list(orgId, query);
  }

  // Always gives a cursor, also at the end: it is the checkpoint to keep
  async changes(
    orgId: string,
    { cursor, since, limit = 50 }: ListPlatformPostChangesDto
  ) {
    if (!cursor && !since) {
      throw new HttpException({ msg: 'cursor or since is required' }, 400);
    }

    const after = cursor
      ? fromCursor(cursor)
      : { updatedAt: new Date(since!), id: '' };
    const { posts, last, hasMore } = await this._repository.changes(
      orgId,
      after,
      limit
    );
    return { posts, hasMore, cursor: toCursor(last || after) };
  }

  async load(orgId: string, id: string) {
    const post = await this._repository.get(orgId, id);
    if (!post) {
      throw new HttpException({ msg: 'Post not found' }, 404);
    }
    return post;
  }

  async get(orgId: string, id: string) {
    const post = await this.load(orgId, id);
    const thread = this._postsService.arrangePostsByGroup(
      await this._repository.getThread(orgId, post.group)
    );

    return {
      ...post,
      settings: JSON.parse(thread[0]?.settings || '{}'),
      // the first one is the post, the rest are its comments
      thread: thread.map((item) => ({
        id: item.id,
        content: item.content,
        delay: item.delay,
        image: JSON.parse(item.image || '[]'),
        releaseURL: item.releaseURL,
      })),
    };
  }

  // A post that already went out, or that is going out right now, only runs
  // again when the caller says so: scheduling it publishes it once more
  async changeDate(
    orgId: string,
    id: string,
    { date, republish }: ChangePlatformPostDateDto
  ) {
    const post = await this.load(orgId, id);
    const isPublishing =
      post.state === 'QUEUE' && post.publishDate.getTime() <= Date.now();

    if (
      !republish &&
      (post.state === 'PUBLISHED' || post.state === 'ERROR' || isPublishing)
    ) {
      throw new HttpException(
        {
          msg: 'This post was already sent to the network, pass "republish": true to publish it again',
          code: 'republish_required',
        },
        409
      );
    }

    // Never in the past: it would look like one that expired during a pause
    const publishDate = new Date(Math.max(Date.parse(date), Date.now()));
    await this._postsService
      .changeDate(orgId, id, publishDate.toISOString(), 'schedule', {
        state: post.state,
        publishDate: post.publishDate,
      })
      .catch((err) => {
        // it is not the post that was just read anymore, or it is going out
        throw err instanceof ConflictException
          ? new HttpException({ msg: err.message, code: 'post_changed' }, 409)
          : err;
      });
    return this.load(orgId, id);
  }
}
