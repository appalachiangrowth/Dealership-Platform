import { Module } from '@nestjs/common';
import { MediaController } from './media.controller.js';
import { MediaService } from './media.service.js';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import { PhotoroomService } from './photoroom.service.js';
import { MediaLibraryController } from './media-library.controller.js';
import { MediaLibraryService } from './media-library.service.js';
import { StudioController, StudioPublicController } from './studio.controller.js';

@Module({
  controllers: [MediaController, MediaLibraryController, StudioController, StudioPublicController],
  providers: [MediaService, VehiclePhotoEnhancerService, MediaLibraryService, PhotoroomService],
  exports: [MediaService, VehiclePhotoEnhancerService, PhotoroomService],
})
export class MediaModule {}
