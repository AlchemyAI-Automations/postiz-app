import { HttpException, Injectable } from '@nestjs/common';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PlatformPostsRepository } from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import {
  ChangePlatformPostDateDto,
  ListPlatformPostsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.posts.dto';

@Injectable()
export class PlatformPostsService {
  constructor(
    private _repository: PlatformPostsRepository,
    private _postsService: PostsService
  ) {}

  list(orgId: string, query: ListPlatformPostsDto) {
    return this._repository.list(orgId, query);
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

    await this._postsService.changeDate(orgId, id, date, 'schedule');
    return this.load(orgId, id);
  }
}
