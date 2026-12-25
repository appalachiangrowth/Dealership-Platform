'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ExternalLink, LogIn, Ban, CheckCircle2, Unlock, Lock, Shuffle, PenLine, LifeBuoy, Upload } from 'lucide-react';
import { SupportMessages } from '@/components/SupportMessages';
import { FinancingCompany } from '@/components/FinancingCompany';
import { api, auth, siteUrl, DEALER_PORTAL_URL } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useSession } from '@/lib/session';
import { canOpen } from '@/lib/platform-access';
import { useToast } from '@/components/toast';
import { Badge, Button, Card, ErrorBox, Field, Input, LinkButton, Loading, Modal, PageHeader, Select, Stat, StatusBadge, Table, Tabs, Td, Toggle } from '@/components/ui';
import { ago, dateTime } from '@/lib/format';

export default function DealerInspector() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { data, setData, loading, error, reload } = useApi(`/platform/tenants/${id}`);
  const themes = useApi('/platform/themes');
  const activity = useApi(`/platform/activity?tenantId=${id}`);
  const [tab, setTab] = useState('overview');
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  // the unread-messages badge follows changes made on the Messages tab (kept apart from `data`, which would reset the forms)
  const [unreadLive, setUnread] = useState<number | null>(null);
  // Teams & Permissions: the Messages tab needs "Support & Tickets"
  const { canPlatform } = useSession();
  const canSupport = canPlatform('support_messages');
  useEffect(() => {
    if (!canSupport) return;
    const on = () =>
      api<{ byDealer: Record<string, number> }>('/platform/support-messages/count')
        .then((r) => setUnread(r.byDealer[id] || 0))
        .catch(() => {});
    window.addEventListener('pa:support-messages', on);
    return () => window.removeEventListener('pa:support-messages', on);
  }, [id, canSupport]);

  useEffect(() => {
    if (data)
      setF({
        name: data.tenant.name,
        dealerCode: data.tenant.dealerCode,
        domains: data.tenant.domains.map((d: any) => d.domain).join(', '),
        themeId: data.tenant.themeId,
        channel: data.tenant.channel,
        themePin: data.tenant.themePin,
        notes: data.tenant.notes,
        features: { ...data.features, ...(data.featureOverrides || {}) },
      });
  }, [data]);

  if (loading) return <Loading />;
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data || !f) return null;
  const t = data.tenant;
  const site = siteUrl({ id: t.id, domains: t.domains.map((d: any) => d.domain), siteUrl: data.settings.siteUrl });

  async function update(body: Record<string, unknown>, msg = 'Saved') {
    setBusy(true);
    try {
      setData(await api(`/platform/tenants/${id}`, { method: 'PATCH', body }));
      toast.ok(msg);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Support mode: opens this dealership in the Dealership Portal app (new tab), logged in as you.
  // The token travels in the # part of the address, so it is never sent to a server.
  const openPortal = () => {
    const hash = new URLSearchParams({ token: auth.token(), tenant: t.id }).toString();
    window.open(`${DEALER_PORTAL_URL}/support#${hash}`, '_blank', 'noopener');
  };

  const supportUnread: number = canSupport ? (unreadLive ?? data.supportUnread ?? 0) : 0;
  return (
    <>
      <PageHeader
        back="/platform/dealers"
        title={
          <span className="flex items-center gap-3">
            {data.settings.name || t.name} <StatusBadge status={t.status} />
            {supportUnread > 0 && (
              <button
                type="button"
                onClick={() => setTab('messages')}
                className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-1 font-sans text-xs font-bold tracking-normal text-white hover:bg-red-700"
              >
                <LifeBuoy className="h-3.5 w-3.5" /> {supportUnread} new {supportUnread === 1 ? 'message' : 'messages'}
              </button>
            )}
          </span>
        }
        desc={
          <>
            {t.dealerCode} · {t.id} · theme <b>{t.themeId}</b> ({t.channel.toLowerCase()}
            {t.themePin && `, pinned ${t.themePin}`}) · {t.domains.map((d: any) => d.domain).join(', ') || 'no domain'}
          </>
        }
        actions={
          <>
            <LinkButton href={site} target="_blank" variant="secondary">
              <ExternalLink className="h-4 w-4" /> Website
            </LinkButton>
            <Button variant="secondary" onClick={openPortal}>
              <LogIn className="h-4 w-4" /> Open Dealership Portal
            </Button>
            {t.status === 'ACTIVE' ? (
              <Button variant="danger" loading={busy} onClick={() => confirm('Suspend this dealership? Its website goes offline and logins stop working.') && update({ status: 'SUSPENDED' }, 'Suspended')}>
                <Ban className="h-4 w-4" /> Suspend
              </Button>
            ) : (
              <Button variant="success" loading={busy} onClick={() => update({ status: 'ACTIVE' }, 'Activated')}>
                <CheckCircle2 className="h-4 w-4" /> Activate
              </Button>
            )}
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'overview', label: 'Overview' },
          ...(!canSupport ? [] : [{
            id: 'messages',
            label: (
              <span className="inline-flex items-center gap-1.5">
                Messages
                {supportUnread > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">{supportUnread}</span>}
              </span>
            ),
          }]),
          { id: 'business', label: 'Business details' },
          { id: 'team', label: `Team (${data.users.length})` },
          { id: 'settings', label: 'Settings' },
          { id: 'themes', label: 'Theme licenses' },
          { id: 'activity', label: 'Activity' },
        ]}
      />

      {tab === 'overview' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* the three numbers share one full-width row, evenly */}
          <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3 lg:col-span-4">
            <Stat label="For sale" value={data.vehicles.PUBLISHED || 0} sub={`${data.vehicles.DRAFT || 0} drafts · ${data.vehicles.SOLD || 0} sold`} />
            <Stat label="Inquiries" value={Object.values<number>(data.leads).reduce((a, b) => a + b, 0)} sub={`${data.leads.UNREAD || 0} unread`} />
            <Stat label="CarGurus waiting" value={data.cargurusPending} sub={data.cargurusPending ? 'needs your approval' : ''} />
          </div>
          <Card title="Features" className="sm:col-span-2">
            {Object.entries<boolean>(data.features).map(([k, v]) => (
              <div key={k} className="flex justify-between py-1 text-sm">
                <span>{({ tradeIn: 'Trade-In', cargurus: 'CarGurus' } as Record<string, string>)[k] || k.charAt(0).toUpperCase() + k.slice(1)}</span> {v ? <Badge color="green">On</Badge> : <Badge>Off</Badge>}
              </div>
            ))}
          </Card>
          <Card title="Notes" className="sm:col-span-2">
            <p className="text-sm text-slate-600">{t.notes || '—'}</p>
            <p className="mt-2 text-xs text-slate-400">Created {dateTime(t.createdAt)}</p>
          </Card>
        </div>
      )}

      {tab === 'messages' && canSupport && (
        <Card pad={false} title="Support messages from this dealership">
          <SupportMessages dealerId={t.id} initialStatus="all" showDealer={false} />
        </Card>
      )}

      {tab === 'business' && (
        <Card>
          <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            {[
              ['Name', data.settings.name],
              ['Phone', data.settings.phone],
              ['Email', data.settings.email],
              ['Inquiries to', data.settings.leadTo],
              ['Address', [data.settings.street, data.settings.city, data.settings.state, data.settings.zip].filter(Boolean).join(', ')],
              ['Hours', data.settings.hoursShort],
              ['Website address', data.settings.siteUrl],
              ['Own SMTP', data.settings.smtpHost || 'platform mail server'],
              ['CarGurus FTP', data.settings.cargurusFtpHost || '—'],
              ['Feed key', data.settings.feedToken?.set ? 'set' : 'not set'],
            ].map(([k, v]) => (
              <div key={k as string} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">{k}</dt>
                <dd className="text-right font-medium text-slate-800">{v || '—'}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-slate-500">To edit, use “Open Dealership Portal”.</p>
        </Card>
      )}

      {tab === 'team' && (
        <Card pad={false}>
          <Table head={['Person', 'Role', 'Source', 'Last login', 'Status', '']}>
            {data.users.map((u: any) => (
              <tr key={u.id}>
                <Td>
                  <b>{u.name || u.login}</b>
                  <div className="text-xs text-slate-500">{u.login}</div>
                </Td>
                <Td>{u.role}</Td>
                <Td className="text-xs">{u.source}</Td>
                <Td className="text-xs">{ago(u.lastLoginAt)}</Td>
                <Td>{u.disabled ? <Badge color="red">Disabled</Badge> : <Badge color="green">Active</Badge>}</Td>
                <Td>
                  <LinkButton size="sm" variant="secondary" href={`/platform/accounts?open=${u.id}`}>
                    Manage
                  </LinkButton>
                </Td>
              </tr>
            ))}
          </Table>
          <p className="px-5 py-3 text-xs text-slate-500">Add or change roles from the Dealership Portal (Team & permissions).</p>
        </Card>
      )}

      {tab === 'settings' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Identity & domains" actions={<Button size="sm" loading={busy} onClick={() => update({ name: f.name, dealerCode: f.dealerCode, domains: f.domains, notes: f.notes })}>Save</Button>}>
            <div className="space-y-4">
              <Field label="Name">
                <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
              </Field>
              <Field label="Dealer ID" hint="Used in the CarGurus feed. Change it to the account id CarGurus assigns, if any.">
                <Input value={f.dealerCode} onChange={(e) => setF({ ...f, dealerCode: e.target.value })} className="font-mono" />
              </Field>
              <Field label="Domains" hint="Comma separated. The first one is the main domain.">
                <Input value={f.domains} onChange={(e) => setF({ ...f, domains: e.target.value })} />
              </Field>
              <Field label="Internal note">
                <Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
              </Field>
            </div>
          </Card>
          <Card title="Theme release" actions={<Button size="sm" loading={busy} onClick={() => update({ themeId: f.themeId, channel: f.channel, themePin: f.themePin })}>Save</Button>}>
            <div className="space-y-4">
              <Field label="Theme">
                <Select value={f.themeId} onChange={(e) => setF({ ...f, themeId: e.target.value })}>
                  {themes.data?.themes.map((th: any) => (
                    <option key={th.id} value={th.id}>
                      {th.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Release channel" hint="Beta dealers get new theme versions first.">
                <Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
                  <option value="STABLE">Stable</option>
                  <option value="BETA">Beta</option>
                </Select>
              </Field>
              <Field label="Pin to version" hint="Empty = follow the channel.">
                <Input value={f.themePin} onChange={(e) => setF({ ...f, themePin: e.target.value })} placeholder="1.0.0" />
              </Field>
            </div>
          </Card>
          <Card title="Feature flags" actions={<Button size="sm" loading={busy} onClick={() => update({ features: f.features })}>Save</Button>}>
            <div className="space-y-3">
              {(
                [
                  ['facebook', 'Facebook', ''],
                  ['cargurus', 'Cargurus', ''],
                  ['blog', 'Blog', ''],
                  ['financing', 'Financing', 'Show or hide Financing links, sections, and calculator/application CTAs on the storefront.'],
                  ['tradeIn', 'Trade-In', 'Show or hide Trade-In links, sections, and valuation CTAs on the storefront.'],
                ] as const
              ).map(([k, label, desc]) => (
                <Toggle key={k} checked={f.features[k] !== false} onChange={(v) => setF({ ...f, features: { ...f.features, [k]: v } })} label={label} desc={desc || undefined} />
              ))}
            </div>
          </Card>
          <FinancingCompany value={t.financingPartner ?? null} dealer={t.name} busy={busy} onSave={(v, msg) => update({ financingPartner: v }, msg)} />
          <WalkaroundMusic tenantId={id} hasVideos={t.themeId === 'apex-drift'} />
          <FbProxy tenantId={id} />
          <FbCopyStyle tenantId={id} />
          <Card title="Danger zone">
            <p className="mb-3 text-sm text-slate-600">Deleting removes the dealership and all its data (vehicles, inquiries, logins) from the database. This cannot be undone.</p>
            <Button variant="danger" onClick={() => setDelOpen(true)}>
              Delete dealership
            </Button>
          </Card>
        </div>
      )}

      {tab === 'themes' && (
        <Card pad={false}>
          <Table head={['Theme', 'Price', 'Access', '']}>
            {themes.data?.themes.map((th: any) => {
              const lic = data.licenses.find((l: any) => l.themeId === th.id);
              return (
                <tr key={th.id}>
                  <Td>
                    <b>{th.name}</b> {th.id === t.themeId && <Badge color="blue">Active</Badge>}
                  </Td>
                  <Td>{th.priceLabel}</Td>
                  <Td>{!th.paid ? <Badge>Free</Badge> : lic ? <Badge color="green">Unlocked</Badge> : <Badge color="amber">Locked</Badge>}</Td>
                  <Td className="text-right">
                    {th.paid &&
                      (lic ? (
                        <Button size="sm" variant="secondary" onClick={async () => { await api(`/platform/tenants/${id}/licenses/${th.id}`, { method: 'DELETE' }); reload(); }}>
                          <Lock className="h-3.5 w-3.5" /> Lock
                        </Button>
                      ) : (
                        <Button size="sm" onClick={async () => { await api(`/platform/tenants/${id}/licenses/${th.id}`, { method: 'POST' }); reload(); }}>
                          <Unlock className="h-3.5 w-3.5" /> Unlock
                        </Button>
                      ))}
                  </Td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}

      {tab === 'activity' && (
        <Card pad={false}>
          <Table head={['When', 'Action', 'By', 'Details']}>
            {activity.data?.items.map((a: any) => (
              <tr key={a.id}>
                <Td className="whitespace-nowrap text-xs">{dateTime(a.createdAt)}</Td>
                <Td className="font-mono text-xs">{a.action}</Td>
                <Td className="text-xs">{a.actor}</Td>
                <Td className="max-w-md truncate font-mono text-[11px] text-slate-500">{a.detail ? JSON.stringify(a.detail) : ''}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Modal
        open={delOpen}
        onClose={() => setDelOpen(false)}
        title="Delete dealership"
        footer={
          <Button
            variant="danger"
            disabled={del !== t.id}
            onClick={async () => {
              try {
                await api(`/platform/tenants/${id}?confirm=${encodeURIComponent(del)}`, { method: 'DELETE' });
                toast.ok('Dealership deleted');
                router.replace('/platform/dealers');
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            Delete forever
          </Button>
        }
      >
        <p className="mb-3">
          Type <b className="font-mono">{t.id}</b> to confirm.
        </p>
        <Input value={del} onChange={(e) => setDel(e.target.value)} />
      </Modal>
    </>
  );
}


/** the backend's limit (walkaround-music.service.ts) */
const MUSIC_MAX_MB = 50;
const fileTitle = (f: File) => f.name.replace(/\.[^.]+$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 100) || 'Untitled track';
type MusicInfo = {
  mode: 'default' | 'custom' | 'shuffle' | 'none';
  trackId: string;
  /** the shuffle selection (kept while another mode is on) and its latest track */
  trackIds?: string[];
  lastId?: string;
  tracks: { id: string; name: string; seconds: number; isDefault: boolean }[];
};
const trackLength = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** The background music of this dealership's walkaround videos. An uploaded track joins the shared library (Walkaround music). */
function WalkaroundMusic({ tenantId, hasVideos }: { tenantId: string; hasVideos: boolean }) {
  const toast = useToast();
  const path = `/platform/tenants/${tenantId}/walkaround-music`;
  const { data, setData, error, reload } = useApi<MusicInfo>(path);
  // "default" | "none" | "shuffle" | "track:<id>"
  const [picked, setPicked] = useState<string | null>(null);
  /** ticked tracks of the shuffle; null = not touched */
  const [ticked, setTicked] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  // the library belongs to every dealership: only logins that may open it can add to it
  const { me } = useSession();
  const canUpload = canOpen(me?.user, '/platform/walkaround-music');
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [failed, setFailed] = useState('');
  const current = !data ? '' : data.mode === 'custom' ? `track:${data.trackId}` : data.mode;
  const value = picked ?? current;
  const shuffle = value === 'shuffle';
  const pool = ticked ?? data?.trackIds ?? [];
  const poolChanged = !!ticked && (ticked.length !== (data?.trackIds || []).length || ticked.some((x) => !data?.trackIds?.includes(x)));
  const last = data?.tracks.find((x) => x.id === data.lastId);
  const standard = data?.tracks.find((x) => x.isDefault);

  const put = async (body: { mode: string; trackId?: string; trackIds?: string[] }) => {
    setData(await api<MusicInfo>(path, { method: 'PUT', body }));
    setPicked(null);
    setTicked(null);
  };
  const save = async () => {
    setSaving(true);
    try {
      const custom = value.startsWith('track:');
      await put({ mode: custom ? 'custom' : value, trackId: custom ? value.slice(6) : '', trackIds: shuffle ? pool : undefined });
      toast.ok('Saved. New walkaround videos use this setting.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const pick = (list: FileList | null) => {
    const l = Array.from(list || []);
    if (input.current) input.current.value = '';
    if (!l.length) return;
    const big = l.find((f) => f.size > MUSIC_MAX_MB * 1024 * 1024);
    if (big) return toast.error(`${big.name} is too big (at most ${MUSIC_MAX_MB} MB).`);
    setFailed('');
    setFiles(l);
    setName(fileTitle(l[0]));
  };

  /** adds the files to the library, then uses the track for this dealership, or adds it to the shuffle */
  const upload = async () => {
    if (!files.length || !data) return;
    setUploading(true);
    setFailed('');
    const known = new Set(data.tracks.map((x) => x.id));
    const added: string[] = [];
    let left = files;
    let problem = '';
    try {
      while (left.length) {
        const form = new FormData();
        form.append('name', files.length === 1 ? name : fileTitle(left[0]));
        form.append('file', left[0]);
        const lib = await api<{ tracks: { id: string; createdAt: string }[] }>('/platform/walkaround-music', { form });
        const t = lib.tracks.filter((x) => !known.has(x.id)).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
        lib.tracks.forEach((x) => known.add(x.id));
        if (t) added.push(t.id);
        left = left.slice(1);
      }
    } catch (e) {
      problem = (e as Error).message;
    }
    setFiles(left);
    if (problem && files.length > 1) setName(fileTitle(left[0]));
    if (problem) setFailed(files.length > 1 ? `${left[0].name}: ${problem}` : problem);
    if (added.length) {
      const next = [...pool, ...added];
      try {
        if (!shuffle) await put({ mode: 'custom', trackId: added[0] });
        else if (next.length > 1) await put({ mode: 'shuffle', trackIds: next });
        else {
          // one track is no shuffle yet: ticked, and saved together with the next one
          setPicked('shuffle');
          setTicked(next);
          reload();
        }
        if (!problem) toast.ok(!shuffle ? 'Track added. New walkaround videos of this dealership use it.' : next.length > 1 ? (added.length === 1 ? 'Track added to the shuffle.' : `${added.length} tracks added to the shuffle.`) : 'Track added. Choose at least one more.');
      } catch {
        if (shuffle) setTicked(next);
        reload();
        toast.error('The music was added, but not set for this dealership. Choose it and press Save.');
      }
    }
    setUploading(false);
  };

  return (
    <Card
      title="Walkaround video music"
      actions={
        <Button size="sm" loading={saving} disabled={!data || uploading || (value === current && !(shuffle && poolChanged)) || (shuffle && pool.length < 2)} onClick={save}>
          Save
        </Button>
      }
    >
      {error && !data ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="space-y-3">
          <Field label="Background music" hint="Used for videos uploaded from now on. Videos already on the website stay as they are.">
            <Select value={value} onChange={(e) => setPicked(e.target.value)}>
              <option value="default">Use default{standard ? ` (${standard.name})` : ' (no default track set)'}</option>
              <option value="shuffle">Shuffle selected tracks</option>
              <option value="none">No music</option>
              {data.tracks.length > 0 && (
                <optgroup label="Specific track">
                  {data.tracks.map((x) => (
                    <option key={x.id} value={`track:${x.id}`}>
                      {x.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </Field>
          {shuffle && (
            <fieldset>
              <legend className="sr-only">Tracks to shuffle</legend>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  {pool.length} of {data.tracks.length} selected
                </span>
                <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => setTicked(pool.length === data.tracks.length ? [] : data.tracks.map((x) => x.id))}>
                  {pool.length === data.tracks.length ? 'Clear all' : 'Select all'}
                </button>
              </div>
              <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                {data.tracks.map((x) => (
                  <label key={x.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-blue-600"
                      checked={pool.includes(x.id)}
                      onChange={(e) => setTicked(e.target.checked ? [...pool, x.id] : pool.filter((id) => id !== x.id))}
                    />
                    <span className="min-w-0 flex-1 truncate" title={x.name}>
                      {x.name}
                    </span>
                    <span className="text-xs tabular-nums text-slate-500">{trackLength(x.seconds)}</span>
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">
                {pool.length < 2 ? 'Choose at least 2 tracks.' : 'Each new video gets the next track in random order. A track comes back only after all the others had their turn.'}
                {last && ` Last used: ${last.name}.`}
              </p>
            </fieldset>
          )}
          {canUpload && (
            <div className="flex flex-wrap items-center gap-3">
              <input ref={input} type="file" accept=".mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav" aria-label="Music file" multiple={shuffle} className="hidden" onChange={(e) => pick(e.target.files)} />
              <Button size="sm" variant="secondary" disabled={saving || uploading} onClick={() => input.current?.click()}>
                <Upload className="h-3.5 w-3.5" /> Upload music
              </Button>
              <span className="text-xs text-slate-500">MP3, M4A or WAV, up to {MUSIC_MAX_MB} MB{shuffle ? ' each. You can choose several at once.' : ''}</span>
            </div>
          )}
          {!hasVideos && <p className="text-xs text-slate-500">Walkaround videos are available with the Apex Drift theme only. This dealership uses another theme.</p>}
        </div>
      )}
      <Modal
        open={files.length > 0}
        onClose={() => !uploading && setFiles([])}
        title="Upload music"
        footer={
          <>
            <Button variant="secondary" disabled={uploading} onClick={() => setFiles([])}>
              Cancel
            </Button>
            <Button loading={uploading} disabled={files.length === 1 && !name.trim()} onClick={upload}>
              {shuffle ? 'Upload and add to shuffle' : 'Upload and use'}
            </Button>
          </>
        }
      >
        {files.length > 1 ? (
          <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm">
            {files.map((f, i) => (
              <li key={i} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate">{fileTitle(f)}</span>
                <span className="text-xs tabular-nums text-slate-500">{(f.size / 1024 / 1024).toFixed(1)} MB</span>
              </li>
            ))}
          </ul>
        ) : (
          <Field label="Track name" hint={files[0] ? `${files[0].name} · ${(files[0].size / 1024 / 1024).toFixed(1)} MB` : ''}>
            <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
        <p className="mt-3 text-xs text-slate-500">{shuffle ? 'This dealership shuffles it with the selected tracks right away.' : 'This dealership uses the track right away.'} It is also added to the Walkaround music library, so other dealerships can use it. Only upload music you are allowed to use on dealer websites.</p>
        {failed && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {failed}
          </p>
        )}
      </Modal>
    </Card>
  );
}

type FbProxyInfo = { state: 'none' | 'ok' | 'unreadable' | 'mixed'; proxy: string; withLogin: boolean; logins: number; required: boolean };

/** The proxy all Facebook logins of this dealership go through. The saved password is never shown again. */
function FbProxy({ tenantId }: { tenantId: string }) {
  const toast = useToast();
  const { data, setData, error, reload } = useApi<FbProxyInfo>(`/platform/tenants/${tenantId}/fb-proxy`);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState('');

  const save = async (what: 'save' | 'remove', proxy: string) => {
    setBusy(what);
    setFailed('');
    try {
      setData(await api<FbProxyInfo>(`/platform/tenants/${tenantId}/fb-proxy`, { method: 'PUT', body: { proxy } }));
      setValue('');
      toast.ok(proxy ? 'Facebook proxy saved for this dealership.' : 'Facebook proxy removed.');
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <Card
      title="Facebook proxy"
      actions={
        <Button size="sm" loading={busy === 'save'} disabled={!data || !!busy || !value.trim()} onClick={() => save('save', value.trim())}>
          Save
        </Button>
      }
    >
      {error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {data.state === 'none' ? (
              <Badge color={data.required ? 'red' : 'amber'}>{data.required ? 'No proxy: Facebook is blocked' : "No proxy: uses the server's address"}</Badge>
            ) : (
              <>
                <Badge color={data.state === 'ok' ? 'green' : 'red'}>{{ ok: 'Assigned', unreadable: 'Cannot be read: enter it again', mixed: 'Not the same for every login: save it again' }[data.state]}</Badge>
                {data.proxy && <span className="break-all font-mono text-xs">{data.proxy}</span>}
                {data.withLogin && <span className="text-xs text-slate-500">with login</span>}
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busy === 'remove'}
                  disabled={!!busy}
                  onClick={() => confirm('Remove the Facebook proxy of this dealership?') && save('remove', '')}
                >
                  Remove
                </Button>
              </>
            )}
          </div>
          <Field label={data.state === 'none' ? 'Proxy address' : 'New proxy address'} hint="Used by every Facebook login of this dealership, including ones added later. One proxy per dealership.">
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="http://user:password@host:port"
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          {failed && (
            <p role="alert" className="text-sm text-red-600">
              {failed}
            </p>
          )}
          <FbRefreshCheck tenantId={tenantId} />
        </div>
      )}
    </Card>
  );
}

type FbRefreshLogin = { login: string; name: string; fbName: string; scanning: boolean; lastScanAt: string | null; scanError: string; nextManualScanAt: string | null; pausedUntil: string | null };
type FbRefreshInfo = { serverTime: string; logins: FbRefreshLogin[] };

/** Marketplace refresh check of each connected Facebook login: when it last ran, and "Check now" (once per 45 minutes). */
function FbRefreshCheck({ tenantId }: { tenantId: string }) {
  const toast = useToast();
  const path = `/platform/tenants/${tenantId}/fb-refresh`;
  const { data, setData, error, reload } = useApi<FbRefreshInfo>(path);
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState('');

  // follows a running check closely, and a cooldown once a minute
  const scanning = !!data?.logins.some((l) => l.scanning);
  const waiting = !!data?.logins.some((l) => l.nextManualScanAt || l.pausedUntil);
  useEffect(() => {
    if (!scanning && !waiting) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, scanning ? 6000 : 60_000);
    return () => clearInterval(t);
  }, [scanning, waiting, reload]);

  const check = async (login: string) => {
    setBusy(login);
    setFailed('');
    try {
      setData(await api<FbRefreshInfo>(`${path}/scan`, { method: 'POST', body: { login } }));
      toast.ok('Checking the listings on Facebook. This can take a few minutes.');
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="border-t border-slate-100 pt-4">
      <h3 className="text-sm font-semibold text-slate-900">Marketplace refresh check</h3>
      <p className="mt-0.5 text-xs text-slate-500">Looks for the refresh buttons Facebook offers. Runs by itself every 12 to 24 hours; by hand once per 45 minutes per login.</p>
      {error && !data ? (
        <div className="mt-3">
          <ErrorBox error={error} retry={reload} />
        </div>
      ) : !data ? (
        <Loading />
      ) : !data.logins.length ? (
        <p className="mt-3 text-sm text-slate-600">No Facebook login is connected yet. The dealer connects it in FB Poster.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {data.logins.map((l) => {
            const minutes = l.nextManualScanAt ? Math.max(1, Math.ceil((new Date(l.nextManualScanAt).getTime() - new Date(data.serverTime).getTime()) / 60_000)) : 0;
            const note = l.scanning ? '' : l.pausedUntil ? `Safety cooldown until ${dateTime(l.pausedUntil)}` : minutes ? `Can be checked again in ${minutes} min` : '';
            return (
              <li key={l.login} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-900">
                    {l.name}
                    {l.fbName && <span className="font-normal text-slate-500"> · Facebook: {l.fbName}</span>}
                  </div>
                  <div className="text-xs text-slate-500">
                    {l.scanning ? 'Checking the listings on Facebook…' : l.lastScanAt ? `Last checked ${ago(l.lastScanAt)} (${dateTime(l.lastScanAt)})` : 'Not checked yet'}
                    {note && ` · ${note}`}
                  </div>
                  {l.scanError && !l.scanning && <div className="text-xs text-red-600">Last check did not finish: {l.scanError}</div>}
                </div>
                <Button size="sm" variant="secondary" loading={busy === l.login || l.scanning} disabled={!!busy || !!note} onClick={() => check(l.login)}>
                  Check now
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {failed && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {failed}
        </p>
      )}
    </div>
  );
}

type FbTemplate = { id: string; name: string; style: string; sample: string };

/**
 * Facebook description style of this dealership (Marketplace listing text): Auto-Rotate across the 10 styles, or one
 * fixed style. Every style is plain English (no emojis, no ALL-CAPS headers, no links); the preview is written for a
 * sample car with this dealership's own name, phone and address. Listing text the dealer edited by hand is kept.
 */
function FbCopyStyle({ tenantId }: { tenantId: string }) {
  const toast = useToast();
  const { data, setData, error, reload } = useApi<{ current: string; templates: FbTemplate[] }>(`/platform/tenants/${tenantId}/fb-copy-template`);
  const [sel, setSel] = useState('');
  const [pv, setPv] = useState('template_1');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!data) return;
    setSel(data.current);
    if (data.current !== 'auto_rotate') setPv(data.current);
  }, [data]);

  const save = async () => {
    setSaving(true);
    try {
      setData(await api(`/platform/tenants/${tenantId}/fb-copy-template`, { method: 'PUT', body: { template: sel } }));
      toast.ok('Facebook description style saved. New listings use it; text the dealer edited by hand is kept.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const shown = data?.templates.find((t) => t.id === pv) || data?.templates[0];
  const label = (id: string) => (id === 'auto_rotate' ? 'Auto-Rotate Across All 10' : `Template ${id.replace('template_', '')}`);
  const row = (on: boolean) =>
    `flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition ${on ? 'border-blue-500 bg-blue-50 ring-1 ring-blue-500' : 'border-slate-200 bg-white hover:bg-slate-50'}`;

  return (
    <Card
      title="Facebook description style"
      className="lg:col-span-2"
      actions={
        <Button size="sm" loading={saving} disabled={!data || sel === data.current} onClick={save}>
          Save
        </Button>
      }
    >
      {error ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
          <div className="space-y-2" role="radiogroup" aria-label="Facebook description style">
            <p className="text-xs text-slate-500">
              The writing style of this dealership&apos;s Facebook Marketplace listings. All styles are plain English: no emojis, no ALL-CAPS headers, no links. Text the
              dealer wrote or edited by hand is always kept.
            </p>
            <button type="button" role="radio" aria-checked={sel === 'auto_rotate'} className={row(sel === 'auto_rotate')} onClick={() => setSel('auto_rotate')}>
              <Shuffle className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  Auto-Rotate Across All 10 {data.current === 'auto_rotate' && <Badge color="green">Current</Badge>}
                </span>
                <span className="block text-xs text-slate-500">Each vehicle gets one of the 10 styles (always the same one for the same car). Recommended.</span>
              </span>
            </button>
            <div className="max-h-[430px] space-y-1.5 overflow-y-auto pr-1">
              {data.templates.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={sel === t.id}
                  className={row(sel === t.id)}
                  onClick={() => {
                    setSel(t.id);
                    setPv(t.id);
                  }}
                  onMouseEnter={() => setPv(t.id)}
                  onFocus={() => setPv(t.id)}
                >
                  <PenLine className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                      {label(t.id)} · {t.name} {data.current === t.id && <Badge color="green">Current</Badge>}
                    </span>
                    <span className="block text-xs text-slate-500">{t.style}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Live sample</span>
              <span className="text-sm font-semibold text-slate-900">
                {shown ? `${label(shown.id)} · ${shown.name}` : ''}
              </span>
              {sel === 'auto_rotate' && <span className="ml-auto text-xs text-slate-500">Auto-Rotate uses all 10 — hover a style to preview it</span>}
            </div>
            <pre className="m-0 max-h-[470px] overflow-y-auto whitespace-pre-wrap break-words px-4 py-3 font-sans text-[13px] leading-relaxed text-slate-800">{shown?.sample}</pre>
            <p className="border-t border-slate-200 px-4 py-2 text-[11px] text-slate-500">Sample: a 2019 Honda Civic EX with this dealership&apos;s name, phone and address from Business details.</p>
          </div>
        </div>
      )}
    </Card>
  );
}
