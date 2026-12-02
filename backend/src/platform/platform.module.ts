import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';
import { FacebookModule } from '../facebook/facebook.module.js';

@Module({ imports: [FacebookModule], controllers: [PlatformController], providers: [PlatformService] })
export class PlatformModule {}
