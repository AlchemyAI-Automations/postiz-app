import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PlatformEventsService } from '@gitroom/nestjs-libraries/platform/platform.events.service';
import { isEventsEnabled } from '@gitroom/nestjs-libraries/platform/platform.transition';

const INTERVAL_MS = 2000;

// AlchemyAI: sends the pending events of Creatia. It does not run at all
// without CREATIA_EVENTS_URL, and it does not need Temporal: an event is about
// the database, and it goes out when the database says so.
@Injectable()
export class PlatformEventsDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly _logger = new Logger(PlatformEventsDispatcher.name);
  private _timer?: NodeJS.Timeout;
  private _isRunning = false;

  constructor(private _platformEvents: PlatformEventsService) {}

  onModuleInit() {
    if (isEventsEnabled()) {
      this._timer = setInterval(() => this.run(), INTERVAL_MS);
    }
  }

  onModuleDestroy() {
    clearInterval(this._timer);
  }

  private async run() {
    if (this._isRunning) {
      return;
    }

    this._isRunning = true;
    try {
      await this._platformEvents.dispatch();
    } catch (err) {
      this._logger.error((err as Error)?.message);
    } finally {
      this._isRunning = false;
    }
  }
}
