import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import { clean, cleanMl, isEmail } from '../common/util.js';
import { scopeOf, scopeWhere } from '../common/dealer-scope.js';
import type { AuthUser } from '../common/auth.types.js';
import { JpegError, toJpeg } from '../media/jpeg.js';
import { SquareService } from './square.service.js';
import { ThemePaymentsService } from './theme-payments.service.js';

/** screenshots of transfers are private: outside /uploads, readable only through the Platform Admin endpoint */
const PROOFS = join(process.cwd(), 'storage', 'payment-proofs');

/**
 * Zelle for paid themes. Zelle has no API for businesses, so the dealer sends the money from their own bank app and
 * tells us the confirmation number; a Platform Admin finds the transfer in the bank account and marks it as paid.
 */
@Injectable()
export class ZelleService {
  private readonly log = new Logger('Zelle');

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: ThemePaymentsService,
    private readonly square: SquareService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly platform: PlatformSettingsService,
  ) {}

  /** dealer: "I sent the money" */
  async submit(tenantId: string, user: AuthUser, b: { themeId?: unknown; reference?: unknown; note?: unknown }, proof: { buffer: Buffer } | undefined, ip: string) {
    const s = await this.payments.sellable('zelle', tenantId, user, b.themeId, ip);
    const reference = clean(b.reference, 80);
    if (reference.length < 4) throw new BadRequestException('Enter the confirmation number of your Zelle transfer.');
    const id = randomUUID();
    const proofFile = proof?.buffer?.length ? await this.saveProof(id, proof.buffer) : '';
    try {
      const p = await this.prisma.themePurchase.create({
        data: {
          id,
          provider: 'zelle',
          tenantId,
          themeId: s.theme.id,
          amountCents: s.amountCents,
          currency: s.currency,
          livemode: true,
          reference,
          payerNote: cleanMl(b.note, 1000),
          proofFile,
          initiatedById: user.id,
          initiatedBy: user.login,
        },
      });
      await this.audit.record('theme.zelle.submitted', { tenantId, actor: user.login, detail: { theme: s.theme.id, purchase: id, amountCents: s.amountCents } });
      void this.notifyPlatform(s.tenant.name, s.theme.name, `${p.currency.toUpperCase()} ${(p.amountCents / 100).toFixed(2)}`, reference);
    } catch (e) {
      if (proofFile) await unlink(join(PROOFS, proofFile)).catch(() => undefined);
      // the partial unique index: one waiting Zelle payment per design
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('We are already checking your Zelle payment for this design.');
      throw e;
    }
    return this.payments.statusOf(id);
  }

  private async saveProof(id: string, buf: Buffer): Promise<string> {
    let img: { buffer: Buffer } | null;
    try {
      img = await toJpeg(buf); // re-encoded: only a real picture is ever stored
    } catch (e) {
      if (e instanceof JpegError) throw new BadRequestException('The screenshot could not be read. Use a JPG or PNG picture, or send it without a screenshot.');
      throw e;
    }
    if (!img) throw new BadRequestException('Screenshots cannot be uploaded right now. Please send it without a screenshot.');
    await mkdir(PROOFS, { recursive: true });
    await writeFile(join(PROOFS, `${id}.jpg`), img.buffer, { mode: 0o600 });
    return `${id}.jpg`;
  }

  // ───────── Platform Admin ─────────

  /** payments for paid themes, newest first; Zelle payments waiting for a check on top */
  async list(user: AuthUser) {
    const where = scopeWhere(scopeOf(user));
    const [waiting, rest] = await Promise.all([
      this.prisma.themePurchase.findMany({ where: { ...where, provider: 'zelle', status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 200 }),
      this.prisma.themePurchase.findMany({
        // checkouts nobody finished are not payments
        where: { ...where, OR: [{ status: 'PAID' }, { provider: 'zelle', status: { not: 'PENDING' } }, { NOT: { note: '' } }] },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
    ]);
    const rows = [...waiting, ...rest.filter((r) => !waiting.some((w) => w.id === r.id))];
    const refs = waiting.map((w) => w.reference);
    const [tenants, themes, same] = await Promise.all([
      this.prisma.tenant.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.tenantId))] } }, select: { id: true, name: true } }),
      this.prisma.theme.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.themeId))] } }, select: { id: true, name: true } }),
      refs.length ? this.prisma.themePurchase.findMany({ where: { provider: 'zelle', reference: { in: refs, mode: 'insensitive' } }, select: { id: true, reference: true } }) : [],
    ]);
    const nameOf = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name || id;
    return rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      status: r.status,
      livemode: r.livemode,
      tenantId: r.tenantId,
      tenantName: nameOf(tenants, r.tenantId),
      themeName: nameOf(themes, r.themeId),
      amount: r.amountCents / 100,
      currency: r.currency.toUpperCase(),
      reference: r.reference || r.externalPaymentId || r.stripePaymentIntentId || '',
      payerNote: r.payerNote,
      hasProof: !!r.proofFile,
      /** the same confirmation number was already sent for another payment */
      reusedReference: r.provider === 'zelle' && r.status === 'PENDING' && same.some((x) => x.id !== r.id && x.reference.toLowerCase() === r.reference.toLowerCase()),
      note: r.note,
      initiatedBy: r.initiatedBy,
      reviewedBy: r.reviewedBy,
      reviewNote: r.reviewNote,
      createdAt: r.createdAt,
      paidAt: r.paidAt,
    }));
  }

  async count(user: AuthUser) {
    return { pending: await this.prisma.themePurchase.count({ where: { ...scopeWhere(scopeOf(user)), provider: 'zelle', status: 'PENDING' } }) };
  }

  async proof(id: string) {
    const p = await this.prisma.themePurchase.findUnique({ where: { id }, select: { proofFile: true } });
    if (!p?.proofFile || !/^[0-9a-f-]{36}\.jpg$/.test(p.proofFile)) throw new NotFoundException('No screenshot');
    const file = join(PROOFS, p.proofFile);
    const st = await stat(file).catch(() => null);
    if (!st) throw new NotFoundException('The screenshot is no longer on the server');
    return { stream: createReadStream(file), size: st.size };
  }

  async review(id: string, action: 'approve' | 'reject', noteRaw: unknown, user: AuthUser) {
    const p = await this.prisma.themePurchase.findUnique({ where: { id } });
    if (!p || p.provider !== 'zelle') throw new NotFoundException('Zelle payment not found');
    const reviewNote = cleanMl(noteRaw, 1000);
    if (action === 'reject' && !reviewNote) throw new BadRequestException('Write the reason: the dealer sees it.');
    const review = { reviewedBy: user.login, reviewNote, reviewedAt: new Date() };
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.themePurchase.updateMany({
        where: { id, provider: 'zelle', status: 'PENDING' },
        data: action === 'approve' ? { status: 'PAID', paidAt: new Date(), ...review } : { status: 'FAILED', ...review },
      });
      if (!count) throw new ConflictException('This payment was already handled.');
      if (action === 'approve') await this.payments.unlock(tx, p, 'Zelle', p.reference, user.login);
    });
    if (action === 'approve') {
      await this.payments.recordPaid(p, user.login);
      await this.square.retireLinks(p.tenantId, p.themeId);
    } else await this.audit.record('theme.zelle.rejected', { tenantId: p.tenantId, actor: user.login, detail: { theme: p.themeId, purchase: id, reason: reviewNote } });
    void this.notifyDealer(p.initiatedById, p.themeId, action, reviewNote);
    return this.list(user);
  }

  // ───────── e-mails (never block or break the payment) ─────────

  private async notifyPlatform(dealer: string, theme: string, amount: string, reference: string) {
    try {
      const to = String(await this.platform.get('support', 'email', ''));
      if (!isEmail(to)) return;
      await this.mail.send({
        to,
        subject: `Zelle payment to check: ${dealer}, ${amount}`,
        text: `${dealer} sent ${amount} with Zelle for the design "${theme}".\nConfirmation number: ${reference}\n\nFind the transfer in the bank account, then open Platform Admin > Themes & releases > Payments and mark it as paid.`,
      });
    } catch (e) {
      this.log.warn(`notice not sent: ${(e as Error).message}`);
    }
  }

  private async notifyDealer(userId: string, themeId: string, action: 'approve' | 'reject', reason: string) {
    try {
      const [u, theme] = await Promise.all([
        this.prisma.dealerUser.findUnique({ where: { id: userId }, select: { email: true } }),
        this.prisma.theme.findUnique({ where: { id: themeId }, select: { name: true } }),
      ]);
      if (!u || !isEmail(u.email)) return;
      const name = theme?.name || themeId;
      await this.mail.send({
        to: u.email,
        subject: action === 'approve' ? `Your ${name} design is unlocked` : `Your Zelle payment for ${name} was not confirmed`,
        text:
          action === 'approve'
            ? `We received your Zelle payment. The ${name} design is now yours: open Design & colors in your dealer portal and choose "Use this design".`
            : `We could not confirm your Zelle payment for the ${name} design.\n\n${reason}\n\nYou can send the details again, or pay another way, in Design & colors in your dealer portal.`,
      });
    } catch (e) {
      this.log.warn(`notice not sent: ${(e as Error).message}`);
    }
  }
}
