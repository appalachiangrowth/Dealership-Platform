'use client';

/**
 * Dealership › Settings › Financing company: an outside lender for ONE dealership's website. While it is set, the website
 * leads to this company instead of the built-in financing form; empty = the website keeps its own financing setup.
 */
import { useEffect, useState } from 'react';
import { Badge, Button, Card, Field, Input } from '@/components/ui';

export type FinancingPartner = { name: string; applyUrl: string; documentEmails: string[]; documents: string; phone: string; disclosure: string };

const formOf = (p: FinancingPartner | null) => ({
  name: p?.name || '',
  applyUrl: p?.applyUrl || '',
  documentEmails: (p?.documentEmails || []).join(', '),
  documents: p?.documents || '',
  phone: p?.phone || '',
  disclosure: p?.disclosure || '',
});

export function FinancingCompany({ value, dealer, busy, onSave }: { value: FinancingPartner | null; dealer: string; busy: boolean; onSave: (v: unknown, msg: string) => void }) {
  const [f, setF] = useState(formOf(value));
  useEffect(() => setF(formOf(value)), [value]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Card
      title="Financing company"
      actions={
        <Button size="sm" loading={busy} disabled={!f.name.trim() || !f.applyUrl.trim()} onClick={() => onSave(f, 'Financing company saved for this dealership.')}>
          Save
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <Badge color={value ? 'green' : 'slate'}>{value ? `On: ${value.name}` : 'Off: built-in financing'}</Badge>
          {value && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm(`Remove ${value.name} from the website of ${dealer}? The built-in financing options come back.`) && onSave(null, 'Financing company removed. The built-in financing is back.')}>
              Turn off
            </Button>
          )}
        </div>
        <p className="text-sm text-slate-600">Only for {dealer}. The website sends customers straight to this company, so these applications are not saved in Leads &amp; Inquiries.</p>
        <Field label="Company name">
          <Input value={f.name} onChange={set('name')} maxLength={60} />
        </Field>
        <Field label="Application link" hint="Starts with https://. Opens in a new tab.">
          <Input type="url" value={f.applyUrl} onChange={set('applyUrl')} maxLength={500} placeholder="https://" />
        </Field>
        <Field label="Emails for documents" hint="Comma separated. Customers see them in the financing popup.">
          <Input value={f.documentEmails} onChange={set('documentEmails')} />
        </Field>
        <Field label="Which documents" hint="For example: paystubs and purchase orders">
          <Input value={f.documents} onChange={set('documents')} maxLength={120} />
        </Field>
        <Field label="Phone number">
          <Input value={f.phone} onChange={set('phone')} maxLength={40} />
        </Field>
        <Field label="Disclosure" hint="Shown at the bottom of the popup. Leave an empty line to start a new paragraph.">
          <textarea value={f.disclosure} onChange={set('disclosure')} rows={7} maxLength={1500} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </Field>
      </div>
    </Card>
  );
}
