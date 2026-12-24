import { Module } from '@nestjs/common';
import { DealerDesignRequestsController, PlatformDesignRequestsController } from './design-requests.controller.js';
import { DesignRequestsService } from './design-requests.service.js';
import { DesignThreadsService } from './design-threads.service.js';

/** Extra page / extra section / design change requests from dealerships to the platform team, with their conversation and payment. */
@Module({ controllers: [DealerDesignRequestsController, PlatformDesignRequestsController], providers: [DesignRequestsService, DesignThreadsService] })
export class DesignRequestsModule {}
