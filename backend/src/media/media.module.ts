import { Module } from '@nestjs/common';
import { MediaController } from './media.controller.js';
import { MediaService } from './media.service.js';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import { PhotoroomService } from './photoroom.service.js';
import { OwnStudioService } from './own-studio.service.js';
import { VehicleFinderService } from './vehicle-finder.service.js';
import { FineCutoutService } from './fine-cutout.service.js';
import { GpuCutoutService } from './gpu-cutout.service.js';
import { PhotoClassifierService } from './photo-classifier.service.js';
import { MediaLibraryController } from './media-library.controller.js';
import { MediaLibraryService } from './media-library.service.js';
import { StudioController, StudioPublicController } from './studio.controller.js';

@Module({
  controllers: [MediaController, MediaLibraryController, StudioController, StudioPublicController],
  providers: [MediaService, VehiclePhotoEnhancerService, MediaLibraryService, PhotoroomService, OwnStudioService, VehicleFinderService, FineCutoutService, GpuCutoutService, PhotoClassifierService],
  exports: [MediaService, VehiclePhotoEnhancerService, PhotoroomService, OwnStudioService, PhotoClassifierService],
})
export class MediaModule {}
