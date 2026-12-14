'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Building2, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck } from 'lucide-react';

/**
 * The AGS sign-in screen, shared by the three portals:
 *  - 'dealer' — Dealership Portal (dealer.appalachiangrowthsolutions.com)
 *  - 'admin'  — Platform Admin (admin.appalachiangrowthsolutions.com)
 *  - 'hub'    — the portal router (appalachiangrowthsolutions.com): pick a portal, then sign in there
 * Left: the brand panel (brushed titanium, metal AGS badge, 3 features, the studio car photo). Right: the form.
 * On phones / tablets only the brand header shows, above the form.
 * The same two panels frame /signup and /setup (components/AuthCard.tsx → AuthLayout).
 *
 * Images: public/images/ags-logo.png (the emblem) and public/images/hero-car.png (the studio car, transparent
 * background, 1600 px wide). Without the car photo the panel simply shows no car.
 */

export type LoginVariant = 'dealer' | 'admin' | 'hub';

const COPY: Record<LoginVariant, { title: string; desc: string }> = {
  dealer: { title: 'Dealership Portal', desc: 'Sign in to manage your website, vehicles, and inquiries.' },
  admin: { title: 'Platform Admin', desc: 'Sign in to manage platform settings, dealers, and systems.' },
  hub: { title: 'AGS Portal', desc: 'Choose where you want to sign in.' },
};

/* the three feature icons, drawn here so they look exactly like the AGS reference: car + price tag, sync arrows,
   browser window + gear (the tag / gear sit on a disc in the icon box colour so they cut the outline cleanly) */
const ICON_BG = '#4A525C';
const svgProps = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

function CarTagIcon({ className }: { className?: string }) {
  return (
    <svg {...svgProps} className={className}>
      <path d="M4.5 11.5 6 7.9A2 2 0 0 1 7.9 6.6h6.6a2 2 0 0 1 1.9 1.3l1.2 3.6" />
      <path d="M3.8 11.5h14.6a1.6 1.6 0 0 1 1.6 1.6v2.6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1v-2.6a1.6 1.6 0 0 1 1.6-1.6Z" />
      <path d="M5 16.7v1.8M17.4 16.7v1.8" />
      <circle cx="5.9" cy="14" r="0.9" />
      <path d="M8.5 14h4.5" />
      <path d="m14.6 16.6 3.4-3.4h3.6v3.6l-3.4 3.4a1 1 0 0 1-1.4 0l-2.2-2.2a1 1 0 0 1 0-1.4Z" fill={ICON_BG} />
      <circle cx="19.6" cy="15.2" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function SyncIcon({ className }: { className?: string }) {
  return (
    <svg {...svgProps} className={className}>
      <path d="M19.5 10.5A7.6 7.6 0 0 0 6 6.6L4.5 8" />
      <path d="M4.5 4v4h4" />
      <path d="M4.5 13.5A7.6 7.6 0 0 0 18 17.4l1.5-1.4" />
      <path d="M19.5 20v-4h-4" />
    </svg>
  );
}

function BrowserGearIcon({ className }: { className?: string }) {
  return (
    <svg {...svgProps} className={className}>
      <rect x="2.5" y="3.5" width="17" height="14" rx="2" />
      <path d="M2.5 7.5h17" />
      <circle cx="5" cy="5.5" r="0.45" fill="currentColor" />
      <circle cx="6.9" cy="5.5" r="0.45" fill="currentColor" />
      <circle cx="8.8" cy="5.5" r="0.45" fill="currentColor" />
      <circle cx="17.5" cy="17" r="4.6" fill={ICON_BG} stroke="none" />
      <circle cx="17.5" cy="17" r="2.2" />
      <circle cx="17.5" cy="17" r="0.7" fill="currentColor" stroke="none" />
      <path d="M17.5 13.6v1.2M17.5 19.2v1.2M14.1 17h1.2M19.7 17h1.2M15.1 14.6l.85.85M19.05 18.55l.85.85M15.1 19.4l.85-.85M19.05 15.45l.85-.85" />
    </svg>
  );
}

const FEATURES = [
  { Icon: CarTagIcon, title: 'Real-Time Inventory & VIN Management', desc: 'Instant VIN decoding, pricing, and photo tracking' },
  { Icon: SyncIcon, title: 'Automated CarGurus & Marketplace Feeds', desc: 'One-click syndication to major auto marketplaces' },
  { Icon: BrowserGearIcon, title: 'Custom Dealership Websites & Lead CRM', desc: 'High-converting dealer sites and customer inquiries' },
];

type Props = {
  variant: LoginVariant;
  /** override the title / subtitle */
  title?: string;
  desc?: string;
  /** sign in; tenantId is set when the dealer picked one of several dealerships */
  onSubmit?: (login: string, password: string, tenantId?: string) => void | Promise<void>;
  busy?: boolean;
  error?: string;
  /** a login that belongs to several dealerships: pick one */
  choices?: { id: string; name: string }[];
  /** "Create your dealership account" (dealer portal only, when sign-up is open) */
  signupHref?: string | null;
  /** what "Forgot password?" tells the user */
  forgotNote?: string;
  /** hub: where each portal signs in */
  portals?: { dealerUrl: string; adminUrl: string };
};

export function LoginScreen({ variant, title, desc, onSubmit, busy, error, choices = [], signupHref, forgotNote, portals }: Props) {
  const copy = COPY[variant];
  // kept here so picking one of several dealerships signs in with what was typed
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  return (
    <AuthLayout>
      <header className="text-center">
        <h1 className="font-heading text-3xl font-extrabold tracking-tight text-zinc-900 sm:text-[2.1rem]">{title || copy.title}</h1>
        <p className="mt-2 text-[15px] text-slate-500">{desc || copy.desc}</p>
      </header>

      <div className="mt-9">
        {variant === 'hub' ? (
          <PortalChooser portals={portals} />
        ) : choices.length > 0 ? (
          <DealershipChoice choices={choices} busy={busy} error={error} onPick={(id) => onSubmit?.(login.trim(), password, id)} />
        ) : (
          <SignInForm login={login} setLogin={setLogin} password={password} setPassword={setPassword} onSubmit={onSubmit} busy={busy} error={error} forgotNote={forgotNote} />
        )}
      </div>

      {variant === 'dealer' && signupHref && (
        <p className="mt-8 text-center text-sm text-slate-600">
          New dealer?{' '}
          <Link href={signupHref} className="font-medium text-zinc-900 underline underline-offset-4 hover:text-zinc-700">
            Create your dealership account
          </Link>
        </p>
      )}
    </AuthLayout>
  );
}

/** the two panels: brand on the left, a centered column (max 420 px) on the right — sign-in, sign-up and setup */
export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen w-full grid-cols-1 grid-rows-[auto_1fr] overflow-hidden lg:h-dvh lg:min-h-0 lg:grid-cols-2 lg:grid-rows-1">
      <BrandPanel />
      <section className="flex justify-center bg-[#F4F5F7] px-6 py-10 sm:px-12 sm:py-12 lg:h-full lg:items-start lg:overflow-y-auto lg:px-16 lg:pb-10 lg:pt-[clamp(2rem,9vh,7rem)]">
        <div className="w-full max-w-[420px]">{children}</div>
      </section>
    </main>
  );
}

/* ───────────────── left: brand showcase ───────────────── */

function BrandPanel() {
  const [car, setCar] = useState(true);
  return (
    <aside className="relative isolate flex flex-col justify-between overflow-hidden bg-gradient-to-b from-[#232A34] via-[#38414A] to-[#252A30] px-6 py-8 text-white sm:px-10 lg:h-full lg:px-12 lg:pb-0 lg:pt-[clamp(1.5rem,6vh,3.5rem)] xl:px-16">
      {/* brushed-steel light (the AGS reference): a bright silver sheen at the top right, a soft one behind the car,
          and a faint diagonal band */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(55%_45%_at_100%_0%,rgba(141,150,159,0.95),rgba(111,120,129,0.45)_40%,rgba(56,65,74,0)_75%)]" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_40%_at_0%_100%,rgba(149,156,164,0.75),rgba(74,84,93,0.35)_45%,rgba(56,65,74,0)_75%)]" />
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(120deg,rgba(255,255,255,0)_35%,rgba(141,150,159,0.14)_50%,rgba(255,255,255,0)_65%)]" />
      {/* faint brushed-steel grain */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 opacity-[0.06]"
        style={{ backgroundImage: 'repeating-linear-gradient(0deg, rgba(255,255,255,0.5) 0px, rgba(255,255,255,0) 1px, rgba(255,255,255,0) 3px)' }}
      />

      <div className="flex shrink-0 items-center gap-4 lg:gap-[clamp(1rem,2.2vh,1.5rem)]">
        <MetalBadge />
        <div className="min-w-0">
          <div className="font-heading text-xl font-bold leading-tight text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)] sm:text-2xl lg:text-[clamp(1.6rem,4.4vh,2.6rem)]">Automotive Dealer Platform</div>
          <div className="mt-1.5 text-sm text-zinc-300 lg:text-[clamp(0.85rem,1.9vh,1rem)]">Powered by Appalachian Growth Solutions</div>
        </div>
      </div>

      <ul className="hidden shrink-0 space-y-[clamp(0.75rem,2.6vh,1.75rem)] py-[clamp(1.25rem,4.5vh,2.5rem)] lg:block">
        {FEATURES.map(({ Icon, title, desc }) => (
          <li key={title} className="flex items-center gap-5">
            <span
              className="flex h-[clamp(2.75rem,6.5vh,3.5rem)] w-[clamp(2.75rem,6.5vh,3.5rem)] shrink-0 items-center justify-center rounded-xl border border-white/20 text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_6px_14px_rgba(0,0,0,0.3)]"
              style={{ background: `linear-gradient(180deg, #5A626C 0%, ${ICON_BG} 55%, #3F464F 100%)` }}
            >
              <Icon className="h-[58%] w-[58%]" />
            </span>
            <span>
              <span className="block text-[clamp(0.95rem,2.2vh,1.125rem)] font-semibold leading-snug text-white">{title}</span>
              <span className="mt-0.5 block text-[clamp(0.8rem,1.85vh,0.94rem)] text-zinc-300">{desc}</span>
            </span>
          </li>
        ))}
      </ul>

      {/* the studio car photo (public/images/hero-car.png), the whole car, sitting at the bottom */}
      <div aria-hidden className="pointer-events-none hidden min-h-0 flex-1 items-end justify-center pb-[clamp(0.5rem,2vh,1.5rem)] lg:flex">
        {car ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src="/images/hero-car.png"
            alt=""
            onError={() => setCar(false)}
            className="h-auto max-h-full w-full max-w-[560px] object-contain object-bottom drop-shadow-[0_22px_22px_rgba(0,0,0,0.5)]"
          />
        ) : (
          <div className="h-6" />
        )}
      </div>
    </aside>
  );
}

/** the AGS brushed-metal emblem (public/images/ags-logo.png) */
function MetalBadge() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/images/ags-logo.png"
      alt="AGS"
      width={512}
      height={511}
      className="h-16 w-16 shrink-0 object-contain drop-shadow-[0_10px_18px_rgba(0,0,0,0.45)] sm:h-20 sm:w-20 lg:h-[clamp(4.5rem,15vh,9rem)] lg:w-[clamp(4.5rem,15vh,9rem)]"
    />
  );
}

/* ───────────────── right: the form ───────────────── */

const inputWrap =
  'flex h-12 items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 shadow-sm transition focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-900/10';
const labelCls = 'mb-2 block text-xs font-semibold uppercase tracking-[0.08em] text-slate-600';
const buttonCls =
  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#18181B] text-[15px] font-medium text-white shadow-sm transition hover:bg-[#27272A] focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/30 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-70';

function ErrorBox({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700">
      {error}
    </p>
  );
}

type FormState = { login: string; setLogin: (v: string) => void; password: string; setPassword: (v: string) => void };

function SignInForm({ login, setLogin, password, setPassword, onSubmit, busy, error, forgotNote }: FormState & Pick<Props, 'onSubmit' | 'busy' | 'error' | 'forgotNote'>) {
  const [show, setShow] = useState(false);
  const [help, setHelp] = useState(false);

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit?.(login.trim(), password);
      }}
    >
      <div>
        <label htmlFor="ags-login" className={labelCls}>
          Email or login
        </label>
        <div className={inputWrap}>
          <Mail className="h-5 w-5 shrink-0 text-slate-500" strokeWidth={1.7} aria-hidden />
          <input
            id="ags-login"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            autoFocus
            placeholder="Enter email or username"
            className="h-full w-full min-w-0 bg-transparent text-[15px] text-zinc-900 outline-none placeholder:text-slate-400"
          />
        </div>
      </div>

      <div>
        <label htmlFor="ags-password" className={labelCls}>
          Password
        </label>
        <div className={inputWrap}>
          <Lock className="h-5 w-5 shrink-0 text-slate-500" strokeWidth={1.7} aria-hidden />
          <input
            id="ags-password"
            type={show ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
            placeholder="••••••••••••"
            className="h-full w-full min-w-0 bg-transparent text-[15px] text-zinc-900 outline-none placeholder:tracking-widest placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? 'Hide password' : 'Show password'}
            aria-pressed={show}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-1 text-sm text-slate-600 hover:text-zinc-900"
          >
            {show ? <EyeOff className="h-5 w-5" strokeWidth={1.7} /> : <Eye className="h-5 w-5" strokeWidth={1.7} />}
            {show ? 'Hide' : 'Show'}
          </button>
        </div>
        <div className="mt-3 text-right">
          <button type="button" onClick={() => setHelp((h) => !h)} aria-expanded={help} className="text-sm text-slate-600 hover:text-zinc-900 hover:underline">
            Forgot password?
          </button>
        </div>
        {help && <p className="mt-2 rounded-lg bg-white px-3 py-2 text-sm text-slate-600 ring-1 ring-zinc-200">{forgotNote || 'Contact your administrator to reset your password.'}</p>}
      </div>

      <ErrorBox error={error} />

      <button type="submit" disabled={busy} className={buttonCls}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Log in
      </button>
    </form>
  );
}

function DealershipChoice({ choices, busy, error, onPick }: { choices: { id: string; name: string }[]; busy?: boolean; error?: string; onPick: (id: string) => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">This login belongs to several dealerships. Which one?</p>
      {choices.map((c) => (
        <button
          key={c.id}
          type="button"
          disabled={busy}
          onClick={() => onPick(c.id)}
          className="flex h-12 w-full items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 text-left text-[15px] font-medium text-zinc-900 shadow-sm transition hover:border-zinc-400 disabled:opacity-60"
        >
          <Building2 className="h-5 w-5 text-slate-500" strokeWidth={1.7} /> <span className="flex-1 truncate">{c.name}</span>
          <ArrowRight className="h-4 w-4 text-slate-400" />
        </button>
      ))}
      <ErrorBox error={error} />
    </div>
  );
}

function PortalChooser({ portals }: { portals?: { dealerUrl: string; adminUrl: string } }) {
  const items = [
    { href: `${portals?.dealerUrl || ''}/login`, Icon: Building2, title: 'Dealership Portal', desc: 'Your website, vehicles, and inquiries' },
    { href: `${portals?.adminUrl || ''}/login`, Icon: ShieldCheck, title: 'Platform Admin', desc: 'Platform settings, dealers, and systems' },
  ];
  return (
    <div className="space-y-3">
      {items.map(({ href, Icon, title, desc }) => (
        <a key={title} href={href} className="group flex items-center gap-4 rounded-xl border border-zinc-200 bg-white px-5 py-4 shadow-sm transition hover:border-zinc-400 hover:shadow">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#18181B] text-white">
            <Icon className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-zinc-900">{title}</span>
            <span className="block text-sm text-slate-500">{desc}</span>
          </span>
          <ArrowRight className="h-5 w-5 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-zinc-900" />
        </a>
      ))}
    </div>
  );
}
