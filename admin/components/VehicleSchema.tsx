'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Car, Check, CheckCircle2, Copy, ExternalLink, Search, XCircle } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { Badge, Button, Card, Drawer, Empty, ErrorBox, Input, Loading, Pagination, Select, Table, Td, cx } from '@/components/ui';

type SchemaStatus = 'valid' | 'warning' | 'missing';
type Level = 'ok' | 'recommended' | 'required' | 'differs';
type Row = { id: string; name: string; status: string; vin: string; stockNumber: string; image: string; path: string; schema: SchemaStatus; overridden: boolean; issues: { label: string; level: Level }[] };
type List = { items: Row[]; total: number; page: number; pageSize: number; counts: { all: number; valid: number; attention: number; overridden: number } };
type One = { id: string; name: string; status: string; path: string; schema: SchemaStatus; checks: { field: string; label: string; level: Level; note: string }[]; json: string; override: string; overridden: boolean };

function SchemaBadge({ status }: { status: SchemaStatus }) {
  if (status === 'valid') return <Badge color="green">Valid</Badge>;
  return status === 'warning' ? <Badge color="amber">Warning</Badge> : <Badge color="red">Missing fields</Badge>;
}
function StockBadge({ status }: { status: string }) {
  if (status === 'PUBLISHED') return <Badge color="green">In Stock</Badge>;
  return status === 'SOLD' ? <Badge color="slate">Sold</Badge> : <Badge color="slate">Draft</Badge>;
}

/** SEO & URLs › Vehicle Schema: the JSON-LD every vehicle page sends to search engines, its health, and overrides */
export function VehicleSchema({ dealerId, domainUrl, view }: { dealerId: string; domainUrl: string; view: (p: string) => string }) {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('all');
  const [schema, setSchema] = useState('all');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState('');
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const base = `/platform/seo/${encodeURIComponent(dealerId)}/vehicle-schema`;
  const { data, error, loading, reload } = useApi<List>(`${base}?${new URLSearchParams({ q: term, status, schema, page: String(page), pageSize: '25' })}`);

  return (
    <>
      <p className="mb-4 text-sm text-slate-500">
        Every vehicle page has its own Vehicle Schema (JSON-LD), made from the inventory. It follows every change by itself; an override fixes single fields only.
      </p>
      <Card
        title={data ? `Vehicles (${data.total})` : 'Vehicles'}
        pad={false}
        actions={
          <>
            <div className="relative w-64">
              <Search className="absolute left-3 top-2 h-4 w-4 text-slate-400" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, VIN or URL…" aria-label="Search vehicles" className="py-1.5 pl-9" />
            </div>
            <div className="w-36"><Select value={status} aria-label="Vehicle status" className="py-1.5" onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="all">All vehicles</option>
              <option value="available">Available</option>
              <option value="sold">Sold</option>
              <option value="draft">Draft</option>
            </Select></div>
            <div className="w-52"><Select value={schema} aria-label="Schema status" className="py-1.5" onChange={(e) => { setSchema(e.target.value); setPage(1); }}>
              <option value="all">All schemas{data ? ` (${data.counts.all})` : ''}</option>
              <option value="valid">Valid{data ? ` (${data.counts.valid})` : ''}</option>
              <option value="attention">Needs attention{data ? ` (${data.counts.attention})` : ''}</option>
              <option value="overridden">Overridden{data ? ` (${data.counts.overridden})` : ''}</option>
            </Select></div>
          </>
        }
      >
        {error && !data ? (
          <div className="p-5">
            <ErrorBox error={error} retry={reload} />
          </div>
        ) : !data ? (
          <Loading />
        ) : (
          <div className={cx(loading && 'opacity-60')}>
            <Table
              head={['Vehicle', 'URL', 'Schema', '']}
              empty={!data.items.length ? <Empty icon={<Car className="h-6 w-6" />} title={term || status !== 'all' || schema !== 'all' ? 'No vehicle matches' : 'No vehicles yet'} /> : undefined}
            >
              {data.items.map((v) => (
                <tr key={v.id} className="hover:bg-slate-50">
                  <Td>
                    <div className="flex items-center gap-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {v.image ? <img src={mediaUrl(v.image)} alt="" loading="lazy" className="h-10 w-14 shrink-0 rounded object-cover" /> : <div className="h-10 w-14 shrink-0 rounded bg-slate-100" />}
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">{v.name}</div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500">
                          <StockBadge status={v.status} />
                          {v.vin ? <span className="font-mono">{v.vin}</span> : <span>No VIN</span>}
                        </div>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <span className="block max-w-[230px] truncate font-mono text-xs text-slate-700" title={v.path}>
                      {v.path || '—'}
                    </span>
                  </Td>
                  <Td>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SchemaBadge status={v.schema} />
                      {v.overridden && <Badge color="blue">Override</Badge>}
                    </div>
                    {v.issues.length > 0 && <div className="mt-1 max-w-[210px] truncate text-[11px] text-slate-500" title={v.issues.map((x) => x.label).join(', ')}>{v.issues.map((x) => x.label).join(', ')}</div>}
                  </Td>
                  <Td className="whitespace-nowrap text-right">
                    {v.status === 'PUBLISHED' && v.path && (
                      <a href={view(v.path)} target="_blank" rel="noopener" className="mr-3 text-xs font-semibold text-slate-500 hover:text-blue-700">
                        View
                      </a>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => setOpen(v.id)}>
                      View schema
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </div>
        )}
      </Card>
      {open && <SchemaDrawer key={open} path={`${base}/${encodeURIComponent(open)}`} domainUrl={domainUrl} onClose={() => setOpen('')} onSaved={reload} />}
    </>
  );
}

const ICON: Record<Level, React.ReactNode> = {
  ok: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-label="Filled in" />,
  recommended: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-label="Recommended" />,
  differs: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-label="Differs from the page" />,
  required: <XCircle className="h-4 w-4 shrink-0 text-red-600" aria-label="Missing" />,
};

function SchemaDrawer({ path, domainUrl, onClose, onSaved }: { path: string; domainUrl: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const { data, setData, error, reload } = useApi<One>(path);
  /** null = not touched */
  const [draft, setDraft] = useState<string | null>(null);
  const [trial, setTrial] = useState<One | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState(false);
  const saved = data?.override || '';
  const text = draft ?? saved;
  const dirty = draft !== null && draft.trim() !== saved.trim();

  // the JSON and the checks follow the override while it is typed (nothing is saved)
  useEffect(() => {
    if (!dirty) {
      setTrial(null);
      setProblem('');
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api<One>(`${path}/preview`, { body: { override: draft } })
        .then((r) => {
          if (!live) return;
          setTrial(r);
          setProblem('');
        })
        .catch((e: Error) => live && setProblem(e.message));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [draft, dirty, path]);

  const save = async (override: string, done: string) => {
    setBusy(override ? 'save' : 'reset');
    try {
      setData(await api<One>(path, { method: 'PUT', body: { override } }));
      setDraft(null);
      setTrial(null);
      setProblem('');
      toast.ok(done);
      onSaved();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const shown = trial || data;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown!.json);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Copying is not allowed in this browser. Select the text and copy it.');
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={data?.name || 'Vehicle Schema'}
      wide
      footer={
        <>
          {data?.overridden && (
            <Button variant="ghost" loading={busy === 'reset'} disabled={!!busy} onClick={() => save('', 'The schema is automatic again.')}>
              Reset to automatic
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button loading={busy === 'save'} disabled={!dirty || !!busy || !!problem} onClick={() => save(text, text.trim() ? 'Override saved. It is live on the website.' : 'The schema is automatic again.')}>
            Save override
          </Button>
        </>
      }
    >
      {error && !data ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data || !shown ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <StockBadge status={data.status} /> <SchemaBadge status={shown.schema} /> {shown.overridden && <Badge color="blue">Override</Badge>}
            {data.path && data.status === 'PUBLISHED' && (
              <a href={`${domainUrl}${data.path}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 font-mono hover:text-blue-700">
                {data.path} <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          {data.status !== 'PUBLISHED' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">This vehicle has no page on the website right now (its address leads to the inventory), so this schema is not public.</div>
          )}

          <section>
            <h3 className="mb-2 text-sm font-bold text-slate-900">Fields</h3>
            <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
              {shown.checks.map((c) => (
                <li key={c.field} className="flex items-start gap-2">
                  <span className="mt-0.5">{ICON[c.level]}</span>
                  <span>
                    <span className={c.level === 'ok' ? 'text-slate-700' : 'font-semibold text-slate-900'}>{c.label}</span>
                    {c.note && <span className="block text-xs text-slate-500">{c.note}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">{trial ? 'JSON-LD with your override (not saved yet)' : 'JSON-LD on the vehicle page'}</h3>
              <Button size="sm" variant="secondary" onClick={copy}>
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy JSON'}
              </Button>
            </div>
            <pre className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-800">{shown.json}</pre>
          </section>

          <section>
            <h3 className="text-sm font-bold text-slate-900">Override (optional)</h3>
            <p className="mb-2 mt-0.5 text-xs text-slate-500">
              Only the fields you write here are fixed. All others keep following the inventory. Use null to remove a field. Example: <code className="font-mono">{'{"color": "Super White", "sku": null}'}</code>
            </p>
            <textarea
              value={text}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              maxLength={20000}
              aria-label="Schema override"
              placeholder="{ }"
              className="min-h-[130px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            />
            {problem && (
              <p role="alert" className="mt-1 text-sm text-red-600">
                {problem}
              </p>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
