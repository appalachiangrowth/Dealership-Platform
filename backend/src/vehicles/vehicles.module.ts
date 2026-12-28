import { Module } from '@nestjs/common';
import { VehiclesController } from './vehicles.controller.js';
import { VehiclesService } from './vehicles.service.js';
import { PhotoJobsService } from './photo-jobs.service.js';
import { StudioCoverService } from './studio-cover.service.js';
import { StudioMediaController } from './studio-media.controller.js';
import { Spin360Service, Spin360UploadGuard } from './spin360.service.js';
import { WalkaroundMusicModule } from '../walkaround-music/walkaround-music.module.js';
import { CargurusModule } from '../cargurus/cargurus.module.js';
import { MediaModule } from '../media/media.module.js';

@Module({ imports: [CargurusModule, MediaModule, WalkaroundMusicModule], controllers: [VehiclesController, StudioMediaController], providers: [VehiclesService, PhotoJobsService, StudioCoverService, Spin360Service, Spin360UploadGuard], exports: [VehiclesService, Spin360Service] })
export class VehiclesModule {}
