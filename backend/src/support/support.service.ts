import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { clean, cleanMl, rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { scopeWhere, type DealerScopeList } from '../common/dealer-scope.js';

/** topics a message can be about (from /dealer/support?topic=…); anything else is a general message */
export const SUPPORT_TOPICS = ['cargurus'] as const;
/** at most this many messages per dealership per day (a stuck "Send" button cannot flood the inbox) */
const DAILY_LIMIT = 20;

type Row = Prisma.SupportMessageGetPayload<object>;

/** what the dealer portal shows for one of its own messages */
const dealerView = (r: Row) => ({
  id: r.id,
  topic: r.topic,
  subject: r.subject,
  body: r.body,
  senderName: r.senderName || r.senderLogin,
  isRead: r.isRead,
  resolved: !!r.resolvedAt,
  createdAt: r.createdAt,
});

/** what Platform Admin shows */
const platformView = (r: Row & { tenant?: { name: string; dealerCode: string } | null }) => ({
  id: r.id,
  dealerId: r.tenantId,
  dealershipName: r.tenant?.name || r.dealershipName,
  dealerCode: r.tenant?.dealerCode || r.dealerCode,
  topic: r.topic,
  subject: r.subject,
  body: r.body,
  senderLogin: r.senderLogin,
  senderName: r.senderName,
  senderEmail: r.senderEmail,
  isRead: r.isRead,
  readAt: r.readAt,
  readBy: r.readBy,
  resolved: !!r.resolvedAt,
  resolvedAt: r.resolvedAt,
  resolvedBy: r.resolvedBy,
  createdAt: r.createdAt,
});

/**
 * Support messages: a dealership writes to the platform team from the dealer portal (Contact Us); the team sees them
 * in Platform Admin › Support messages (unread badge in the sidebar and on the dealership) and marks them read / resolved.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /* ───────────────── Dealer Portal ───────────────── */

  /** this dealership's last messages (newest first) */
  async listForDealer(tenantId: string) {
    const rows = await this.prisma.supportMessage.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 20 });
    return { items: rows.map(dealerView) };
  }

  /** { subject, body, topic? } */
  async create(tenantId: string, b: Record<string, unknown>, u: AuthUser) {
    const subject = clean(b.subject, 160);
    const body = cleanMl(b.body ?? b.message, 4000);
    if (!subject) throw new BadRequestException('Please add a subject.');
    if (body.length < 5) throw new BadRequestException('Please write a short message.');
    const topic = typeof b.topic === 'string' && (SUPPORT_TOPICS as readonly string[]).includes(b.topic) ? b.topic : '';

    const since = new Date(Date.now() - 86400_000);
    const today = await this.prisma.supportMessage.count({ where: { tenantId, createdAt: { gte: since } } });
    if (today >= DAILY_LIMIT || !rateLimit(`support:${tenantId}:${u.id}`, 5, 60)) {
      throw new HttpException('You have sent several messages in a short time. Please wait a little, or email / call us.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, dealerCode: true, settings: { select: { name: true } } } });
    if (!t) throw new NotFoundException('Dealership not found');
    const owner = u.kind === 'owner';
    const row = await this.prisma.supportMessage.create({
      data: {
        tenantId,
        dealershipName: t.settings?.name || t.name,
        dealerCode: t.dealerCode,
        topic,
        subject,
        body,
        senderLogin: owner ? '' : u.login,
        senderName: owner ? `${u.name || u.login} (platform owner)` : u.name || u.login,
        senderEmail: u.email || '',
      },
    });
    await this.audit.record('support.message', { tenantId, actor: u.login, detail: { id: row.id, topic, subject } });
    return { ok: true, message: dealerView(row) };
  }

  /* ───────────────── Platform Admin ───────────────── */

  /** { unread, byDealer: { [tenantId]: n } } — sidebar badge and dealership rows */
  async unreadCounts(scope: DealerScopeList = null) {
    const g = await this.prisma.supportMessage.groupBy({ by: ['tenantId'], where: { ...scopeWhere(scope), isRead: false }, _count: true });
    const byDealer: Record<string, number> = {};
    let unread = 0;
    for (const x of g) {
      byDealer[x.tenantId] = x._count;
      unread += x._count;
    }
    return { unread, byDealer };
  }

  /** ?status=unread|open|resolved|all&dealerId=&q=&page=&pageSize= */
  async listForPlatform(q: { status?: string; dealerId?: string; q?: string; page?: string; pageSize?: string }, scope: DealerScopeList = null) {
    const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(5, parseInt(q.pageSize || '25', 10) || 25));
    const base: Prisma.SupportMessageWhereInput = { ...scopeWhere(scope) };
    if (q.dealerId) base.tenantId = clean(q.dealerId, 80);
    const term = clean(q.q, 80);
    if (term)
      base.OR = [
        { subject: { contains: term, mode: 'insensitive' } },
        { body: { contains: term, mode: 'insensitive' } },
        { dealershipName: { contains: term, mode: 'insensitive' } },
        { dealerCode: { contains: term, mode: 'insensitive' } },
        { senderLogin: { contains: term, mode: 'insensitive' } },
      ];
    const status = ['unread', 'open', 'resolved', 'all'].includes(String(q.status)) ? String(q.status) : 'all';
    const where: Prisma.SupportMessageWhereInput = { ...base };
    if (status === 'unread') where.isRead = false;
    if (status === 'open') where.resolvedAt = null;
    if (status === 'resolved') where.resolvedAt = { not: null };
    const [rows, total, unread, open, resolved, all] = await Promise.all([
      this.prisma.supportMessage.findMany({
        where,
        orderBy: [{ isRead: 'asc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { tenant: { select: { name: true, dealerCode: true } } },
      }),
      this.prisma.supportMessage.count({ where }),
      this.prisma.supportMessage.count({ where: { ...base, isRead: false } }),
      this.prisma.supportMessage.count({ where: { ...base, resolvedAt: null } }),
      this.prisma.supportMessage.count({ where: { ...base, resolvedAt: { not: null } } }),
      this.prisma.supportMessage.count({ where: base }),
    ]);
    return { items: rows.map(platformView), total, page, pageSize, counts: { unread, open, resolved, all } };
  }

  /** { isRead?: boolean, resolved?: boolean } — resolving also marks it read */
  async update(id: string, b: Record<string, unknown>, u: AuthUser) {
    const cur = await this.prisma.supportMessage.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('Message not found');
    const data: Prisma.SupportMessageUpdateInput = {};
    if (typeof b.isRead === 'boolean') {
      data.isRead = b.isRead;
      data.readAt = b.isRead ? cur.readAt || new Date() : null;
      data.readBy = b.isRead ? cur.readBy || u.login : '';
    }
    if (typeof b.resolved === 'boolean') {
      data.resolvedAt = b.resolved ? cur.resolvedAt || new Date() : null;
      data.resolvedBy = b.resolved ? cur.resolvedBy || u.login : '';
      if (b.resolved && !cur.isRead) {
        data.isRead = true;
        data.readAt = new Date();
        data.readBy = u.login;
      }
    }
    const row = await this.prisma.supportMessage.update({ where: { id }, data, include: { tenant: { select: { name: true, dealerCode: true } } } });
    await this.audit.record('support.message_update', { tenantId: cur.tenantId, actor: u.login, detail: { id, isRead: row.isRead, resolved: !!row.resolvedAt } });
    return platformView(row);
  }

  /** mark every unread message read (of one dealership with ?dealerId=) */
  async markAllRead(dealerId: string | undefined, u: AuthUser, scope: DealerScopeList = null) {
    const where: Prisma.SupportMessageWhereInput = { ...scopeWhere(scope), isRead: false };
    if (dealerId) where.tenantId = clean(dealerId, 80);
    const r = await this.prisma.supportMessage.updateMany({ where, data: { isRead: true, readAt: new Date(), readBy: u.login } });
    return { updated: r.count };
  }
}
