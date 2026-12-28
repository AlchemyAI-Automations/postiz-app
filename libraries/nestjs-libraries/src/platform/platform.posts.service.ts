import { Injectable } from '@nestjs/common';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import {
  ChangesPosition,
  PlatformPostsRepository,
} from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import {
  ChangePlatformPostDateDto,
  ListPlatformPostChangesDto,
  ListPlatformPostsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.dto';

// How long after its `updatedAt` a change can appear in the database
const SETTLE_MS = 5 * 60 * 1000;
// The workflow that publishes a post cannot be stopped once it started, and
// stopping it takes a moment
const TOO_CLOSE_MS = 60 * 1000;

@Injectable()
export class PlatformPostsService {
  constructor(
    private _repository: PlatformPostsRepository,
    private _postsService: PostsService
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
  async changeDate(
    orgId: string,
    id: string,
    { date, republish }: ChangePlatformPostDateDto
  ) {
    const post = await this.load(orgId, id);
    const isGoingOut =
      post.state === 'QUEUE' &&
      post.publishDate.getTime() - TOO_CLOSE_MS <= Date.now();
    if (!republish && ['PUBLISHED', 'ERROR'].includes(post.state)) {
      throw platformError(
        409,
        'This post was already sent to the network, pass "republish": true to publish it again',
        'republish_required'
      );
    }

    if (
      isGoingOut ||
      !(await this._repository.changeDate(orgId, post, new Date(date)))
    ) {
      throw platformError(
        409,
        'This post is going out, or it changed meanwhile: read it again',
        'post_changed'
      );
    }

    const changed = await this.load(orgId, id);
    await this._postsService.startWorkflow(
      post.integration.identifier.split('-')[0].toLowerCase(),
      id,
      orgId,
      changed.state
    );
    return changed;
  }
}
