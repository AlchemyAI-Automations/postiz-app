import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PlatformPostsService } from '@gitroom/nestjs-libraries/platform/platform.posts.service';
import {
  PlatformExceptionFilter,
  PlatformNotFoundFilter,
} from '@gitroom/backend/public-api/platform/platform.exception.filter';
import { preparePublicPost } from '@gitroom/backend/public-api/platform/platform.prepare.post';
import {
  CreatePublicCommentDto,
  ResolveCommentDto,
} from '@gitroom/nestjs-libraries/dtos/comments/add.comment.dto';
import {
  ChangePlatformPostDateDto,
  ListPlatformPostChangesDto,
  ListPlatformPostsDto,
} from '@gitroom/nestjs-libraries/dtos/platform/platform.posts.dto';

// AlchemyAI: the state of the posts and what the panel does with one that
// already exists. See alchemyai/PLATFORM_API.md
@ApiTags('Public API')
@Controller('/public/v1')
@UseFilters(PlatformExceptionFilter, PlatformNotFoundFilter)
export class PlatformPostsController {
  constructor(
    private _posts: PlatformPostsService,
    private _postsService: PostsService
  ) {}

  @Get('/find-slot')
  async findSlot(@GetOrgFromRequest() org: Organization) {
    return { date: await this._postsService.findFreeDateTime(org.id) };
  }

  @Get('/posts/list')
  list(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ListPlatformPostsDto
  ) {
    return this._posts.list(org.id, query);
  }

  @Get('/posts/changes')
  changes(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ListPlatformPostChangesDto
  ) {
    return this._posts.changes(org.id, query);
  }

  // The body of POST /posts, with the same checks and without creating it
  @Post('/posts/validate')
  @HttpCode(200)
  async validate(@GetOrgFromRequest() org: Organization, @Body() rawBody: any) {
    const { body, validation } = await preparePublicPost(
      this._postsService,
      org.id,
      rawBody
    );
    return {
      valid: validation.every(
        ({ valid, errors, emptyContent, tooLong }) =>
          !emptyContent &&
          (body.type === 'draft' || (valid && errors === true && !tooLong))
      ),
      posts: validation,
    };
  }

  @Get('/posts/:id')
  get(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._posts.get(org.id, id);
  }

  @Put('/posts/:id/date')
  changeDate(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChangePlatformPostDateDto
  ) {
    return this._posts.changeDate(org.id, id, body);
  }

  @Get('/posts/:id/statistics')
  async statistics(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    await this._posts.load(org.id, id);
    return this._postsService.getStatistics(org.id, id, true);
  }

  @Get('/posts/:id/release-url')
  async releaseUrl(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    await this._posts.load(org.id, id);
    return this._postsService.getReleaseURL(org.id, id);
  }

  @Get('/posts/:id/comments')
  async comments(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    await this._posts.load(org.id, id);
    return { comments: await this._postsService.getComments(id) };
  }

  @Post('/posts/:id/comments')
  async createComment(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: CreatePublicCommentDto
  ) {
    await this._posts.load(org.id, id);
    const comment = await this._postsService.createPublicComment(
      id,
      body,
      null,
      '',
      true
    );
    return {
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      content: comment.content,
      name: comment.displayName,
      createdAt: comment.createdAt,
    };
  }

  @Put('/comments/:id/resolve')
  async resolveComment(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ResolveCommentDto
  ) {
    const comment = await this._postsService.resolveComment(
      org.id,
      id,
      body.resolved
    );
    return { id: comment.id, resolvedAt: comment.resolvedAt };
  }
}
