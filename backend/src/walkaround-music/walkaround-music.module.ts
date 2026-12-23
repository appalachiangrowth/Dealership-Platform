import { Module } from '@nestjs/common';
import { DealerWalkaroundMusicController, WalkaroundMusicController } from './walkaround-music.controller.js';
import { WalkaroundMusicService } from './walkaround-music.service.js';

/** Background music of walkaround videos: track library, global default, choice per dealership (Platform Admin) */
@Module({ controllers: [WalkaroundMusicController, DealerWalkaroundMusicController], providers: [WalkaroundMusicService], exports: [WalkaroundMusicService] })
export class WalkaroundMusicModule {}
