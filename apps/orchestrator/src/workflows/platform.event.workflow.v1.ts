import { proxyActivities, sleep } from '@temporalio/workflow';
import type { PlatformEventsActivity } from '@gitroom/orchestrator/activities/platform.events.activity';
import type { PlatformEvent } from '@gitroom/nestjs-libraries/platform/platform.events.service';

const { deliverPlatformEvent } = proxyActivities<PlatformEventsActivity>({
  startToCloseTimeout: '1 minute',
  scheduleToCloseTimeout: '3 days',
  taskQueue: 'main',
  retry: {
    initialInterval: '10 seconds',
    backoffCoefficient: 2,
    maximumInterval: '1 hour',
  },
});

export async function platformEventWorkflowV1(event: PlatformEvent) {
  // The post workflow repeats some errors right away and marks every attempt:
  // the next result of the same post replaces this one while it waits
  if (event.type === 'post.failed') {
    await sleep('30 seconds');
  }

  await deliverPlatformEvent(event);
}
