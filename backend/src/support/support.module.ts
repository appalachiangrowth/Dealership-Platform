import { Module } from '@nestjs/common';
import { DealerSupportController, PlatformSupportController } from './support.controller.js';
import { SupportService } from './support.service.js';

/** Messages from dealerships to the platform team (dealer portal › Contact Us → Platform Admin › Support messages). */
@Module({ controllers: [DealerSupportController, PlatformSupportController], providers: [SupportService], exports: [SupportService] })
export class SupportModule {}
