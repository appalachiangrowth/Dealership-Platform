import { Module } from '@nestjs/common';
import { PlatformTeamController } from './platform-team.controller.js';
import { PlatformTeamService } from './platform-team.service.js';

/** Platform Admin Teams & Permissions (/platform-admin/team) */
@Module({ controllers: [PlatformTeamController], providers: [PlatformTeamService] })
export class PlatformTeamModule {}
