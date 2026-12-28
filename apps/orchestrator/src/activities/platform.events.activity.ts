import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import {
  PlatformEvent,
  PlatformEventsService,
} from '@gitroom/nestjs-libraries/platform/platform.events.service';

@Injectable()
@Activity()
export class PlatformEventsActivity {
  constructor(private _platformEvents: PlatformEventsService) {}

  @ActivityMethod()
  async deliverPlatformEvent(event: PlatformEvent) {
    await this._platformEvents.deliver(event);
  }
}
