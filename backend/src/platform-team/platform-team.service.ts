import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { hashPassword } from '../tenants/tenants.service.js';
import { clean, isEmail } from '../common/util.js';
import { forgetAuthCache } from '../common/auth.guard.js';
import type { AuthUser } from '../common/auth.types.js';
import {
  PLATFORM_PERMISSIONS,
  PLATFORM_PRESETS,
  PLATFORM_ROLES,
  cleanPlatformPerms,
  effectivePlatformPerms,
  normRole,
  type PlatformPermission,
  type PlatformRole,
} from '../common/platform-permissions.js';
import type { PlatformOwner } from '../generated/prisma/client.js';
import type { CreatePlatformMemberDto, UpdatePlatformMemberDto } from './platform-team.dto.js';

const LOGIN_RE = /^[a-z0-9._@+-]{3,160}$/;

/** one team member as the admin app sees it (never the password hash) */
function publicMember(o: PlatformOwner) {
  const role = normRole(o.role);
  return {
    id: o.id,
    login: o.login,
    name: o.name,
    email: o.email || o.login,
    role,
    /** what the person can use (a Super Admin: every module) */
    permissions: effectivePlatformPerms(role, o.permissions),
    isActive: !o.disabled,
    lastLoginAt: o.lastLoginAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

/**
 * Platform Admin Teams & Permissions.
 * Rules:
 *  - only a Super Admin, or a member with "Team & Roles", manages the team (enforced by the controller's decorator);
 *  - a member with "Team & Roles" cannot touch Super Admins, cannot make anyone a Super Admin and can only hand out
 *    modules they have themselves (no way to raise their own access through someone else);
 *  - nobody changes their own role / permissions or disables / deletes themselves;
 *  - at least one active Super Admin always remains.
 */
@Injectable()
export class PlatformTeamService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(me: AuthUser) {
    const rows: PlatformOwner[] = await this.prisma.platformOwner.findMany({ orderBy: [{ createdAt: 'asc' }] });
    // Super Admins first, then by name
    const members = rows
      .map(publicMember)
      .sort((a, b) => (a.role === b.role ? (a.name || a.login).localeCompare(b.name || b.login) : a.role === 'SUPER_ADMIN' ? -1 : 1));
    return {
      members,
      catalog: { permissions: PLATFORM_PERMISSIONS, roles: PLATFORM_ROLES, presets: PLATFORM_PRESETS },
      /** what the caller may grant (a Super Admin: everything) */
      grantable: this.grantable(me),
      canManageSuperAdmins: this.isSuper(me),
      activeSuperAdmins: rows.filter((r) => normRole(r.role) === 'SUPER_ADMIN' && !r.disabled).length,
    };
  }

  private isSuper(me: AuthUser) {
    return me.kind === 'owner' && me.platformRole !== 'MEMBER';
  }

  private grantable(me: AuthUser): PlatformPermission[] {
    return this.isSuper(me) ? effectivePlatformPerms('SUPER_ADMIN', []) : [...(me.platformPerms || [])];
  }

  /**
   * a member with "Team & Roles" may only switch on or off the modules they have themselves; modules outside their own
   * access stay exactly as they were (before = the person's current modules, [] for a new login)
   */
  private checkGrant(me: AuthUser, next: PlatformPermission[], before: PlatformPermission[] = []) {
    const can = this.grantable(me);
    const changed = [...next.filter((p) => !before.includes(p)), ...before.filter((p) => !next.includes(p))];
    const extra = changed.filter((p) => !can.includes(p));
    if (extra.length) {
      throw new ForbiddenException(`You can only change access you have yourself (not: ${extra.map((p) => PLATFORM_PERMISSIONS[p].label).join(', ')})`);
    }
  }

  private async activeSupers(exceptId?: string) {
    return this.prisma.platformOwner.count({ where: { role: 'SUPER_ADMIN', disabled: false, ...(exceptId ? { NOT: { id: exceptId } } : {}) } });
  }

  private loginFrom(email: unknown) {
    const login = clean(email, 160).toLowerCase();
    if (!LOGIN_RE.test(login)) throw new BadRequestException('Email / login: 3-160 characters (letters, digits, . _ @ + -)');
    return login;
  }

  async create(b: CreatePlatformMemberDto, me: AuthUser) {
    const login = this.loginFrom(b.email);
    const role: PlatformRole = normRole(b.role || 'MEMBER');
    if (role === 'SUPER_ADMIN' && !this.isSuper(me)) throw new ForbiddenException('Only a Super Admin can add another Super Admin');
    const permissions = role === 'SUPER_ADMIN' ? [] : cleanPlatformPerms(b.permissions);
    if (role === 'MEMBER') this.checkGrant(me, permissions);
    if (await this.prisma.platformOwner.findUnique({ where: { login } })) throw new ConflictException('A Platform Admin login with this email already exists');
    const o = await this.prisma.platformOwner.create({
      data: {
        login,
        name: clean(b.name, 120),
        email: isEmail(login) ? login : '',
        passwordHash: await hashPassword(b.password),
        role,
        permissions,
        disabled: b.isActive === false,
      },
    });
    await this.audit.record('platform_team.create', { actor: me.login, detail: { login, role, permissions } });
    return publicMember(o);
  }

  async update(id: string, b: UpdatePlatformMemberDto, me: AuthUser) {
    const o = await this.prisma.platformOwner.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Team member not found');
    const self = o.id === me.id;
    const wasRole = normRole(o.role);
    if (wasRole === 'SUPER_ADMIN' && !this.isSuper(me)) throw new ForbiddenException('Only a Super Admin can change a Super Admin');

    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    if (b.name !== undefined) {
      data.name = clean(b.name, 120);
      changed.push('name');
    }
    if (b.email !== undefined) {
      const login = this.loginFrom(b.email);
      if (login !== o.login) {
        if (await this.prisma.platformOwner.findUnique({ where: { login } })) throw new ConflictException('A Platform Admin login with this email already exists');
        data.login = login;
        data.email = isEmail(login) ? login : '';
        changed.push('email');
      }
    }
    if (b.password) {
      data.passwordHash = await hashPassword(b.password);
      changed.push('password');
    }

    const role = b.role !== undefined ? normRole(b.role) : wasRole;
    if (b.role !== undefined || b.permissions !== undefined) {
      if (self && (role !== wasRole || b.permissions !== undefined)) throw new ForbiddenException('You cannot change your own role or permissions');
      if (role === 'SUPER_ADMIN' && !this.isSuper(me)) throw new ForbiddenException('Only a Super Admin can make someone a Super Admin');
      if (wasRole === 'SUPER_ADMIN' && role === 'MEMBER' && !o.disabled && (await this.activeSupers(o.id)) === 0) {
        throw new BadRequestException('At least one active Super Admin must remain');
      }
      const permissions = role === 'SUPER_ADMIN' ? [] : cleanPlatformPerms(b.permissions !== undefined ? b.permissions : o.permissions);
      if (role === 'MEMBER') this.checkGrant(me, permissions, wasRole === 'MEMBER' ? cleanPlatformPerms(o.permissions) : []);
      data.role = role;
      data.permissions = permissions;
      changed.push('permissions');
    }

    if (b.isActive !== undefined && b.isActive === o.disabled) {
      if (self) throw new ForbiddenException('You cannot disable your own login');
      if (!b.isActive && role === 'SUPER_ADMIN' && (await this.activeSupers(o.id)) === 0) throw new BadRequestException('At least one active Super Admin must remain');
      data.disabled = !b.isActive;
      changed.push(b.isActive ? 'enabled' : 'disabled');
    }

    if (!changed.length) return publicMember(o);
    const u = await this.prisma.platformOwner.update({ where: { id }, data });
    forgetAuthCache(); // new permissions / a disabled login apply at once
    await this.audit.record('platform_team.update', {
      actor: me.login,
      detail: { login: u.login, changed, ...(changed.includes('permissions') ? { role: u.role, permissions: u.permissions } : {}) },
    });
    return publicMember(u);
  }

  async remove(id: string, me: AuthUser) {
    if (id === me.id) throw new ForbiddenException('You cannot delete your own login');
    const o = await this.prisma.platformOwner.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Team member not found');
    if (normRole(o.role) === 'SUPER_ADMIN') {
      if (!this.isSuper(me)) throw new ForbiddenException('Only a Super Admin can delete a Super Admin');
      if (!o.disabled && (await this.activeSupers(o.id)) === 0) throw new BadRequestException('At least one active Super Admin must remain');
    }
    // the login history keeps its rows (ownerId is only a reference)
    await this.prisma.platformOwner.delete({ where: { id } });
    forgetAuthCache();
    await this.audit.record('platform_team.delete', { actor: me.login, detail: { login: o.login, role: o.role } });
    return { ok: true };
  }
}
