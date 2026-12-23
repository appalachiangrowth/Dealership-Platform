import { Module } from '@nestjs/common';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';
import { FacebookModule } from '../facebook/facebook.module.js';
import { VehiclesModule } from '../vehicles/vehicles.module.js';

@Module({ imports: [FacebookModule, VehiclesModule], controllers: [PlatformController], providers: [PlatformService] })
export class PlatformModule {}
