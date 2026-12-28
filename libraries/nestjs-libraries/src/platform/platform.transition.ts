import { Prisma } from '@prisma/client';
import { Context } from '@temporalio/activity';
import { randomUUID } from 'crypto';

// Longer than any publication: 30 minutes to prepare, 30 of checks and 30 to
// finish, with their repetitions. Past this, the run that claimed the post is
// gone and nobody knows what it sent.
const IN_FLIGHT_MS = 3 * 60 * 60 * 1000;

// The failures wait before they are sent: the workflow repeats some errors
// right away, and the next result of the post replaces this one
const FAILURE_SETTLE_MS = 30_000;

export const isEventsEnabled = () =>
  !!process.env.CREATIA_EVENTS_URL && !!process.env.CREATIA_EVENTS_SECRET;

export type PublishingRun = {
  runId: string;
  workflowId: string;
  activityId: string;
  // the post that the workflow publishes (`post_<id>`, or `post_<id>_<random>`
  // for the next time of a post that repeats)
  postId: string | null;
};

// The workflow run that this code works for, null outside of an activity
export const currentRun = (): PublishingRun | null => {
  try {
    const { workflowExecution, activityId } = Context.current().info;
    return {
      ...workflowExecution!,
      activityId,
      postId: /^post_([^_]+)/.exec(workflowExecution!.workflowId)?.[1] || null,
    };
  } catch (err) {
    return null;
  }
};

export const inFlightSince = () => new Date(Date.now() - IN_FLIGHT_MS);

// A post that a run claimed and has no result yet: it may be on its way to the
// network right now
export const notInFlight = (): Pick<Prisma.PostWhereInput, 'NOT'> => ({
  NOT: {
    state: 'QUEUE',
    publishRunId: { not: null },
    publishClaimedAt: { gt: inFlightSince() },
  },
});

// What makes the post belong to a new schedule: a run of the previous one can
// no longer claim it
export const newSchedule = {
  publishRunId: null as string | null,
  publishClaimedAt: null as Date | null,
  scheduleVersion: { increment: 1 },
};

// The result of a run only goes on the post while no other run has it. The
// posts that repeat have a new run every time.
export const ownedByRun = (): Pick<Prisma.PostWhereInput, 'OR'> => {
  const run = currentRun();
  return run
    ? {
        OR: [
          { publishRunId: null },
          { publishRunId: run.runId },
          { intervalInDays: { not: null } },
        ],
      }
    : {};
};

// Goes inside the `data` of the update of a post, so that both are written or
// none is. Only for the post of the workflow, not for its comments.
export const postEvent = (
  postId: string,
  type: 'post.published' | 'post.failed'
): Pick<Prisma.PostUpdateInput, 'platformEvents'> => {
  const run = currentRun();
  if (!isEventsEnabled() || run?.postId !== postId) {
    return {};
  }

  return {
    platformEvents: {
      create: {
        type,
        dedupeKey: `${run.runId}:${run.activityId}`,
        nextAttemptAt: new Date(
          Date.now() + (type === 'post.failed' ? FAILURE_SETTLE_MS : 0)
        ),
      },
    },
  };
};

// Runs the update of a post from an activity. An activity that is repeated
// after its update was committed finds its own event, and a run that lost the
// post finds another one there: in both cases there is nothing left to write.
export async function applyTransition<T>(
  update: () => Promise<T>
): Promise<T | null> {
  try {
    return await update();
  } catch (err) {
    if (
      currentRun() &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      (err.code === 'P2025' ||
        (err.code === 'P2002' &&
          String(err.meta?.target).includes('dedupeKey')))
    ) {
      return null;
    }
    throw err;
  }
}

// Inside the transaction that marks the channel, and only when it was not
// marked before
export const recordReconnectNeeded = async (
  tx: Prisma.TransactionClient,
  integrationId: string
) => {
  if (!isEventsEnabled()) {
    return;
  }

  await tx.platformEvent.create({
    data: {
      type: 'channel.reconnect_needed',
      dedupeKey: randomUUID(),
      integrationId,
    },
  });
};

// For the posts that a resume leaves out, whatever run they had
export const recordPostsFailed = async (
  tx: Prisma.TransactionClient,
  postIds: string[]
) => {
  if (!isEventsEnabled() || !postIds.length) {
    return;
  }

  await tx.platformEvent.createMany({
    data: postIds.map((postId) => ({
      type: 'post.failed',
      dedupeKey: randomUUID(),
      postId,
    })),
  });
};
