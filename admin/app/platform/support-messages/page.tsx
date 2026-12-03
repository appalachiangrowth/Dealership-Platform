'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Card, Input, PageHeader } from '@/components/ui';
import { SupportMessages } from '@/components/SupportMessages';

/** Platform Admin › Support messages: what dealerships sent from Contact Us in their portal. ?dealerId= shows one dealership. */
export default function SupportMessagesPage() {
  const [dealerId, setDealerId] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  // read ?dealerId= after mount (no useSearchParams, so no Suspense boundary is needed)
  useEffect(() => setDealerId(new URLSearchParams(window.location.search).get('dealerId') || ''), []);

  return (
    <>
      <PageHeader title="Support messages" desc="Messages dealerships send from Contact Us in their portal, for example requests to turn on CarGurus. New ones show a count in the sidebar and on the dealership." />
      <Card pad={false}>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <form
            className="relative min-w-[220px] flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              setTerm(q.trim());
            }}
          >
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input className="pl-9" placeholder="Subject, message, dealership or Dealer ID…" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
          {dealerId && (
            <Link href="/platform/support-messages" onClick={() => setDealerId('')} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200">
              Dealership: {dealerId} <X className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
        {dealerId !== null && <SupportMessages key={`${dealerId}|${term}`} dealerId={dealerId || undefined} q={term} initialStatus={dealerId ? 'all' : 'open'} />}
      </Card>
    </>
  );
}
