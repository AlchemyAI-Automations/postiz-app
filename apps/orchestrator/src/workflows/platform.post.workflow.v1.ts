import { proxyActivities, sleep } from '@temporalio/workflow';
import { sortBy } from 'lodash';
import type { PlatformPostActivity } from '@gitroom/orchestrator/activities/platform.post.activity';
import type { StepOutcome } from '@gitroom/nestjs-libraries/platform/platform.publications.service';

// ~30 minutes, like the posts of everybody
const MAX_CHECKS = 90;

// Only the database: again until it answers, a post never goes out without them
const { claimPublication, recordPublication, followPublication } =
  proxyActivities<PlatformPostActivity>({
    startToCloseTimeout: '2 minutes',
    retry: { initialInterval: '2 seconds', maximumInterval: '1 minute' },
  });

// AlchemyAI: one publication of a post of Creatia, started close to its date by
// PlatformPublicationsService.start. What a run may do and what is over is
// decided there, with the row of the publication: this only gives the steps.
// Frozen once it is on main, like the rest.
export async function platformPostWorkflowV1({
  publicationId,
  dueAt,
  taskQueue,
}: {
  publicationId: string;
  dueAt: string;
  taskQueue: string;
}) {
  // An attempt that was already sending does not send again, so the ones that
  // fail can be repeated by the server
  const { sendPublication } = proxyActivities<PlatformPostActivity>({
    taskQueue,
    startToCloseTimeout: '30 minutes',
    heartbeatTimeout: '3 minutes',
    retry: {
      maximumAttempts: 5,
      backoffCoefficient: 1,
      initialInterval: '20 seconds',
    },
  });
  const { checkPublication } = proxyActivities<PlatformPostActivity>({
    taskQueue,
    startToCloseTimeout: '2 minutes',
    retry: {
      maximumAttempts: 5,
      backoffCoefficient: 1,
      initialInterval: '10 seconds',
    },
  });
  // it can leave something on the network, and nobody writes down if it did
  const { plugPublication } = proxyActivities<PlatformPostActivity>({
    taskQueue,
    startToCloseTimeout: '10 minutes',
    retry: { maximumAttempts: 1 },
  });

  await sleep(Math.max(0, Date.parse(dueAt) - Date.now()));

  const claimed = await claimPublication(publicationId);
  if (!claimed) {
    return;
  }
  const { organizationId, postId, steps } = claimed;

  const publish = async (step: number, stepDueAt: string): Promise<StepOutcome> => {
    const input = { publicationId, organizationId, postId, step, dueAt: stepDueAt };
    try {
      let outcome = await sendPublication(input);
      for (let check = 0; outcome.status !== 'over'; check++) {
        if (outcome.status === 'interrupted' || check === MAX_CHECKS) {
          return { status: 'interrupted' };
        }
        outcome = await checkPublication({
          ...input,
          pendingData: outcome.pendingData,
        });
        if (outcome.status === 'ready') {
          outcome = await sendPublication({
            ...input,
            pendingData: outcome.pendingData,
          });
        }
        if (outcome.status === 'pending') {
          await sleep('20 seconds');
        }
      }
      return outcome;
    } catch (err) {
      // no attempt gave an answer: the phase of the row says what that means
      return { status: 'interrupted' };
    }
  };

  let releaseId = '';
  for (let step = claimed.step; step < Math.max(steps.length, 1); step++) {
    if (step) {
      await sleep(steps[step].delay * 60_000);
    }
    const outcome = await publish(step, step ? new Date().toISOString() : dueAt);
    const recorded = await recordPublication(
      publicationId,
      step,
      {
        stepPostId: steps[step]?.id || postId,
        isLast: step >= steps.length - 1,
      },
      outcome
    );
    if (!recorded || outcome.status !== 'over' || 'error' in outcome.result) {
      return;
    }
    releaseId = releaseId || outcome.result.releaseId;
  }

  const published = Date.now();
  const plugs = sortBy(
    await followPublication(organizationId, postId, releaseId),
    'delay'
  );
  const finished = new Set<string>();
  for (const plug of plugs) {
    const plugDueAt = published + Number(plug.delay || 0);
    await sleep(Math.max(0, plugDueAt - Date.now()));
    if (plug.plugId && finished.has(plug.plugId)) {
      continue;
    }
    try {
      const isFinished = await plugPublication(
        publicationId,
        organizationId,
        releaseId,
        plug,
        new Date(plugDueAt).toISOString()
      );
      if (isFinished && plug.plugId) {
        finished.add(plug.plugId);
      }
    } catch (err) {
      /**empty - it is not repeated**/
    }
  }
}
