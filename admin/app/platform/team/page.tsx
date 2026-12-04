'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Info, KeyRound, Lock, MoreVertical, Pencil, Search, ShieldCheck, Sparkles, Trash2, UserPlus } from 'lucide-react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, Drawer, ErrorBox, Field, Input, Loading, Toggle, cx } from '@/components/ui';
import { ago } from '@/lib/format';

/** Platform Admin › Team & permissions (Teams & Permissions for Platform Admin staff). Same look as the Dealer Portal's Team page. */

type Role = 'SUPER_ADMIN' | 'MEMBER';
interface Member {
  id: string;
  login: string;
  name: string;
  email: string;
  role: Role;
  permissions: string[];
  /** every dealership, or only allowedTenantIds */
  dealerAccessMode: 'ALL' | 'SELECTED';
  allowedTenantIds: string[];
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
interface TeamData {
  members: Member[];
  catalog: {
    permissions: Record<string, { label: string; desc: string; pages?: string[] }>;
    roles: Record<Role, { label: string; desc: string }>;
    presets: Record<string, { label: string; desc: string; perms: string[] }>;
  };
  grantable: string[];
  canManageSuperAdmins: boolean;
  /** the caller has every dealership, so may give "All dealerships" */
  canGrantAllDealerships: boolean;
  /** the dealerships the caller may hand out */
  dealerships: { id: string; name: string; status: string }[];
  activeSuperAdmins: number;
}
interface Form {
  id?: string;
  name: string;
  email: string;
  password: string;
  role: Role;
  permissions: string[];
  dealerAccessMode: 'ALL' | 'SELECTED';
  allowedTenantIds: string[];
  isActive: boolean;
}

const CARD = 'rounded-[14px] border border-[#E5E9F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]';
const FLD = 'flex min-h-[42px] items-stretch overflow-hidden rounded-lg border border-[#CBD5E1] bg-white focus-within:border-[#2563EB] focus-within:shadow-[0_0_0_3px_rgba(37,99,235,0.18)]';
const CTRL = 'min-w-0 flex-1 border-0 bg-transparent px-3 text-sm text-[#0F172A] outline-none placeholder:text-[#7A8599]';
const TH = 'whitespace-nowrap px-3.5 py-2.5 text-left text-xs font-semibold uppercase tracking-[0.04em] text-[#526077]';
const TD = 'border-t border-[#EEF1F6] p-3.5 align-middle';
const BTN_P = 'inline-flex min-h-[42px] items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#2563EB] px-[18px] text-sm font-semibold text-white transition hover:bg-[#1D4ED8]';
const BTN_S = 'inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3 text-[13px] font-semibold text-[#0F172A] transition hover:bg-[#F8FAFC]';

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** a strong password to hand over (the member can change it under Password) */
function makePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const a = new Uint32Array(14);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => chars[n % chars.length]).join('');
}

export default function PlatformTeamPage() {
  const { data, loading, error, reload } = useApi<TeamData>('/platform-admin/team');
  const { me } = useSession();
  const toast = useToast();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'members' | 'matrix'>('members');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [menu, setMenu] = useState<string | null>(null);

  // the "…" menu closes on any outside click
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const t = setTimeout(() => window.addEventListener('click', close), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('click', close);
    };
  }, [menu]);

  const members = useMemo(() => data?.members || [], [data]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return members.filter(
      (m) =>
        (!t || [m.name, m.email, m.login].some((x) => String(x || '').toLowerCase().includes(t))) &&
        (!filter || (filter === 'disabled' ? !m.isActive : filter === m.role)),
    );
  }, [members, q, filter]);

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!data || !me) return null;

  const perms = data.catalog.permissions;
  const keys = Object.keys(perms);
  const presets = data.catalog.presets;
  const label = (k: string) => perms[k]?.label || k;

  const startAdd = () =>
    setForm({
      name: '',
      email: '',
      password: makePassword(),
      role: 'MEMBER',
      permissions: [...(presets.MARKETING_SUPPORT?.perms || [])],
      // a manager limited to some dealerships starts the new person on those same dealerships
      dealerAccessMode: data.canGrantAllDealerships ? 'ALL' : 'SELECTED',
      allowedTenantIds: data.canGrantAllDealerships ? [] : data.dealerships.map((d) => d.id),
      isActive: true,
    });
  const startEdit = (m: Member) => setForm(toForm(m));
  const dealerName = (id: string) => data.dealerships.find((d) => d.id === id)?.name || id;
  /** "All dealerships" / "Peerless Auto Sales" / "Peerless Auto Sales +2" */
  const DealerBadges = ({ m }: { m: Member }) =>
    m.role === 'SUPER_ADMIN' || m.dealerAccessMode !== 'SELECTED' ? (
      <span className="whitespace-nowrap rounded-md bg-[#EAF1FF] px-2 py-0.5 text-[12px] font-semibold text-[#1D4ED8]">All dealerships</span>
    ) : (
      <div className="flex flex-wrap gap-1.5" title={m.allowedTenantIds.map(dealerName).join(', ')}>
        {m.allowedTenantIds.slice(0, 2).map((id) => (
          <span key={id} className="whitespace-nowrap rounded-md bg-[#FEF3C7] px-2 py-0.5 text-[12px] font-semibold text-[#92400E]">
            {dealerName(id)}
          </span>
        ))}
        {m.allowedTenantIds.length > 2 && <span className="whitespace-nowrap rounded-md bg-[#F1F5F9] px-2 py-0.5 text-[12px] font-semibold text-[#334155]">+{m.allowedTenantIds.length - 2}</span>}
        {!m.allowedTenantIds.length && <span className="text-[12px] text-[#B45309]">No dealership</span>}
      </div>
    );

  async function save() {
    if (!form) return;
    setBusy(true);
    try {
      const self = form.id === me!.user.id;
      const body: Record<string, unknown> = { name: form.name, email: form.email };
      if (form.password) body.password = form.password;
      if (!self) {
        body.role = form.role;
        if (form.role === 'MEMBER') {
          body.permissions = form.permissions;
          body.dealerAccessMode = form.dealerAccessMode;
          body.allowedTenantIds = form.dealerAccessMode === 'SELECTED' ? form.allowedTenantIds : [];
        }
        body.isActive = form.isActive;
      }
      if (form.id) await api(`/platform-admin/team/${form.id}`, { method: 'PATCH', body });
      else await api('/platform-admin/team', { body });
      toast.ok(form.id ? 'Saved' : `${form.name || form.email} can now log in to the Platform Admin`);
      setForm(null);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function setActive(m: Member, isActive: boolean) {
    try {
      await api(`/platform-admin/team/${m.id}`, { method: 'PATCH', body: { isActive } });
      toast.ok(isActive ? `${m.name || m.email} can log in again.` : `${m.name || m.email} can no longer log in.`);
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function remove(m: Member) {
    if (!confirm(`Delete the Platform Admin login of ${m.name || m.email}? This cannot be undone.`)) return;
    try {
      await api(`/platform-admin/team/${m.id}`, { method: 'DELETE' });
      setForm(null);
      toast.ok('Login deleted');
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  /** a member's row may be changed by this login (a team manager never touches Super Admins) */
  const canTouch = (m: Member) => m.role !== 'SUPER_ADMIN' || data.canManageSuperAdmins;
  const presetOf = (list: string[]) => Object.entries(presets).find(([, p]) => sameSet(p.perms, list))?.[0] || 'CUSTOM';

  return (
    <>
      <header className="-mx-4 -mt-6 mb-6 border-b border-[#E5E9F0] bg-white px-4 pt-5 sm:-mx-8 sm:-mt-8 sm:px-8">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex min-w-[280px] flex-1 flex-col gap-1">
            <h1 className="m-0 text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Team &amp; permissions</h1>
            <p className="m-0 text-sm text-[#526077]">Add Platform Admin staff and choose exactly which sections each person can open.</p>
          </div>
          <button type="button" className={BTN_P} onClick={startAdd}>
            <UserPlus className="h-4 w-4" /> Add team member
          </button>
        </div>
        <nav aria-label="Team sections" className="mt-3.5 flex gap-6">
          {(
            [
              ['members', `Members (${members.length})`],
              ['matrix', 'Permissions overview'],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-current={tab === k ? 'page' : undefined}
              onClick={() => setTab(k)}
              className={cx(
                'inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-0.5 text-sm font-semibold transition',
                tab === k ? 'border-[#2563EB] text-[#1D4ED8]' : 'border-transparent text-[#526077] hover:text-[#0F172A]',
              )}
            >
              {l}
            </button>
          ))}
        </nav>
      </header>

      {tab === 'members' ? (
        <div className="flex flex-col gap-5">
          <div className={cx(CARD, 'overflow-x-auto')}>
            <div className="flex flex-wrap gap-3 border-b border-[#E5E9F0] p-3">
              <div className={cx(FLD, 'flex-[1_1_260px]')}>
                <span className="flex items-center pl-3 text-[#64748B]">
                  <Search className="h-4 w-4" />
                </span>
                <label htmlFor="pt-q" className="sr-only">
                  Search team
                </label>
                <input id="pt-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or email" className={CTRL} />
              </div>
              <div className={cx(FLD, 'flex-[0_1_220px]')}>
                <label htmlFor="pt-f" className="sr-only">
                  Filter
                </label>
                <select id="pt-f" value={filter} onChange={(e) => setFilter(e.target.value)} className={cx(CTRL, 'cursor-pointer')}>
                  <option value="">Everyone</option>
                  <option value="SUPER_ADMIN">Super Admins</option>
                  <option value="MEMBER">Team members</option>
                  <option value="disabled">Disabled logins</option>
                </select>
              </div>
            </div>
            <table className="w-full min-w-[920px] border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC]">
                  <th className={TH}>Team member</th>
                  <th className={TH}>Role</th>
                  <th className={TH}>Can open</th>
                  <th className={TH}>Dealerships</th>
                  <th className={TH}>Last active</th>
                  <th className={TH}>Status</th>
                  <th className={cx(TH, 'text-right')}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((m) => {
                  const self = m.id === me.user.id;
                  const touch = canTouch(m);
                  return (
                    <tr key={m.id} className="hover:bg-[#F8FAFC]">
                      <td className={TD}>
                        <div className="flex items-center gap-3">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EAF1FF] font-bold text-[#1D4ED8]">
                            {(m.name || m.email || '?').charAt(0).toUpperCase()}
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="text-sm font-semibold text-[#0F172A]">
                              {m.name || m.email} {self && <span className="font-medium text-[#526077]">(you)</span>}
                            </span>
                            <span className="truncate text-[13px] text-[#526077]">{m.email || m.login}</span>
                          </span>
                        </div>
                      </td>
                      <td className={TD}>
                        {m.role === 'SUPER_ADMIN' ? (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#EAF1FF] px-2.5 py-1 text-[12.5px] font-semibold text-[#1D4ED8]">
                            <ShieldCheck className="h-3.5 w-3.5" /> Super Admin
                          </span>
                        ) : (
                          <span className="inline-flex whitespace-nowrap rounded-full bg-[#F1EDFF] px-2.5 py-1 text-[12.5px] font-semibold text-[#5B3FD6]">
                            {presetOf(m.permissions) === 'CUSTOM' ? 'Custom' : presets[presetOf(m.permissions)].label}
                          </span>
                        )}
                      </td>
                      <td className={cx(TD, 'max-w-[300px]')}>
                        {m.role === 'SUPER_ADMIN' ? (
                          <span className="text-[13px] text-[#334155]">Everything, including the team</span>
                        ) : m.permissions.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {m.permissions.map((p) => (
                              <span key={p} className="whitespace-nowrap rounded-md bg-[#F1F5F9] px-2 py-0.5 text-[12px] font-medium text-[#334155]">
                                {label(p)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[13px] text-[#B45309]">Nothing yet</span>
                        )}
                      </td>
                      <td className={cx(TD, 'max-w-[200px]')}>
                        <DealerBadges m={m} />
                      </td>
                      <td className={cx(TD, 'whitespace-nowrap text-[13px] text-[#334155]')}>{m.lastLoginAt ? ago(m.lastLoginAt) : 'Never'}</td>
                      <td className={TD}>
                        {m.isActive ? (
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#E8F7EE] px-2.5 py-[3px] text-xs font-semibold text-[#15803D]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#FEE2E2] px-2.5 py-[3px] text-xs font-semibold text-[#B91C1C]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]" />
                            Disabled
                          </span>
                        )}
                      </td>
                      <td className={cx(TD, 'text-right')}>
                        {touch ? (
                          <div className="relative inline-flex gap-1.5">
                            <button type="button" className={BTN_S} onClick={() => startEdit(m)}>
                              <Pencil className="h-3.5 w-3.5" /> {self ? 'Profile' : 'Edit'}
                            </button>
                            {!self && (
                              <button
                                type="button"
                                aria-label={`More actions for ${m.name || m.email}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMenu(menu === m.id ? null : m.id);
                                }}
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E9F0] bg-white text-[#334155] hover:bg-[#F8FAFC]"
                              >
                                <MoreVertical className="h-[18px] w-[18px]" />
                              </button>
                            )}
                            {menu === m.id && (
                              <div className="absolute right-0 top-11 z-30 w-52 overflow-hidden rounded-xl border border-[#E5E9F0] bg-white py-1 text-left shadow-[0_8px_24px_rgba(15,23,42,0.15)]">
                                <button type="button" onClick={() => setForm({ ...toForm(m), password: makePassword() })} className="flex w-full items-center gap-2 px-3 py-2 text-[13px] hover:bg-[#F8FAFC]">
                                  <KeyRound className="h-4 w-4 text-[#526077]" /> Reset password
                                </button>
                                <button type="button" onClick={() => setActive(m, !m.isActive)} className="flex w-full items-center gap-2 px-3 py-2 text-[13px] hover:bg-[#F8FAFC]">
                                  <ShieldCheck className="h-4 w-4 text-[#526077]" /> {m.isActive ? 'Disable login' : 'Enable login'}
                                </button>
                                <button type="button" onClick={() => remove(m)} className="flex w-full items-center gap-2 px-3 py-2 text-[13px] text-[#B91C1C] hover:bg-[#FEF2F2]">
                                  <Trash2 className="h-4 w-4" /> Delete login
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[12px] text-[#64748B]" title="Only a Super Admin can change a Super Admin">
                            <Lock className="h-3.5 w-3.5" /> Super Admin only
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!shown.length && (
                  <tr>
                    <td colSpan={7} className={cx(TD, 'py-8 text-center text-sm text-[#526077]')}>
                      Nobody matches your search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-start gap-2.5 rounded-[10px] border border-[#DBE7FE] bg-[#EFF6FF] px-3.5 py-3 text-[13px] text-[#1E3A8A]">
            <Info className="mt-px h-4 w-4 shrink-0" />
            <span>
              A <b>Super Admin</b> can open everything. A <b>team member</b> only sees the sections switched on for them, and — if you limit them — only the dealerships you pick.
              Everything else is hidden from the menu and refused by the server, even when someone types the address. Changes apply immediately. At least one active Super Admin
              always remains.
            </span>
          </div>
        </div>
      ) : (
        <div className={cx(CARD, 'overflow-x-auto')}>
          <table className="w-full min-w-[720px] border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC]">
                <th className={TH}>Section</th>
                {members.map((m) => (
                  <th key={m.id} className={cx(TH, 'text-center normal-case tracking-normal')}>
                    <span className={cx('block max-w-[120px] truncate', !m.isActive && 'text-[#94A3B8] line-through')}>{m.name || m.email}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k}>
                  <td className={TD}>
                    <div className="text-sm font-semibold text-[#0F172A]">{perms[k].label}</div>
                    <div className="max-w-[380px] text-[12.5px] text-[#526077]">{perms[k].desc}</div>
                    {!!perms[k].pages?.length && <div className="mt-0.5 max-w-[380px] text-[11.5px] text-[#7A8599]">Opens: {perms[k].pages!.join(' · ')}</div>}
                  </td>
                  {members.map((m) => (
                    <td key={m.id} className={cx(TD, 'text-center')}>
                      {m.permissions.includes(k) ? <Check className="mx-auto h-[18px] w-[18px] text-[#16A34A]" aria-label="Yes" /> : <span className="text-[#CBD5E1]" aria-label="No">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="bg-[#F8FAFC]">
                <td className={TD}>
                  <div className="text-sm font-semibold text-[#0F172A]">Dealerships</div>
                  <div className="max-w-[380px] text-[12.5px] text-[#526077]">Which dealerships the person can see and work on.</div>
                </td>
                {members.map((m) => (
                  <td key={m.id} className={cx(TD, 'text-center')}>
                    <div className="flex justify-center">
                      <DealerBadges m={m} />
                    </div>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <Drawer
        open={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? (form.id === me.user.id ? 'Your profile' : `Edit ${form.name || form.email}`) : 'Add team member'}
        footer={
          form && (
            <>
              {form.id && form.id !== me.user.id && (
                <Button variant="ghost" className="mr-auto text-red-600" onClick={() => remove(members.find((m) => m.id === form.id)!)}>
                  <Trash2 className="h-4 w-4" /> Delete
                </Button>
              )}
              <Button variant="secondary" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button
                onClick={save}
                loading={busy}
                disabled={
                  !form.email ||
                  (!form.id && form.password.length < 8) ||
                  (form.id !== me.user.id && form.role === 'MEMBER' && form.dealerAccessMode === 'SELECTED' && !form.allowedTenantIds.length)
                }
              >
                {form.id ? 'Save changes' : 'Add team member'}
              </Button>
            </>
          )
        }
      >
        {form && <MemberForm form={form} setForm={setForm} data={data} self={form.id === me.user.id} />}
      </Drawer>
    </>
  );
}

const toForm = (m: Member): Form => ({
  id: m.id,
  name: m.name,
  email: m.email || m.login,
  password: '',
  role: m.role,
  permissions: [...m.permissions],
  dealerAccessMode: m.role === 'SUPER_ADMIN' ? 'ALL' : m.dealerAccessMode,
  allowedTenantIds: [...(m.allowedTenantIds || [])],
  isActive: m.isActive,
});

function MemberForm({ form, setForm, data, self }: { form: Form; setForm: (f: Form) => void; data: TeamData; self: boolean }) {
  const perms = data.catalog.permissions;
  const presets = data.catalog.presets;
  const keys = Object.keys(perms);
  const can = (k: string) => data.grantable.includes(k);
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const toggle = (k: string, on: boolean) => set({ permissions: on ? keys.filter((x) => x === k || form.permissions.includes(x)) : form.permissions.filter((x) => x !== k) });
  const activePreset = Object.entries(presets).find(([, p]) => sameSet(p.perms, form.permissions))?.[0] || 'CUSTOM';
  const locked = self; // nobody changes their own role / permissions

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Sara Khan" autoComplete="off" />
        </Field>
        <Field label="Email (login)">
          <Input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} placeholder="name@company.com" autoComplete="off" />
        </Field>
        <Field
          label={form.id ? 'New password' : 'Password'}
          hint={form.id ? 'Leave empty to keep the current password.' : 'At least 8 characters. Send it to the person safely; they can change it under Password.'}
          className="sm:col-span-2"
        >
          <div className="flex gap-2">
            <Input value={form.password} onChange={(e) => set({ password: e.target.value })} placeholder={form.id ? 'Unchanged' : ''} autoComplete="new-password" className="font-mono" />
            <Button type="button" variant="secondary" onClick={() => set({ password: makePassword() })}>
              <Sparkles className="h-4 w-4" /> Generate
            </Button>
          </div>
        </Field>
      </div>

      {!self && <Toggle checked={form.isActive} onChange={(v) => set({ isActive: v })} label="Active" desc="A disabled login cannot sign in; nothing else changes." />}

      <div>
        <div className="mb-2 text-sm font-semibold text-slate-800">Role</div>
        {locked && (
          <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
            <Lock className="h-3.5 w-3.5" /> You cannot change your own role or permissions. Another Super Admin can.
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {(['MEMBER', 'SUPER_ADMIN'] as Role[]).map((r) => {
            const disabled = locked || (r === 'SUPER_ADMIN' && !data.canManageSuperAdmins);
            return (
              <button
                key={r}
                type="button"
                disabled={disabled}
                onClick={() => set({ role: r })}
                className={cx(
                  'rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                  form.role === r ? 'border-[#2563EB] bg-[#EFF6FF] ring-1 ring-[#2563EB]' : 'border-[#E5E9F0] hover:border-[#CBD5E1]',
                )}
              >
                <div className="text-sm font-semibold text-[#0F172A]">{data.catalog.roles[r].label}</div>
                <div className="text-xs text-[#526077]">{data.catalog.roles[r].desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {form.role === 'MEMBER' && (
        <>
          <div>
            <div className="mb-2 text-sm font-semibold text-slate-800">Quick presets</div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(presets).map(([k, p]) => {
                const ok = p.perms.every(can);
                return (
                  <button
                    key={k}
                    type="button"
                    disabled={locked || !ok}
                    title={ok ? p.desc : 'Includes sections you cannot give'}
                    onClick={() => set({ permissions: keys.filter((x) => p.perms.includes(x)) })}
                    className={cx(
                      'rounded-full border px-3 py-1.5 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40',
                      activePreset === k ? 'border-[#2563EB] bg-[#2563EB] text-white' : 'border-[#CBD5E1] bg-white text-[#0F172A] hover:bg-[#F8FAFC]',
                    )}
                  >
                    {p.label}
                  </button>
                );
              })}
              <span
                className={cx(
                  'rounded-full border px-3 py-1.5 text-[13px] font-semibold',
                  activePreset === 'CUSTOM' ? 'border-[#5B3FD6] bg-[#F1EDFF] text-[#5B3FD6]' : 'border-dashed border-[#CBD5E1] text-[#94A3B8]',
                )}
              >
                Custom
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500">A preset only fills in the switches below — change any of them afterwards.</p>
          </div>

          <DealerAccess form={form} set={set} data={data} locked={locked} />

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-800">
                Sections ({form.permissions.length} of {keys.length})
              </span>
              {!locked && (
                <span className="flex gap-3 text-xs font-semibold">
                  <button type="button" className="text-[#1D4ED8] hover:underline" onClick={() => set({ permissions: keys.filter(can) })}>
                    Select all
                  </button>
                  <button type="button" className="text-[#526077] hover:underline" onClick={() => set({ permissions: [] })}>
                    Clear
                  </button>
                </span>
              )}
            </div>
            <div className="divide-y divide-[#EEF1F6] rounded-xl border border-[#E5E9F0]">
              {keys.map((k) => {
                const off = locked || !can(k);
                return (
                  <div key={k} className={cx('px-3.5 py-3', off && !form.permissions.includes(k) && 'opacity-60')}>
                    {off ? (
                      <div className="flex items-start gap-3">
                        <span className={cx('mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full', form.permissions.includes(k) ? 'bg-blue-300' : 'bg-slate-200')}>
                          <Lock className="mx-auto h-3 w-3 text-white" />
                        </span>
                        <span>
                          <span className="block text-sm font-medium text-slate-800">{perms[k].label}</span>
                          <span className="block text-xs text-slate-500">{locked ? perms[k].desc : 'You can only give sections you have yourself.'}</span>
                        </span>
                      </div>
                    ) : (
                      <Toggle
                        checked={form.permissions.includes(k)}
                        onChange={(v) => toggle(k, v)}
                        label={perms[k].label}
                        desc={perms[k].pages?.length ? `${perms[k].desc} Opens: ${perms[k].pages!.join(' · ')}` : perms[k].desc}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            {!form.permissions.length && <p className="mt-2 text-xs font-medium text-amber-700">With no sections switched on, this person can log in but sees only their own Password page.</p>}
          </div>
        </>
      )}
      {form.role === 'SUPER_ADMIN' && (
        <div className="flex items-start gap-2.5 rounded-[10px] border border-[#DBE7FE] bg-[#EFF6FF] px-3.5 py-3 text-[13px] text-[#1E3A8A]">
          <ShieldCheck className="mt-px h-4 w-4 shrink-0" />
          <span>Super Admins have every section and every dealership — including this team page — and cannot be restricted. Give this only to people who run the platform.</span>
        </div>
      )}
    </div>
  );
}

/** Dealership Access: every dealership, or only the ones picked (with search and select all) */
function DealerAccess({ form, set, data, locked }: { form: Form; set: (p: Partial<Form>) => void; data: TeamData; locked: boolean }) {
  const [q, setQ] = useState('');
  const list = data.dealerships.filter((d) => !q.trim() || `${d.name} ${d.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const picked = new Set(form.allowedTenantIds);
  const toggle = (id: string, on: boolean) =>
    set({ allowedTenantIds: on ? data.dealerships.map((d) => d.id).filter((x) => x === id || picked.has(x)) : form.allowedTenantIds.filter((x) => x !== id) });
  const options: { mode: 'ALL' | 'SELECTED'; title: string; desc: string; off: boolean }[] = [
    {
      mode: 'ALL',
      title: 'All dealerships',
      desc: data.canGrantAllDealerships ? 'Every dealership, including new ones — for platform-wide staff.' : 'Only staff with access to every dealership can give this.',
      off: locked || !data.canGrantAllDealerships,
    },
    { mode: 'SELECTED', title: 'Specific dealerships only', desc: 'Only the dealerships picked below; everything else is hidden and refused.', off: locked },
  ];
  return (
    <div>
      <div className="mb-2 text-sm font-semibold text-slate-800">Dealership access</div>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <button
            key={o.mode}
            type="button"
            disabled={o.off}
            onClick={() => set({ dealerAccessMode: o.mode })}
            className={cx(
              'rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
              form.dealerAccessMode === o.mode ? 'border-[#2563EB] bg-[#EFF6FF] ring-1 ring-[#2563EB]' : 'border-[#E5E9F0] hover:border-[#CBD5E1]',
            )}
          >
            <div className="text-sm font-semibold text-[#0F172A]">{o.title}</div>
            <div className="text-xs text-[#526077]">{o.desc}</div>
          </button>
        ))}
      </div>
      {form.dealerAccessMode === 'SELECTED' && (
        <div className="mt-2 overflow-hidden rounded-xl border border-[#E5E9F0]">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#EEF1F6] bg-[#F8FAFC] p-2">
            <div className={cx(FLD, 'min-h-9 flex-1')}>
              <span className="flex items-center pl-2.5 text-[#64748B]">
                <Search className="h-3.5 w-3.5" />
              </span>
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Find a dealership"
                aria-label="Find a dealership"
                className={cx(CTRL, 'text-[13px]')}
              />
            </div>
            {!locked && (
              <span className="flex gap-3 px-1 text-xs font-semibold">
                <button type="button" className="text-[#1D4ED8] hover:underline" onClick={() => set({ allowedTenantIds: data.dealerships.map((d) => d.id) })}>
                  Select all
                </button>
                <button type="button" className="text-[#526077] hover:underline" onClick={() => set({ allowedTenantIds: [] })}>
                  Clear
                </button>
              </span>
            )}
          </div>
          <div className="max-h-56 divide-y divide-[#EEF1F6] overflow-y-auto">
            {list.map((d) => (
              <label key={d.id} className={cx('flex items-center gap-3 px-3.5 py-2.5 text-sm', locked ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[#F8FAFC]')}>
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={picked.has(d.id)}
                  onChange={(e) => toggle(d.id, e.target.checked)}
                  className="h-4 w-4 rounded border-[#CBD5E1] accent-[#2563EB]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-[#0F172A]">{d.name}</span>
                  <span className="block text-[11.5px] text-[#7A8599]">{d.id}</span>
                </span>
                {d.status === 'SUSPENDED' && <span className="rounded-md bg-[#FEE2E2] px-1.5 py-0.5 text-[11px] font-semibold text-[#B91C1C]">Suspended</span>}
              </label>
            ))}
            {!list.length && <div className="px-3.5 py-4 text-center text-[13px] text-[#526077]">No dealership matches.</div>}
          </div>
          <div className="border-t border-[#EEF1F6] bg-[#F8FAFC] px-3.5 py-2 text-xs text-[#526077]">
            {form.allowedTenantIds.length} of {data.dealerships.length} selected
          </div>
        </div>
      )}
      {form.dealerAccessMode === 'SELECTED' && !form.allowedTenantIds.length && (
        <p className="mt-2 text-xs font-medium text-amber-700">Pick at least one dealership, or choose All dealerships.</p>
      )}
    </div>
  );
}
