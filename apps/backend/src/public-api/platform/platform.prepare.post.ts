import { HttpException } from '@nestjs/common';
import { omit } from 'lodash';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { isAllowedUploadPath } from '@gitroom/helpers/utils/valid.url.path';

// AlchemyAI: what POST /posts does with a body before creating it, taken out of
// the upstream controller so that POST /posts/validate cannot say something
// else. The comments are the ones of upstream.
export async function preparePublicPost(
  postsService: PostsService,
  orgId: string,
  rawBody: any
) {
  const body = await postsService.mapTypeToPost(
    {
      ...rawBody,
      // a date per channel is a dashboard feature, the public API keeps one
      // date for the whole request
      posts: Array.isArray(rawBody?.posts)
        ? rawBody.posts.map((post: any) => omit(post, 'date'))
        : rawBody?.posts,
    },
    orgId,
    rawBody?.type === 'draft' || true
  );
  body.type = rawBody.type;

  if (
    process.env.RESTRICT_UPLOAD_DOMAINS &&
    body.posts.some((p) =>
      p.value.some((a) => a.image.some((i) => !isAllowedUploadPath(i.path)))
    )
  ) {
    throw new HttpException(
      {
        msg: `All media must be uploaded through our upload API route and contain the domain: ${process.env.RESTRICT_UPLOAD_DOMAINS}`,
      },
      400
    );
  }

  // Server-side validation — same rules as the dashboard, surfaced as a
  // readable 400 (see PostValidationExceptionFilter).
  const validation = await postsService.validatePosts(orgId, body.posts);

  return { body, validation };
}
