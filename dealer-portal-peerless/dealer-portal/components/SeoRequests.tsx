'use client';

import { useState } from 'react';
import { BookOpenText, Check, CircleHelp, Gauge, MapPin, PanelsTopLeft, ScanSearch, Send, Store } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Button, Field, Input, Textarea, cx } from '@/components/ui';
import { audioExt, uploadRequestFile, VoiceNote } from '@/components/RequestThread';
import { ChatDrawer, ProgressPanel, RequestList, SupportCard, useRequests, type RequestsData } from '@/components/DesignRequests';

/** the names are checked by the API (backend design-shared.ts, SEO_SERVICES): change both together */
const SERVICES: { name: string; desc: string; Icon: React.ElementType }[] = [
  { name: 'Google Business Profile and Maps', desc: 'Be found by buyers near you who search on Google and Maps', Icon: MapPin },
  { name: 'Website and vehicle page SEO', desc: 'Better titles, descriptions and text on your pages', Icon: PanelsTopLeft },
  { name: 'Blog articles', desc: 'Articles that answer what local buyers search for', Icon: BookOpenText },
  { name: 'Technical SEO check', desc: 'Speed, broken links and pages Google cannot read', Icon: Gauge },
  { name: 'Keyword and competitor research', desc: 'What buyers type in, and who shows up first', Icon: ScanSearch },
  { name: 'Local listings', desc: 'The same name, address and phone across directories', Icon: Store },
  { name: 'Not sure, please advise me', desc: 'We look at your website and suggest where to start', Icon: CircleHelp },
];

/** Dealer Portal › SEO Services: ask the platform team for SEO work. Same chat, progress and payment as the design requests. */
export function SeoRequests() {
  const { data, loading, error, reload, top, opened, openChat, closeChat } = useRequests('SEO');
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-extrabold text-slate-900">SEO Services</h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-600">Get found by more local buyers on Google. Tell us what you need and our team will reply here with a plan.</p>
      </div>
      {top && <ProgressPanel request={top} onOpen={() => openChat(top.id)} />}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <SeoForm data={data} onSent={reload} />
        <aside>
          <SupportCard data={data} loading={loading} />
        </aside>
      </div>
      <RequestList data={data} loading={loading} error={error} track="SEO" onOpen={openChat} />
      {opened && <ChatDrawer key={opened.id} request={opened} onClose={closeChat} />}
    </div>
  );
}

function SeoForm({ data, onSent }: { data: RequestsData | null; onSent: () => Promise<void> | void }) {
  const toast = useToast();
  const [services, setServices] = useState<string[]>([]);
  const [areas, setAreas] = useState('');
  const [text, setText] = useState('');
  const [voice, setVoice] = useState<Blob | null>(null);
  const [recording, setRecording] = useState(false);
  const [sending, setSending] = useState('');
  const [error, setError] = useState('');
  const busy = !!sending;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!services.length) return setError('Choose at least one service.');
    setError('');
    try {
      if (voice) setSending('Uploading voice note…');
      const voiceNoteUrl = voice ? await uploadRequestFile('/dealer/design-requests/upload', voice, `voice-note.${audioExt(voice.type)}`) : '';
      setSending('Sending…');
      await api('/dealer/design-requests', {
        body: { requestCategory: 'SEO', services, areas, description: text, voiceNoteUrl, contactEmail: data?.contact.email || '', contactPhone: data?.contact.phone || '' },
      });
      setServices([]);
      setAreas('');
      setText('');
      setVoice(null);
      toast.ok('Request sent. Our team will reply here.');
      await onSent();
    } catch (err) {
      setError((err as Error).message || 'The request was not sent. Please try again.');
    } finally {
      setSending('');
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <fieldset disabled={busy}>
        <legend className="text-sm font-semibold text-slate-900">What do you need help with?</legend>
        <p className="mt-0.5 text-xs text-slate-500">Choose one or more.</p>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          {SERVICES.map((s) => {
            const on = services.includes(s.name);
            return (
              <label
                key={s.name}
                className={cx(
                  'flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition focus-within:ring-2 focus-within:ring-blue-600/40',
                  on ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600' : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50',
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() => {
                    setError('');
                    setServices((cur) => (on ? cur.filter((x) => x !== s.name) : [...cur, s.name]));
                  }}
                />
                <s.Icon className={cx('mt-0.5 h-5 w-5 shrink-0', on ? 'text-blue-700' : 'text-slate-500')} />
                <span className="min-w-0 flex-1">
                  <b className="block text-sm text-slate-900">{s.name}</b>
                  <span className="block text-xs text-slate-600">{s.desc}</span>
                </span>
                <span className={cx('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border-2', on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300')}>
                  {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <Field label="Cities or areas you want to be found in (optional)">
        <Input value={areas} maxLength={200} disabled={busy} onChange={(e) => setAreas(e.target.value)} placeholder="Roanoke, Salem, Christiansburg" />
      </Field>
      <div>
        <Field label="Anything else we should know? (optional)">
          <Textarea rows={4} value={text} maxLength={4000} disabled={busy} onChange={(e) => setText(e.target.value)} placeholder="Your goals, the vehicles you sell most, or a competitor you want to beat" />
        </Field>
        <div className="mt-2">
          <VoiceNote value={voice} onChange={setVoice} onRecording={setRecording} disabled={busy} />
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
        {sending && <span className="text-xs text-slate-500">{sending}</span>}
        <Button type="submit" loading={busy} disabled={recording}>
          <Send className="h-4 w-4" /> Request SEO services
        </Button>
      </div>
    </form>
  );
}
