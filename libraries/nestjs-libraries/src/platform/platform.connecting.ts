import { HttpException, Injectable } from '@nestjs/common';
import { Integration, Prisma } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { EncryptionService } from '@gitroom/nestjs-libraries/services/encryption.service';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  PENDING_PREFIX,
  platformConnection,
} from '@gitroom/nestjs-libraries/platform/platform.gate';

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

// How the channels of Creatia are written: with the row of the organization
// held, so a pause or a deletion comes entirely before (and then nothing is
// written) or after. The network was already asked, outside.
@Injectable()
export class PlatformConnecting {
  constructor(
    private _transaction: PrismaTransaction,
    private _unconfirmed: PrismaRepository<'platformUnconfirmedChannel'>,
    private _encryptionService: EncryptionService
  ) {}

  open<T>(
    org: string,
    write: (
      repository: IntegrationRepository,
      tx: Prisma.TransactionClient
    ) => Promise<T>
  ): Promise<T> {
    return this._transaction.model.$transaction(
      async (tx) => {
        await lockOrganization(tx, org);
        if (
          await tx.platformPause.count({
            where: { organizationId: org, endedAt: null },
          })
        ) {
          throw organizationPaused();
        }
        const model = { model: tx } as any;
        return write(
          new IntegrationRepository(
            model,
            model,
            model,
            model,
            model,
            model,
            this._encryptionService
          ),
          tx
        );
      },
      // saving the page of a channel also stores its picture
      { maxWait: 10_000, timeout: 60_000 }
    );
  }

  // The channel of the connection that is running (platformConnection)
  save(
    org: string,
    provider: string,
    account: { internalId: string; rootInternalId?: string },
    isBetweenSteps: boolean,
    write: (
      repository: IntegrationRepository,
      internalId: string,
      rootInternalId?: string
    ) => Promise<Integration>
  ): Promise<Integration> {
    const { attempt, state } = platformConnection()!;
    const internalId = isBetweenSteps
      ? PENDING_PREFIX + attempt
      : account.internalId;
    const rootInternalId =
      account.rootInternalId ||
      (isBetweenSteps ? account.internalId : undefined);

    return this.open(org, async (repository, tx) => {
      const existing = await tx.integration.findUnique({
        where: {
          organizationId_internalId: { organizationId: org, internalId },
        },
        select: {
          deletedAt: true,
          providerIdentifier: true,
          platformUnconfirmed: { select: { state: true } },
        },
      });
      const isNew = !existing || !!existing.deletedAt;
      // two networks can give the same id, and saving it would turn a working
      // channel into one of the other network
      if (!isNew && existing.providerIdentifier !== provider) {
        throw new NotEnoughScopes(
          'This account is already connected as another channel'
        );
      }

      const saved = await write(repository, internalId, rootInternalId);
      if (!state || (!isNew && !existing.platformUnconfirmed)) {
        return saved;
      }

      // Whoever has the link can open it. A new channel does nothing until
      // Creatia says that it was the person of its session; one that was
      // already here only got its credentials
      await tx.platformUnconfirmedChannel.upsert({
        where: { integrationId: saved.id },
        create: { integrationId: saved.id, state },
        update: { state, createdAt: new Date() },
      });
      await tx.integration.update({
        where: { id: saved.id },
        data: { disabled: true },
        select: { id: true },
      });
      return { ...saved, disabled: true };
    });
  }

  async isConfirmed(integrationId: string) {
    return !(await this._unconfirmed.model.platformUnconfirmedChannel.count({
      where: { integrationId },
    }));
  }

  // `state` is the one of the session that Creatia has open
  confirm(org: string, integrationId: string, state: string) {
    return this._transaction.model.$transaction(async (tx) => {
      const { count } = await tx.platformUnconfirmedChannel.deleteMany({
        where: { integrationId, state, integration: { organizationId: org } },
      });
      if (count) {
        await tx.integration.update({
          where: { id: integrationId },
          data: { disabled: false },
          select: { id: true },
        });
      }
      return !(await tx.platformUnconfirmedChannel.count({
        where: { integrationId },
      }));
    });
  }
}
