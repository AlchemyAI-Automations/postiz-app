import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PlatformEventsService } from '@gitroom/nestjs-libraries/platform/platform.events.service';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import { PlatformPublicationsService } from '@gitroom/nestjs-libraries/platform/platform.publications.service';

const SECOND = 1000;
// A job that does not come back does not stop the next turns: all of them can
// run twice at the same time, here or in another process
const GIVE_UP_MS = 60 * SECOND;

// AlchemyAI: what the platform of Creatia does on its own. Everything is
// decided with what the database says at that moment, so a turn that fails, or
// an hour without any, leaves nothing behind. An instance without clients of
// Creatia only asks once a minute if there is one.
@Injectable()
export class PlatformCycle implements OnModuleInit, OnModuleDestroy {
  private readonly _logger = new Logger(PlatformCycle.name);
  private _timers: NodeJS.Timeout[] = [];

  constructor(
    private _organizations: PlatformOrganizationsService,
    private _publications: PlatformPublicationsService,
    private _events: PlatformEventsService
  ) {}

  onModuleInit() {
    this.repeat(2 * SECOND, () => this._publications.start());
    this.repeat(2 * SECOND, () => this._events.dispatch());
    this.repeat(10 * SECOND, () => this._events.noticeChannels());
    this.repeat(60 * SECOND, () => this._publications.reconcile());
    this.repeat(600 * SECOND, async () => {
      await this._events.clean();
      await this._organizations.discardUnconfirmedChannels();
    });
  }

  onModuleDestroy() {
    this._timers.forEach((timer) => clearTimeout(timer));
  }

  private repeat(every: number, job: () => Promise<unknown>) {
    const index = this._timers.length;
    const turn = async () => {
      let wait = every;
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          (async () => {
            if (await this._organizations.exist()) {
              await job();
            } else {
              wait = 60 * SECOND;
            }
          })(),
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('It took too long')),
              GIVE_UP_MS
            );
          }),
        ]);
      } catch (err) {
        this._logger.error((err as Error)?.message?.trim());
      }
      clearTimeout(timeout);
      this._timers[index] = setTimeout(turn, wait);
    };
    this._timers[index] = setTimeout(turn, every);
  }
}
