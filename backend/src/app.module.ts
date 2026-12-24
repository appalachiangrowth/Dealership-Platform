import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuditModule } from './audit/audit.module.js';
import { PlatformSettingsModule } from './platform-settings/platform-settings.module.js';
import { MailModule } from './mail/mail.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { ContentModule } from './content/content.module.js';
import { FeedsModule } from './feeds/feeds.module.js';
import { AuthModule } from './auth/auth.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { VehiclesModule } from './vehicles/vehicles.module.js';
import { BrandingModule } from './branding/branding.module.js';
import { FacebookModule } from './facebook/facebook.module.js';
import { SitePagesModule } from './site-pages/site-pages.module.js';
import { PostsModule } from './posts/posts.module.js';
import { LeadsModule } from './leads/leads.module.js';
import { ThemesModule } from './themes/themes.module.js';
import { TeamModule } from './team/team.module.js';
import { MediaModule } from './media/media.module.js';
import { CargurusModule } from './cargurus/cargurus.module.js';
import { PublicModule } from './public/public.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { AiModule } from './ai/ai.module.js';
import { DealsModule } from './deals/deals.module.js';
import { SeoModule } from './seo/seo.module.js';
import { DesignRequestsModule } from './design-requests/design-requests.module.js';
import { ActivityModule } from './activity/activity.module.js';
import { SupportModule } from './support/support.module.js';
import { PlatformTeamModule } from './platform-team/platform-team.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { WalkaroundMusicModule } from './walkaround-music/walkaround-music.module.js';
import { RecommendationsModule } from './recommendations/recommendations.module.js';
import { AuthGuard } from './common/auth.guard.js';

@Module({
  imports: [
    // shared (global)
    PrismaModule,
    AuditModule,
    PlatformSettingsModule,
    MailModule,
    TenantsModule,
    ContentModule,
    FeedsModule,
    // features
    AuthModule,
    DashboardModule,
    SettingsModule,
    VehiclesModule,
    BrandingModule,
    FacebookModule,
    SitePagesModule,
    PostsModule,
    LeadsModule,
    ThemesModule,
    TeamModule,
    MediaModule,
    CargurusModule,
    PublicModule,
    PlatformModule,
    AiModule,
    SeoModule,
    DesignRequestsModule,
    DealsModule,
    ActivityModule,
    SupportModule,
    PlatformTeamModule,
    WalkaroundMusicModule,
    RecommendationsModule,
    // Stripe Checkout for paid themes only
    PaymentsModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
