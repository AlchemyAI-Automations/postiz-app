import { PlatformOrganizationsRepository } from '@gitroom/nestjs-libraries/platform/platform.organizations.repository';
import { PlatformOrganizationsService } from '@gitroom/nestjs-libraries/platform/platform.organizations.service';
import { PlatformPostsRepository } from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import { PlatformPostsService } from '@gitroom/nestjs-libraries/platform/platform.posts.service';
import { PlatformConnecting } from '@gitroom/nestjs-libraries/platform/platform.connecting';
import { PlatformNetworksService } from '@gitroom/nestjs-libraries/platform/platform.networks.service';
import { PlatformConnectSession } from '@gitroom/nestjs-libraries/platform/platform.connect.session';

// AlchemyAI: the platform API of Creatia, registered in DatabaseModule
export const platformProviders = [
  PlatformOrganizationsRepository,
  PlatformOrganizationsService,
  PlatformPostsRepository,
  PlatformPostsService,
  PlatformConnecting,
  PlatformNetworksService,
  PlatformConnectSession,
];
