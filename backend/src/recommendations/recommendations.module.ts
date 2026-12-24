import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module.js';
import { RecommendationsController } from './recommendations.controller.js';
import { NetworkSearchService } from './network-search.service.js';
import { RecommendationsService } from './recommendations.service.js';

/** Dealer-to-dealer vehicle recommendations (dealer portal › Recommendations). */
@Module({ imports: [LeadsModule], controllers: [RecommendationsController], providers: [RecommendationsService, NetworkSearchService] })
export class RecommendationsModule {}
