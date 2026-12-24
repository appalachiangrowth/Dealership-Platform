import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import { clean, cleanMl, rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import type { BillingCycle, DesignRequest, DesignRequestMessage, DesignRequestQuote, Prisma } from '../generated/prisma/client.js';
import { CURRENCIES } from '../themes/themes.service.js';
import { centsOf, zelleConfig, zelleReady } from '../payments/providers.config.js';
import { categoryOf, DESIGN_MAX_IMAGES, ownUploads, type RequestCategory } from './design-shared.js';

/** who is looking: the dealership or the platform team */
type Side = 'DEALER' | 'ADMIN';
type Tx = Prisma.TransactionClient;
const BILLING: BillingCycle[] = ['ONE_TIME', 'MONTHLY', 'YEARLY'];
const THREAD_MAX = 500;

const money = (q: Pick<DesignRequestQuote, 'amountCents' | 'currency' | 'billing'>) =>
  `${q.currency} ${(q.amountCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}${q.billing === 'MONTHLY' ? ' / month' : q.billing === 'YEARLY' ? ' / year' : ''}`;

/**
 * The conversation of a design request ("Add Pages" and "Build Your Own Theme" share it): messages with pictures and
 * voice notes, read / unread, and the payment the platform team pitches. A dealership only ever reaches its own requests;
 * Platform Admin routes are checked by @DealerScope.
 */
@Injectable()
export class DesignThreadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly platform: PlatformSettingsService,
  ) {}

  /** the request, when it belongs to this dealership (tenantId null = Platform Admin) */
  private async find(id: string, tenantId: string | null): Promise<DesignRequest> {
    const r = await this.prisma.designRequest.findUnique({ where: { id } });
    if (!r || (tenantId !== null && r.tenantId !== tenantId)) throw new NotFoundException('Request not found');
    return r;
  }

  /** support mode can read a thread, but only the dealership itself writes in it as the dealer */
  private dealerOnly(u: AuthUser) {
    if (u.kind !== 'dealer') throw new ForbiddenException('You are in support mode. Answer from Platform Admin › Design requests.');
  }

  /* ───────── lists and badges ───────── */

  /** unread count, last message and current quote of each request, as seen by one side */
  async summaries(ids: string[], side: Side) {
    const [unread, last, quotes] = ids.length
      ? await Promise.all([
          this.prisma.designRequestMessage.groupBy({ by: ['requestId'], where: { requestId: { in: ids }, sender: side === 'DEALER' ? 'ADMIN' : 'DEALER', readAt: null }, _count: { _all: true } }),
          this.prisma.designRequestMessage.findMany({ where: { requestId: { in: ids } }, orderBy: [{ requestId: 'asc' }, { createdAt: 'desc' }], distinct: ['requestId'] }),
          this.prisma.designRequestQuote.findMany({ where: { requestId: { in: ids }, status: { in: this.visible(side) } }, orderBy: { createdAt: 'desc' } }),
        ])
      : [[], [], []];
    return (id: string) => {
      const m = last.find((x) => x.requestId === id);
      const q = quotes.find((x) => x.requestId === id);
      return { unread: unread.find((x) => x.requestId === id)?._count._all || 0, lastMessage: m ? this.message(m, side) : null, quote: q ? this.quote(q, side) : null };
    };
  }

  /** what the badges next to "Add Pages", "Build Your Own Theme" and "SEO Services" show */
  async unreadForDealer(tenantId: string): Promise<Record<RequestCategory, number>> {
    const rows = await this.prisma.designRequest.findMany({
      where: { tenantId, messages: { some: { sender: 'ADMIN', readAt: null } } },
      select: { requestCategory: true, requestType: true, _count: { select: { messages: { where: { sender: 'ADMIN', readAt: null } } } } },
    });
    const out: Record<RequestCategory, number> = { ADD_PAGE: 0, CUSTOM_THEME: 0, SEO: 0 };
    for (const r of rows) out[categoryOf(r)] += r._count.messages;
    return out;
  }

  /* ───────── thread ───────── */

  async thread(id: string, tenantId: string | null) {
    const side: Side = tenantId === null ? 'ADMIN' : 'DEALER';
    const r = await this.find(id, tenantId);
    const [messages, quotes] = await Promise.all([
      this.prisma.designRequestMessage.findMany({ where: { requestId: id }, orderBy: { createdAt: 'desc' }, take: THREAD_MAX }),
      this.prisma.designRequestQuote.findMany({ where: { requestId: id, status: { in: this.visible(side) } }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const due = side === 'DEALER' ? quotes.find((q) => q.status === 'SENT') : undefined;
    return {
      id: r.id,
      status: r.status,
      infoRequestedAt: r.infoRequestedAt,
      messages: messages.reverse().map((m) => this.message(m, side)),
      quotes: quotes.map((q) => this.quote(q, side)),
      /** how to pay the open quote: the platform's Zelle details (US dollars) and payment instructions */
      pay: due
        ? { zelle: zelleReady() && due.currency === 'USD' ? zelleConfig() : null, instructions: String(await this.platform.get('payment', 'instructions', '')) }
        : null,
    };
  }

  private visible(side: Side): DesignRequestQuote['status'][] {
    return side === 'DEALER' ? ['SENT', 'PAID'] : ['DRAFT', 'SENT', 'PAID'];
  }

  private message(m: DesignRequestMessage, side: Side) {
    return {
      id: m.id,
      sender: m.sender,
      kind: m.kind,
      // dealers see one team, not the logins of the people in it
      name: m.sender === 'ADMIN' && side === 'DEALER' ? 'Platform team' : m.senderName || m.senderLogin || (m.sender === 'ADMIN' ? 'Platform team' : 'Dealer'),
      text: m.text,
      images: m.images,
      voiceNoteUrl: m.voiceNoteUrl,
      readAt: m.readAt,
      createdAt: m.createdAt,
    };
  }

  private quote(q: DesignRequestQuote, side: Side) {
    return {
      id: q.id,
      amount: q.amountCents / 100,
      currency: q.currency,
      billing: q.billing,
      planLabel: q.planLabel,
      notes: q.notes,
      status: q.status,
      label: money(q),
      sentAt: q.sentAt,
      paymentReference: q.paymentReference,
      paymentReportedAt: q.paymentReportedAt,
      paidAt: q.paidAt,
      ...(side === 'ADMIN' ? { createdBy: q.createdBy, paidBy: q.paidBy } : {}),
    };
  }

  /** { text?, images?[], voiceNoteUrl? } — the files are uploaded first and must be this dealership's own */
  async send(id: string, tenantId: string | null, b: Record<string, unknown>, u: AuthUser) {
    if (tenantId !== null) this.dealerOnly(u);
    const r = await this.find(id, tenantId);
    const text = cleanMl(b.text, 5000);
    const images = ownUploads(r.tenantId, b.images, 'jpeg|jpg|png|webp|gif', DESIGN_MAX_IMAGES);
    const voiceNoteUrl = ownUploads(r.tenantId, b.voiceNoteUrl, 'webm|ogg|m4a|mp3|wav', 1)[0] || '';
    if (!text && !images.length && !voiceNoteUrl) throw new BadRequestException('Write a message, add a picture or record a voice note.');
    if (!rateLimit(`designmsg|${tenantId === null ? u.id : tenantId}`, 200, 3600)) throw new HttpException('Too many messages. Please wait a little and try again.', HttpStatus.TOO_MANY_REQUESTS);
    const sender: Side = tenantId === null ? 'ADMIN' : 'DEALER';
    await this.prisma.$transaction(async (tx) => {
      await tx.designRequestMessage.create({ data: { requestId: id, sender, senderLogin: u.login, senderName: u.name, text, images, voiceNoteUrl } });
      await this.touch(tx, id, sender === 'ADMIN' ? u.login : undefined);
      // the team answered: the request is being looked at
      if (sender === 'ADMIN') await tx.designRequest.updateMany({ where: { id, status: 'NEW' }, data: { status: 'IN_REVIEW' } });
    });
    return this.thread(id, tenantId);
  }

  private touch(tx: Tx, id: string, updatedBy?: string) {
    return tx.designRequest.update({ where: { id }, data: { updatedAt: new Date(), ...(updatedBy ? { updatedBy } : {}) } });
  }

  /** marks the other side's messages as read, up to the newest one that was on screen */
  async read(id: string, tenantId: string | null, until: unknown, u: AuthUser) {
    await this.find(id, tenantId);
    // a platform owner looking around in support mode does not read for the dealer
    if (tenantId !== null && u.kind !== 'dealer') return { read: 0 };
    const at = new Date(String(until ?? ''));
    if (Number.isNaN(at.getTime())) throw new BadRequestException('until is missing');
    const { count } = await this.prisma.designRequestMessage.updateMany({
      where: { requestId: id, sender: tenantId === null ? 'DEALER' : 'ADMIN', readAt: null, createdAt: { lte: at } },
      data: { readAt: new Date() },
    });
    return { read: count };
  }

  async tenantOf(id: string) {
    return (await this.find(id, null)).tenantId;
  }

  /* ───────── payment ───────── */

  /** { amount, currency, billing, planLabel, notes, send? } — creates the quote, or changes the draft (quoteId) */
  async saveQuote(id: string, quoteId: string | null, b: Record<string, unknown>, u: AuthUser) {
    const r = await this.find(id, null);
    if (r.status === 'DECLINED') throw new BadRequestException('This request was declined. Change its status first.');
    const amountCents = centsOf(b.amount);
    if (!amountCents || amountCents > 100_000_000) throw new BadRequestException('Enter the amount, for example 250 or 249.99.');
    const currency = String(b.currency || 'USD');
    if (!CURRENCIES.includes(currency)) throw new BadRequestException(`Currency must be one of ${CURRENCIES.join(', ')}`);
    const billing = String(b.billing || 'ONE_TIME') as BillingCycle;
    if (!BILLING.includes(billing)) throw new BadRequestException('Choose one-time, monthly or yearly.');
    const data = { amountCents, currency, billing, planLabel: clean(b.planLabel, 120), notes: cleanMl(b.notes, 2000) };
    try {
      await this.prisma.$transaction(async (tx) => {
        let qid = quoteId;
        if (qid) {
          // a sent quote never changes under the dealer: withdraw it and send a new one
          const { count } = await tx.designRequestQuote.updateMany({ where: { id: qid, requestId: id, status: 'DRAFT' }, data });
          if (!count) throw new ConflictException('Only a draft can be changed. Withdraw the sent payment first.');
        } else qid = (await tx.designRequestQuote.create({ data: { ...data, requestId: id, createdBy: u.login } })).id;
        if (b.send === true) {
          await tx.designRequestQuote.update({ where: { id: qid }, data: { status: 'SENT', sentAt: new Date() } });
          await this.event(tx, id, 'ADMIN', 'QUOTE_SENT', money(data) + (data.planLabel ? ` · ${data.planLabel}` : ''), u);
          await tx.designRequest.update({ where: { id }, data: { status: 'PAYMENT_ASSIGNED', updatedBy: u.login } });
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('This request already has an open payment. Change or withdraw that one.');
      throw e;
    }
    await this.audit.record(b.send === true ? 'design-request.quote.sent' : 'design-request.quote.draft', { tenantId: r.tenantId, actor: u.login, detail: { id, amountCents, currency, billing } });
    return this.thread(id, null);
  }

  async cancelQuote(id: string, quoteId: string, u: AuthUser) {
    const r = await this.find(id, null);
    await this.prisma.$transaction(async (tx) => {
      const q = await tx.designRequestQuote.findFirst({ where: { id: quoteId, requestId: id } });
      if (!q) throw new NotFoundException('Payment not found');
      const { count } = await tx.designRequestQuote.updateMany({ where: { id: quoteId, status: q.status === 'SENT' ? 'SENT' : 'DRAFT' }, data: { status: 'CANCELED' } });
      if (!count) throw new ConflictException('This payment was already handled.');
      if (q.status !== 'SENT') return; // the dealer never saw a draft
      await this.event(tx, id, 'ADMIN', 'QUOTE_CANCELED', money(q), u);
      await tx.designRequest.updateMany({ where: { id, status: 'PAYMENT_ASSIGNED' }, data: { status: 'IN_REVIEW' } });
      await this.touch(tx, id, u.login);
    });
    await this.audit.record('design-request.quote.canceled', { tenantId: r.tenantId, actor: u.login, detail: { id, quote: quoteId } });
    return this.thread(id, null);
  }

  /** dealer: "I sent the payment" — it is only paid once a Platform Admin has found the money */
  async reportPayment(id: string, tenantId: string, quoteId: string, b: Record<string, unknown>, u: AuthUser) {
    this.dealerOnly(u);
    await this.find(id, tenantId);
    const paymentReference = clean(b.reference, 80);
    if (paymentReference.length < 4) throw new BadRequestException('Enter the confirmation number of your payment.');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.designRequestQuote.updateMany({ where: { id: quoteId, requestId: id, status: 'SENT' }, data: { paymentReference, paymentReportedAt: new Date() } });
      if (!count) throw new ConflictException('This payment is no longer open. Please refresh the page.');
      await this.event(tx, id, 'DEALER', 'PAYMENT_REPORTED', paymentReference, u);
      await this.touch(tx, id);
    });
    await this.audit.record('design-request.quote.reported', { tenantId, actor: u.login, detail: { id, quote: quoteId } });
    return this.thread(id, tenantId);
  }

  /** Platform Admin found the money: PAID, and the work can start */
  async markPaid(id: string, quoteId: string, u: AuthUser) {
    const r = await this.find(id, null);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.designRequestQuote.updateMany({ where: { id: quoteId, requestId: id, status: 'SENT' }, data: { status: 'PAID', paidAt: new Date(), paidBy: u.login } });
      if (!count) throw new ConflictException('This payment was already handled, or was never sent to the dealer.');
      const q = await tx.designRequestQuote.findUniqueOrThrow({ where: { id: quoteId } });
      await this.event(tx, id, 'ADMIN', 'QUOTE_PAID', money(q), u);
      await tx.designRequest.updateMany({ where: { id, status: { in: ['NEW', 'IN_REVIEW', 'NEEDS_INFO', 'PAYMENT_ASSIGNED'] } }, data: { status: 'IN_PROGRESS' } });
      await this.touch(tx, id, u.login);
    });
    await this.audit.record('design-request.quote.paid', { tenantId: r.tenantId, actor: u.login, detail: { id, quote: quoteId } });
    return this.thread(id, null);
  }

  private event(tx: Tx, requestId: string, sender: Side, kind: DesignRequestMessage['kind'], text: string, u: AuthUser) {
    return tx.designRequestMessage.create({ data: { requestId, sender, kind, text, senderLogin: u.login, senderName: u.name } });
  }
}
