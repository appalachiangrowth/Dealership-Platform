'use client';

/**
 * /dealer/support — how to reach the platform team (Platform Admin › Settings › Support: email, phone, note).
 * ?topic=cargurus (from the CarGurus card on Business Details when that feature is off) says what the request is about
 * and fills in the email subject.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CircleHelp, Info, Mail, Phone } from 'lucide-react';
import { useSession } from '@/lib/session';
import { useTenant } from '@/components/DealerShell';
import { cx } from '@/components/ui';

const CARD = 'rounded-[14px] border border-[#E5E9F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]';
const BTN_P =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 text-sm font-semibold text-white transition hover:brightness-110';
const BTN_S =
  'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-3.5 text-sm font-semibold text-[#0F172A] transition hover:bg-[#F8FAFC]';

/** what a dealer can be asking about (from ?topic=) */
const TOPICS: Record<string, { title: string; text: string; back?: { href: string; label: string } }> = {
  cargurus: {
    title: 'CarGurus feed integration',
    text: 'Send us a message and we will turn on the CarGurus feed for your dealership. Your vehicles then go to CarGurus automatically.',
    back: { href: '/dealer/business', label: 'Back to Business Details' },
  },
};

export default function SupportPage() {
  const { me } = useSession();
  const { tenant } = useTenant();
  const [topicKey, setTopicKey] = useState('');
  // read ?topic= after mount (no useSearchParams, so the page needs no Suspense boundary)
  useEffect(() => setTopicKey(new URLSearchParams(window.location.search).get('topic') || ''), []);

  const support = me?.support || {};
  const topic = TOPICS[topicKey];
  const dealer = tenant ? `${tenant.name}${tenant.dealerCode ? ` (Dealer ID ${tenant.dealerCode})` : ''}` : '';
  const subject = topic ? `${topic.title}${dealer ? ` – ${dealer}` : ''}` : `Help needed${dealer ? ` – ${dealer}` : ''}`;
  const body = topic ? `Hi,\n\nPlease enable ${topic.title} for ${dealer || 'our dealership'}.\n\nThank you.` : '';
  const mailto = support.email ? `mailto:${support.email}?subject=${encodeURIComponent(subject)}${body ? `&body=${encodeURIComponent(body)}` : ''}` : '';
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
        <p className="m-0 text-sm text-[#526077]">Our team helps with your account, listings, feeds and integrations.</p>
      </div>

      {topic && (
        <div className="flex items-start gap-3 rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-3.5">
          <Info className="mt-0.5 h-[18px] w-[18px] flex-none text-[#1D4ED8]" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-semibold text-[#0F172A]">{topic.title}</span>
            <span className="text-[13px] text-[#334155]">{topic.text}</span>
          </div>
        </div>
      )}

      <section aria-labelledby="sp-h" className={cx(CARD, 'flex flex-col gap-4 px-5 py-5')}>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[#EAF1FF] text-[#1D4ED8]">
            <CircleHelp className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col">
            <h2 id="sp-h" className="m-0 text-[15px] font-bold text-[#0F172A]">
              Get in touch
            </h2>
            {dealer && <span className="text-[13px] text-[#526077]">Quote {tenant?.dealerCode ? 'your Dealer ID' : 'your dealership name'} so we can find your account: {dealer}</span>}
          </div>
        </div>

        {mailto || tel ? (
          <div className="flex flex-wrap gap-2.5">
            {mailto && (
              <a href={mailto} className={cx(BTN_P, 'flex-1')}>
                <Mail className="h-4 w-4" aria-hidden="true" /> Email {support.email}
              </a>
            )}
            {tel && (
              <a href={tel} className={cx(BTN_S, 'flex-1')}>
                <Phone className="h-4 w-4" aria-hidden="true" /> Call {support.phone}
              </a>
            )}
          </div>
        ) : (
          <p className="m-0 rounded-lg bg-[#F8FAFC] px-3.5 py-3 text-sm text-[#334155]">
            Our contact details are not available here yet. Please reach out to the person who set up your dealer account.
          </p>
        )}
        {support.note && <p className="m-0 whitespace-pre-line text-[13px] text-[#526077]">{support.note}</p>}
      </section>
    </div>
  );
}
