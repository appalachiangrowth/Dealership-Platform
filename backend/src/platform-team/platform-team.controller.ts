import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser, PlatformOnly, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { PlatformTeamService } from './platform-team.service.js';
import { CreatePlatformMemberDto, UpdatePlatformMemberDto } from './platform-team.dto.js';

/** Platform Admin Teams & Permissions: Super Admins and members with "Team & Roles" */
@Controller('platform-admin/team')
@PlatformOnly()
@RequirePlatformPermission('team_manage')
export class PlatformTeamController {
  constructor(private readonly team: PlatformTeamService) {}

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.team.list(u);
  }

  @Post()
  create(@Body() b: CreatePlatformMemberDto, @CurrentUser() u: AuthUser) {
    return this.team.create(b, u);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() b: UpdatePlatformMemberDto, @CurrentUser() u: AuthUser) {
    return this.team.update(id, b, u);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.team.remove(id, u);
  }
}
