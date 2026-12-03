'use client';

/**
 * /dealer/support — Contact Us: a message to the platform team, delivered to Platform Admin › Support messages
 * (POST /dealer/support/messages). ?topic=cargurus (the CarGurus card on Business Details when that feature is off)
 * pre-fills the subject and message, so the dealer only has to press Send Message.
 * The support email / phone (Platform Admin › Settings › Support) stay below the form as other ways to reach us.
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, CircleHelp, Info, Loader2, Mail, Phone, Send } from 'lucide-react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useTenant } from '@/components/DealerShell';
import { cx } from '@/components/ui';

const CARD = 'rounded-[14px] border border-[#E5E9F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]';
const BTN_P =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 text-sm font-semibold text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-[#C7D2E3] disabled:text-[#334155]';
const BTN_S =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-3.5 text-sm font-semibold text-[#0F172A] transition hover:bg-[#F8FAFC]';
const FLD =
  'w-full rounded-lg border border-[#CBD5E1] bg-white px-3 text-sm text-[#0F172A] outline-none transition placeholder:text-[#7A8599] focus:border-[#2563EB] focus:shadow-[0_0_0_3px_rgba(37,99,235,0.18)]';

type Dealer = { name: string; code: string };
/** what a dealer can be asking about (from ?topic=): the note above the form and the pre-filled subject / message */
const TOPICS: Record<string, { title: string; text: string; subject: string; body: (d: Dealer) => string; back?: { href: string; label: string } }> = {
  cargurus: {
    title: 'CarGurus feed integration',
    text: 'Your message is already written. Press Send Message and our team will turn on the CarGurus feed for your dealership.',
    subject: 'Request to Enable CarGurus Feed Integration',
    body: (d) => `Hi Team, please enable CarGurus feed integration for our dealership (${d.name || 'our dealership'}, Dealer ID: ${d.code || '—'}). Thank you!`,
    back: { href: '/dealer/business', label: 'Back to Business Details' },
  },
};

type Sent = { id: string; subject: string; isRead: boolean; resolved: boolean; createdAt: string };

const when = (d: string) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function SupportPage() {
  const { me } = useSession();
  const { tenant } = useTenant();
  const [topicKey, setTopicKey] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<Sent | null>(null);
  const [recent, setRecent] = useState<Sent[]>([]);
  const prefilled = useRef(false);

  // read ?topic= after mount (no useSearchParams, so the page needs no Suspense boundary)
  useEffect(() => setTopicKey(new URLSearchParams(window.location.search).get('topic') || ''), []);
  const topic = topicKey ? TOPICS[topicKey] : undefined;
  const dealer: Dealer = { name: tenant?.name || '', code: tenant?.dealerCode || '' };

  // pre-fill once the dealership is known (the dealer can still change the text)
  useEffect(() => {
    if (prefilled.current || topicKey === null || !tenant) return;
    prefilled.current = true;
    if (topic) {
      setSubject(topic.subject);
      setBody(topic.body(dealer));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicKey, tenant]);

  const loadRecent = () =>
    api<{ items: Sent[] }>('/dealer/support/messages')
      .then((r) => setRecent(r.items || []))
      .catch(() => {});
  useEffect(() => {
    if (tenant) void loadRecent();
  }, [tenant]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setError('');
    if (!subject.trim()) return setError('Please add a subject.');
    if (body.trim().length < 5) return setError('Please write a short message.');
    setSending(true);
    try {
      const r = await api<{ message: Sent }>('/dealer/support/messages', { method: 'POST', body: { subject: subject.trim(), body: body.trim(), topic: topicKey || '' } });
      setSent(r.message);
      void loadRecent();
    } catch (err) {
      setError((err as Error).message || 'The message could not be sent. Please try again.');
    } finally {
      setSending(false);
    }
  };

  const support = me?.support || {};
  const mailSubject = subject || (topic ? topic.subject : `Help needed${dealer.name ? ` – ${dealer.name}` : ''}`);
  const mailto = support.email ? `mailto:${support.email}?subject=${encodeURIComponent(mailSubject)}${body ? `&body=${encodeURIComponent(body)}` : ''}` : '';
  const tel = support.phone ? `tel:${support.phone.replace(/[^\d+]/g, '')}` : '';

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      {topic?.back && (
        <Link href={topic.back.href} className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-[#1D4ED8] hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {topic.back.label}
        </Link>
      )}
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-bold text-[#0F172A]">Contact Us</h1>
        <p className="m-0 text-sm text-[#526077]">Send a message to our team. It goes straight to us, and we reply by email or phone.</p>
      </div>

      {topic && !sent && (
        <div className="flex items-start gap-3 rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-3.5">
          <Info className="mt-0.5 h-[18px] w-[18px] flex-none text-[#1D4ED8]" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-semibold text-[#0F172A]">{topic.title}</span>
            <span className="text-[13px] text-[#334155]">{topic.text}</span>
          </div>
        </div>
      )}

      {/* ===== the message ===== */}
      <section aria-labelledby="sp-form-h" className={cx(CARD, 'flex flex-col gap-4 px-5 py-5')}>
        {sent ? (
          <div role="status" className="flex flex-col items-start gap-3">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#15803D]">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="flex flex-col">
                <h2 id="sp-form-h" className="m-0 text-[15px] font-bold text-[#0F172A]">
                  Message sent
                </h2>
                <span className="text-[13px] text-[#526077]">Our team has your message “{sent.subject}” and will get back to you soon.</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              {topic?.back && (
                <Link href={topic.back.href} className={BTN_S}>
                  {topic.back.label}
                </Link>
              )}
              <button
                type="button"
                className={BTN_S}
                onClick={() => {
                  setSent(null);
                  setSubject('');
                  setBody('');
                }}
              >
                Write another message
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={send} className="flex flex-col gap-4" noValidate>
            <h2 id="sp-form-h" className="m-0 text-[15px] font-bold text-[#0F172A]">
              Your message
            </h2>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sp-subject" className="text-[13px] font-semibold text-[#1E293B]">
                Subject
              </label>
              <input id="sp-subject" className={cx(FLD, 'min-h-[42px]')} maxLength={160} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="What is it about?" />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sp-body" className="text-[13px] font-semibold text-[#1E293B]">
                Message
              </label>
              <textarea
                id="sp-body"
                className={cx(FLD, 'min-h-[132px] resize-y py-2.5 leading-normal')}
                maxLength={4000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="How can we help?"
              />
            </div>
            {error && (
              <p role="alert" className="m-0 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[13px] font-medium text-[#B91C1C]">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className={BTN_P} disabled={sending || !subject.trim() || body.trim().length < 5}>
                {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                {sending ? 'Sending…' : 'Send Message'}
              </button>
              {(dealer.name || dealer.code) && (
                <span className="text-xs text-[#64748B]">
                  Sent as {dealer.name}
                  {dealer.code && ` · Dealer ID ${dealer.code}`}
                </span>
              )}
            </div>
          </form>
        )}
      </section>

      {recent.length > 0 && (
        <section aria-labelledby="sp-recent-h" className={cx(CARD, 'flex flex-col gap-2 px-5 py-4')}>
          <h2 id="sp-recent-h" className="m-0 text-[13px] font-bold uppercase tracking-wide text-[#64748B]">
            Your recent messages
          </h2>
          <ul className="m-0 flex list-none flex-col divide-y divide-[#EEF2F7] p-0">
            {recent.slice(0, 5).map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate text-sm text-[#0F172A]">{m.subject}</span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-[#64748B]">
                  {when(m.createdAt)}
                  <span
                    className={cx(
                      'rounded-full px-2 py-0.5 font-semibold',
                      m.resolved ? 'bg-[#DCFCE7] text-[#15803D]' : m.isRead ? 'bg-[#E0E7FF] text-[#3730A3]' : 'bg-[#F1F5F9] text-[#475569]',
                    )}
                  >
                    {m.resolved ? 'Done' : m.isRead ? 'Seen' : 'Sent'}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ===== other ways to reach us ===== */}
      {(mailto || tel || support.note) && (
        <section aria-labelledby="sp-h" className={cx(CARD, 'flex flex-col gap-3 px-5 py-4')}>
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#EAF1FF] text-[#1D4ED8]">
              <CircleHelp className="h-[18px] w-[18px]" aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-col">
              <h2 id="sp-h" className="m-0 text-sm font-bold text-[#0F172A]">
                Prefer email or phone?
              </h2>
              <span className="text-[13px] text-[#526077]">You can also reach us directly.</span>
            </div>
          </div>
          {(mailto || tel) && (
            <div className="flex flex-wrap gap-2.5">
              {mailto && (
                <a href={mailto} className={cx(BTN_S, 'flex-1')}>
                  <Mail className="h-4 w-4" aria-hidden="true" /> {support.email}
                </a>
              )}
              {tel && (
                <a href={tel} className={cx(BTN_S, 'flex-1')}>
                  <Phone className="h-4 w-4" aria-hidden="true" /> {support.phone}
                </a>
              )}
            </div>
          )}
          {support.note && <p className="m-0 whitespace-pre-line text-[13px] text-[#526077]">{support.note}</p>}
        </section>
      )}
    </div>
  );
}
