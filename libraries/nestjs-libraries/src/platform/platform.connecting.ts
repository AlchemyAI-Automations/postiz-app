import { AsyncLocalStorage } from 'async_hooks';
import { Injectable } from '@nestjs/common';
import { Integration, Prisma } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { EncryptionService } from '@gitroom/nestjs-libraries/services/encryption.service';
import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { platformError } from '@gitroom/nestjs-libraries/platform/platform.error';

// Set while a channel is being connected for Creatia: the code that connects
// is the one of upstream, and for everybody else nothing here does anything
type Connection = {
  // names the channel until its page is chosen
  attempt: string;
  // the one of Creatia, when it happens in a browser: it has to be confirmed
  state?: string;
  isWrongAccount?: boolean;
};
const connecting = new AsyncLocalStorage<Connection>();

// A login of Facebook gives the same account id for Facebook and for Instagram:
// until its page is chosen a channel has the id of its attempt, so two
// connections at the same time are two channels
export const PENDING = 'pending:';

export const runPlatformConnection = <T>(
  connection: Connection,
  connect: () => Promise<T>
) => connecting.run(connection, connect);
export const platformConnection = () => connecting.getStore();

// The login does not have the account of the channel to connect again
export const markWrongAccount = () => {
  const connection = connecting.getStore();
  if (connection) {
    connection.isWrongAccount = true;
  }
};

// Holds the row of the organization until the transaction ends: a connection
// and a deletion at the same time are one after the other
export const lockOrganization = async (
  tx: Prisma.TransactionClient,
  id: string
) => {
  const { count } = await tx.organization.updateMany({
    where: { id, deletedAt: null },
    data: { updatedAt: new Date() },
  });
  if (!count) {
    throw platformError(404, 'Organization not found');
  }
};

const confirmDeadline = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

// How the channels of Creatia are written, after the network was asked
@Injectable()
export class PlatformConnecting {
  constructor(
    private _transaction: PrismaTransaction,
    private _unconfirmed: PrismaRepository<'platformUnconfirmedChannel'>,
    private _encryptionService: EncryptionService
  ) {}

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
    ) => Promise<Integration | null>
  ) {
    const { attempt, state } = platformConnection()!;
    const internalId = isBetweenSteps ? PENDING + attempt : account.internalId;
    const rootInternalId =
      account.rootInternalId ||
      (isBetweenSteps ? account.internalId : undefined);

    return this._transaction.model.$transaction(async (tx) => {
      await lockOrganization(tx, org);
      const existing = await tx.integration.findFirst({
        where: { organizationId: org, internalId, deletedAt: null },
        select: { providerIdentifier: true, platformUnconfirmed: true },
      });
      // two networks can give the same id, and saving it would turn a working
      // channel into one of the other network
      if (existing && existing.providerIdentifier !== provider) {
        throw new NotEnoughScopes(
          'This account is already connected as another channel'
        );
      }

      const model = { model: tx } as any;
      const saved = (await write(
        new IntegrationRepository(
          model,
          model,
          model,
          model,
          model,
          model,
          this._encryptionService
        ),
        internalId,
        rootInternalId
      ))!;
      if (!state || (existing && !existing.platformUnconfirmed)) {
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
      await tx.integration.updateMany({
        where: { id: saved.id },
        data: { disabled: true },
      });
      return { ...saved, disabled: true };
    });
  }

  async isConfirmed(integrationId: string) {
    return !(await this._unconfirmed.model.platformUnconfirmedChannel.count({
      where: { integrationId },
    }));
  }

  // `state` is the one of the session that Creatia has open. False when the
  // channel is of another one, or when its day passed
  confirm(org: string, integrationId: string, state: string) {
    return this._transaction.model.$transaction(async (tx) => {
      const { count } = await tx.platformUnconfirmedChannel.deleteMany({
        where: {
          integrationId,
          state,
          createdAt: { gte: confirmDeadline() },
          integration: { organizationId: org, deletedAt: null },
        },
      });
      if (count) {
        await tx.integration.updateMany({
          where: { id: integrationId },
          data: { disabled: false },
        });
      }
      return !(await tx.platformUnconfirmedChannel.count({
        where: { integrationId },
      }));
    });
  }

  // Connected by somebody who never came back to Creatia, or who was not the
  // person of the session: nobody has to keep their tokens
  discardUnconfirmed() {
    return this._transaction.model.$transaction(async (tx) => {
      const where = { createdAt: { lt: confirmDeadline() } };
      await tx.integration.updateMany({
        where: { platformUnconfirmed: where },
        data: { deletedAt: new Date(), token: '', refreshToken: '' },
      });
      await tx.platformUnconfirmedChannel.deleteMany({ where });
    });
  }
}
