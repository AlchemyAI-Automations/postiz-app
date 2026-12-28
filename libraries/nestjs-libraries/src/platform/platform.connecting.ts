import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AsyncLocalStorage } from 'async_hooks';

// Set while a connection that Creatia started is being written. What is
// different for it is decided in IntegrationService.createOrUpdateIntegration
const connecting = new AsyncLocalStorage<{ attempt: string }>();

export const runPlatformConnection = <T>(
  attempt: string,
  connect: () => Promise<T>
): Promise<T> => connecting.run({ attempt }, connect);

export const platformConnection = () => connecting.getStore();

const PENDING_PREFIX = 'pending:';

// A login of Facebook gives the same account id for Facebook and for
// Instagram: until its page is chosen, a channel has the id of its attempt, so
// two connections at the same time are two channels
export const pendingInternalId = (attempt: string) => PENDING_PREFIX + attempt;

export const isPendingChannel = (internalId: string) =>
  internalId.startsWith(PENDING_PREFIX);

export const organizationPaused = () =>
  new HttpException(
    {
      msg: 'This organization is paused, resume it before connecting channels',
      code: 'organization_paused',
    },
    409
  );

export const organizationNotFound = () =>
  new HttpException({ msg: 'Organization not found' }, 404);

// Holds the row of the organization until the transaction ends. Everything
// that pauses, resumes, deletes or connects goes through here first.
export const lockOrganization = async (
  tx: Prisma.TransactionClient,
  id: string
) => {
  const { count } = await tx.organization.updateMany({
    where: { id, deletedAt: null },
    data: { updatedAt: new Date() },
  });
  if (!count) {
    throw organizationNotFound();
  }
};

export const lockForConnecting = async (
  tx: Prisma.TransactionClient,
  id: string
) => {
  await lockOrganization(tx, id);
  const platform = await tx.platformOrganization.findUnique({
    where: { organizationId: id },
    select: { pausedAt: true },
  });
  if (platform?.pausedAt) {
    throw organizationPaused();
  }
};
