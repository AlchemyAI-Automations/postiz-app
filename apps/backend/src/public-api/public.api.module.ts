import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { AuthService } from '@gitroom/backend/services/auth/auth.service';
import { StripeService } from '@gitroom/nestjs-libraries/services/stripe.service';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { UploadModule } from '@gitroom/nestjs-libraries/upload/upload.module';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { ExtractContentService } from '@gitroom/nestjs-libraries/openai/extract.content.service';
import { CodesService } from '@gitroom/nestjs-libraries/services/codes.service';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';
import { PublicAuthMiddleware } from '@gitroom/backend/services/auth/public.auth.middleware';
import { SuperAdminGuard } from '@gitroom/backend/services/auth/super.admin.guard';
import { PublicMediaReferenceController } from '@gitroom/backend/public-api/routes/v1/public.media.reference.controller';
import { PlatformOrganizationsController } from '@gitroom/backend/public-api/routes/v1/platform.organizations.controller';
import { PlatformChannelsController } from '@gitroom/backend/public-api/routes/v1/platform.channels.controller';
import { PlatformPostsController } from '@gitroom/backend/public-api/routes/v1/platform.posts.controller';
import { PlatformContentController } from '@gitroom/backend/public-api/routes/v1/platform.content.controller';
import { PlatformChannelsService } from '@gitroom/backend/public-api/platform/platform.channels.service';
import { PlatformConnectionsService } from '@gitroom/backend/public-api/platform/platform.connections.service';
import { PlatformContentService } from '@gitroom/backend/public-api/platform/platform.content.service';
import { PlatformConnectMiddleware } from '@gitroom/backend/public-api/platform/platform.connect.middleware';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { NoAuthIntegrationsController } from '@gitroom/backend/api/routes/no.auth.integrations.controller';

const authenticatedController = [
  PublicIntegrationsController,
  PublicMediaReferenceController,
  // AlchemyAI: the platform API, see alchemyai/PLATFORM_API.md
  PlatformOrganizationsController,
  PlatformChannelsController,
  PlatformPostsController,
  PlatformContentController,
];
@Module({
  imports: [UploadModule],
  controllers: process.env.MCP_ONLY ? [] : [...authenticatedController],
  providers: [
    AuthService,
    StripeService,
    OpenaiService,
    ExtractContentService,
    PoliciesGuard,
    PermissionsService,
    CodesService,
    IntegrationManager,
    SuperAdminGuard,
    // AlchemyAI: the two controllers are here as providers, the platform API
    // runs the logic that upstream keeps in them
    IntegrationsController,
    NoAuthIntegrationsController,
    PlatformChannelsService,
    PlatformConnectionsService,
    PlatformContentService,
  ],
  get exports() {
    return [...this.imports, ...this.providers];
  },
})
export class PublicApiModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(PublicAuthMiddleware).forRoutes(...authenticatedController);
    // AlchemyAI: after the authentication, for the routes of upstream
    consumer.apply(PlatformConnectMiddleware).forRoutes(
      {
        path: '/public/v1/integrations/connect',
        method: RequestMethod.POST,
      },
      {
        path: '/public/v1/social/:integration',
        method: RequestMethod.GET,
      }
    );
  }
}

