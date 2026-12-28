import { omit } from 'lodash';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';
import { isAllowedUploadPath } from '@gitroom/helpers/utils/valid.url.path';

// AlchemyAI: what POST /posts does with a body before creating it, taken out of
// the upstream controller so that POST /posts/validate cannot say something
// else. The comments that are not marked are the ones of upstream.
export async function preparePublicPost(
  postsService: PostsService,
  orgId: string,
  rawBody: any
) {
  // AlchemyAI: anything else would be saved as a post that is scheduled
  if (!['draft', 'schedule', 'now', 'update'].includes(rawBody?.type)) {
    throw platformError(400, 'type must be draft, schedule, now or update');
  }
  if (!Array.isArray(rawBody.posts)) {
    throw platformError(400, 'posts must be a list');
  }
  const body = await postsService.mapTypeToPost(
    {
      ...rawBody,
      // a date per channel is a dashboard feature, the public API keeps one
      // date for the whole request
      posts: rawBody.posts.map((post: any) => omit(post, 'date')),
    },
    orgId,
    rawBody?.type === 'draft' || true
  );
  body.type = rawBody.type;

  // AlchemyAI: a negative one publishes again and again without waiting
  if (body.inter && !(Number.isInteger(body.inter) && body.inter > 0)) {
    throw platformError(400, 'inter must be a whole number of days');
  }
  // AlchemyAI: with an id that does not exist it would create the post, and
  // leave it scheduled
  for (const { value } of body.type === 'update' ? body.posts : []) {
    const post =
      value[0].id && (await postsService.getPostById(value[0].id, orgId));
    if (!post || post.deletedAt || post.parentPostId) {
      throw platformError(404, 'Post not found');
    }
  }

  if (
    process.env.RESTRICT_UPLOAD_DOMAINS &&
    body.posts.some((p) =>
      p.value.some((a) => a.image.some((i) => !isAllowedUploadPath(i.path)))
    )
  ) {
    throw platformError(
      400,
      `All media must be uploaded through our upload API route and contain the domain: ${process.env.RESTRICT_UPLOAD_DOMAINS}`
    );
  }

  // Server-side validation — same rules as the dashboard, surfaced as a
  // readable 400 (see PostValidationExceptionFilter).
  return {
    body,
    validation: await postsService.validatePosts(orgId, body.posts),
  };
}
