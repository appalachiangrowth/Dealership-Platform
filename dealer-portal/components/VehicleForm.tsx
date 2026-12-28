'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, CheckCircle2, Copy, ExternalLink, FileText, Globe, Info, MoreHorizontal, Rss, Sparkles, Trash2 } from 'lucide-react';
import { api, siteUrl } from '@/lib/api';
import { MP_FIELDS, mpMissing } from '@/lib/marketplace';
import { autoDescription } from '@/lib/vehicle-description';
import { FacebookIcon } from '@/lib/facebook';
import { FbPostModal } from './fb/FbPostModal';
import { brandRun } from '@/lib/branding';
import { BODY_STYLES, DRIVETRAINS, VEHICLE_TYPE_OPTIONS, checkVin, normBodyStyle, normDrive, normVin, VinDup, checkStock, stockInUse, StockDup, STOCK_TAKEN_RE } from '@/lib/vin-check';
import { trimOptions } from '@/lib/trims';
import { useMobileFormFocus } from '@/lib/use-mobile-form';
import { PriceInput, rawPrice } from './PriceInput';
import { useToast } from './toast';
import { useTenant } from './DealerShell';
import { ImageUploader } from './ImageUploader';
import { useStudioBackground } from './StudioBackground';
import { Spin360Uploader } from './Spin360Uploader';
import { ChoiceSelect } from './ChoiceSelect';
import { Button, Modal, cx } from './ui';
import { vehicleName } from '@/lib/format';
import {
  VEHICLE_MAKES,
  VEHICLE_CONDITIONS,
  EXTERIOR_COLORS,
  INTERIOR_COLORS,
  CYLINDERS,
  INTERIOR_TYPES,
  TRANSMISSIONS,
  FUEL_TYPES,
  getModelsForMake,
} from '@/lib/vehicle-options';

const nameOf = (x: Record<string, any>) => vehicleName(x as { year?: number | null; make?: string; model?: string; trim?: string });

export type Vehicle = Record<string, any> & { id?: string; images: string[]; features: string[]; safetyFeatures: string[] };

/** A new vehicle starts like in the old portal. */
export const EMPTY_VEHICLE: Vehicle = {
  year: new Date().getFullYear() - 3, make: '', model: '', trim: '', vehicleType: 'Car', bodyStyle: 'Sedan', condition: 'Used', certified: false,
  price: '', processingFee: '', msrp: '', mileage: '', stockNumber: '', vin: '', exteriorColor: '', interiorColor: '', engine: '', horsepower: '',
  drivetrain: 'Front-Wheel Drive', transmission: '', fuelType: 'Gasoline', mpg: '', fuelTank: '', doors: '4', seats: '5', owners: '1', accidents: '0',
  dealLabel: '', description: '', features: [], safetyFeatures: [], images: [], status: 'PUBLISHED', featured: false,
  slug: '', title: '', metaTitle: '', metaDescription: '',
};

const TYPES = ['Car', 'Truck', 'SUV'];
const BODY = BODY_STYLES;
const FUEL = ['Gasoline', 'Diesel', 'Biodiesel', 'Hybrid', 'Electric'];
const STATUS_TXT: Record<string, string> = { PUBLISHED: 'For Sale', DRAFT: 'Draft', SOLD: 'Sold' };
const SERVER_ONLY = ['id', 'tenantId', 'createdAt', 'updatedAt', 'soldAt', 'legacyId', 'cargurus', 'spin360Status', 'spin360FrameCount', 'spin360Path', 'spin360Error', 'spin360UpdatedAt', 'walkVideoStatus', 'walkVideoPath', 'walkVideoPoster', 'walkVideoSeconds', 'walkVideoError'];

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const withOptions = (list: string[], cur: string) => (cur && !list.includes(cur) ? [cur, ...list] : list);

/* ───────────── look of the new design ───────────── */
const CARD = 'rounded-[14px] border border-[#E5E9F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]';
const BOX =
  'flex min-h-[40px] sm:min-h-[42px] items-stretch overflow-hidden rounded-lg border bg-white transition focus-within:border-[#2563EB] focus-within:shadow-[0_0_0_3px_rgba(37,99,235,0.18)]';
const CTRL = 'min-w-0 flex-1 border-0 bg-transparent px-2 text-sm text-[#0F172A] outline-none placeholder:text-[#7A8599] sm:px-3';
const BTN_S =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0F172A] transition hover:bg-[#F8FAFC] disabled:opacity-60';
const BTN_P =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-[18px] text-sm font-semibold text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-[#C7D2E3] disabled:text-[#334155]';

/** "What is this?" text shown when hovering the ⓘ next to a field */
const TIPS: Record<string, string> = {
  images: 'Add at least one photo. The first photo is the cover shown on your website, CarGurus and Facebook. Clear daylight shots of the front, sides, interior and dashboard work best.',
  year: 'The model year shown on the title or registration, as 4 digits (for example 2021).',
  make: 'The manufacturer of the vehicle, for example Toyota, Honda or Ford.',
  model: 'The model name, for example Corolla, Civic or F-150.',
  trim: 'The version of the model, for example LE, EX-L or XLT. It is usually badged on the back of the car or shown in the VIN report. Buyers often filter by trim.',
  vehicleType: 'The general category of vehicle. It decides which section of your website the vehicle is listed in.',
  bodyStyle: 'The shape of the vehicle: sedan, SUV, pickup, coupe and so on. Facebook Marketplace needs this to list the vehicle.',
  price: 'The selling price buyers see, in US dollars. It must be more than $0.',
  processingFee: 'Your documentation or processing fee for this vehicle. New vehicles start with the default fee from Business details; change it here for this vehicle only. It is never added to the price CarGurus shows. Leave empty if you do not charge one.',
  msrp: 'The manufacturer’s suggested retail price when the vehicle was new. Optional; shown to buyers as a comparison.',
  mileage: 'The current odometer reading, in miles. Facebook Marketplace needs more than 0.',
  vin: 'The 17-character Vehicle Identification Number. You will find it on the dashboard at the bottom of the windshield, or on the driver’s door frame. It never contains the letters I, O or Q.',
  stockNumber: 'Your own stock number for this vehicle, typed by you (it is never created automatically), so your team can find it quickly. Letters, numbers and - _ . / # only.',
  condition: 'Whether the vehicle is new or used. This controls which search filter it appears under.',
  certified: 'Choose Yes only if the vehicle has passed a manufacturer’s certified pre-owned inspection program.',
  dealLabel: 'A short highlight shown on the listing, such as “One owner” or “$1,500 below market”. Keep it under 30 characters.',
  exteriorColor: 'The main paint color, for example Black, White or Silver. Use the everyday name buyers would search for.',
  interiorColor: 'The main color of the seats and cabin, for example Black, Gray or Beige.',
  transmission: 'How the vehicle changes gear. Automatic and CVT need no clutch pedal; Manual has a clutch pedal and gear stick.',
  drivetrain: 'Which wheels the engine powers. All-wheel and four-wheel drive give better grip in snow and off-road.',
  fuelType: 'What the vehicle runs on.',
  engine: 'The engine size and layout, for example 2.0L 4-cylinder Turbo or 3.5L V6.',
  horsepower: 'The engine’s power output. You can find it in the owner’s manual or the manufacturer’s spec sheet.',
  cylinders: 'The number of engine cylinders, usually 3, 4, 6 or 8. Leave empty for electric vehicles.',
  interiorType: 'What the seats are made of.',
  mpg: 'Miles per gallon in city and highway driving, as listed by the EPA for this model.',
  fuelTank: 'How much fuel the tank holds, in US gallons.',
  doors: 'The number of passenger doors. Do not count the trunk or tailgate.',
  seats: 'How many people the vehicle can carry, including the driver.',
  owners: 'How many people have owned the vehicle before. Check the vehicle history report.',
  accidents: 'The number of accidents shown on the vehicle history report. Being honest here builds buyer trust.',
  description: 'The main text buyers read on your website, CarGurus and Facebook. It is written automatically from the details you enter; type in it to use your own words.',
  features: 'Options the vehicle has, one per line, for example Heated seats or Apple CarPlay. CarGurus shows them as “Installed options”.',
  safetyFeatures: 'Safety equipment, one per line, for example Blind-spot monitoring or Backup camera.',
  title: 'A custom headline for the listing on your website, for example “One-owner Toyota Camry SE”. Leave empty to use year, make, model and trim.',
  slug: 'The last part of this vehicle’s web address on your website. It is created automatically; change it only if you need to.',
  metaTitle: 'The title shown in Google results and in the browser tab. If you leave it empty, we create one from the vehicle details.',
  metaDescription: 'The short summary shown under the title in Google results. Aim for about 150 characters.',
};

/** what the website itself needs to publish (the server checks the same): [field, label] */
const WEB_REQ: [string, string][] = [
  ['images', 'At least one photo'],
  ['year', 'Year'],
  ['make', 'Make'],
  ['model', 'Model'],
  ['price', 'Price'],
  ['mileage', 'Mileage'],
];

/** the details needed to publish, in form order: [field, label, section] */
const REQ: [string, string, string][] = [
  ['images', 'At least one photo', 'Photos'],
  ['year', 'Year', 'Basics'],
  ['make', 'Make', 'Basics'],
  ['model', 'Model', 'Basics'],
  ['trim', 'Trim', 'Basics'],
  ['bodyStyle', 'Body style', 'Basics'],
  ['price', 'Price', 'Price & ID'],
  ['mileage', 'Mileage', 'Price & ID'],
  ['vin', 'VIN', 'Price & ID'],
  ['stockNumber', 'Stock number', 'Price & ID'],
  ['exteriorColor', 'Exterior color', 'Specs'],
  ['interiorColor', 'Interior color', 'Specs'],
  ['transmission', 'Transmission', 'Specs'],
  ['description', 'Description', 'Description'],
];

function Tip({ text, label }: { text?: string; label: string }) {
  if (!text) return null;
  return (
    <span className="group relative inline-flex">
      <button
        type="button"
        aria-label={`What is ${label}?`}
        className="inline-flex h-6 w-6 cursor-help items-center justify-center rounded-full text-[#64748B] outline-none hover:bg-[#EAF1FF] hover:text-[#1D4ED8] focus-visible:bg-[#EAF1FF] focus-visible:text-[#1D4ED8]"
      >
        <Info className="h-[15px] w-[15px]" strokeWidth={2} />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-[calc(100%+8px)] left-[-10px] z-30 hidden w-[260px] rounded-lg bg-[#0F172A] px-3 py-2.5 text-[12.5px] font-normal normal-case leading-normal tracking-normal text-[#F1F5F9] shadow-[0_8px_24px_rgba(15,23,42,0.25)] group-focus-within:block group-hover:block"
      >
        {text}
        <span className="absolute left-4 top-full border-[6px] border-transparent border-t-[#0F172A]" />
      </span>
    </span>
  );
}

/** a numbered card of the form with its "2 of 4 required" chip; some can be hidden */
/** the fields kept under "More Options" in Specifications (closed by default), incl. Online Search & Web Address */
const MORE_KEYS = ['horsepower', 'interiorType', 'mpg', 'fuelTank', 'doors', 'seats', 'owners', 'accidents', 'features', 'metaTitle', 'slug', 'title', 'metaDescription'];

/**
 * A "More options" toggle that spans the whole field grid and smoothly opens / closes the fields under it.
 * The fields stay in the page while closed (their values are kept and saved; links to a field can still find it).
 */
/**
 * Animated outlines (same look as the VIN / Photos / Ready to Publish? cards of Add Vehicle, used here on every
 * section card + the checklist card): the gradient border is drawn as the border-box background, so boxes keep overflow:hidden. A field with a problem stays unmistakably red (crimson
 * outline that pulses), never blue. Scoped under .vf so it wins over the Tailwind border / background utilities.
 */
const VF_CSS = `
@property --aq-ang{syntax:'<angle>';inherits:false;initial-value:0deg}
@keyframes aq-ring{to{--aq-ang:360deg}}
@keyframes vf-halo{0%,100%{box-shadow:0 1px 2px rgba(15,23,42,.05),0 0 0 0 rgba(37,99,235,0)}50%{box-shadow:0 1px 2px rgba(15,23,42,.05),0 0 18px 1px rgba(37,99,235,.16)}}
@keyframes vf-redpulse{0%,100%{box-shadow:0 0 0 0 rgba(220,38,38,0)}50%{box-shadow:0 0 0 3px rgba(220,38,38,.20)}}
.vf .vf-glow{border:1.5px solid transparent;background:linear-gradient(#fff,#fff) padding-box,conic-gradient(from var(--aq-ang),#2563EB,#60A5FA 25%,#A5B4FC 40%,#22C55E 55%,#60A5FA 75%,#2563EB) border-box;animation:aq-ring 6s linear infinite,vf-halo 4.5s ease-in-out infinite}
.vf .vf-fld{border-color:transparent;background:linear-gradient(#fff,#fff) padding-box,conic-gradient(from var(--aq-ang),#CBD5E1,#93C5FD 30%,#CBD5E1 55%,#BFDBFE 80%,#CBD5E1) border-box;animation:aq-ring 9s linear infinite}
.vf .vf-fld:focus-within{border-color:transparent;background:linear-gradient(#fff,#fff) padding-box,conic-gradient(from var(--aq-ang),#2563EB,#60A5FA 50%,#2563EB) border-box}
.vf .vf-fld.vf-err,.vf .vf-fld.vf-err:focus-within{border-color:transparent;background:linear-gradient(#FFFBFB,#FFFBFB) padding-box,conic-gradient(from var(--aq-ang),#DC2626,#F87171 30%,#B91C1C 55%,#EF4444 80%,#DC2626) border-box;animation:aq-ring 4s linear infinite,vf-redpulse 1.8s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.vf .vf-glow,.vf .vf-fld,.vf .vf-fld.vf-err{animation:none}.vf .vf-fld.vf-err{box-shadow:0 0 0 2px rgba(220,38,38,.2)}}
/* the photo drop area (ImageUploader): the same traveling dashed border + light sweep as Add Vehicle's photo box */
.vf .vf-drop{border-color:transparent;background-color:#F8FAFC;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cstyle%3Erect{animation:m 2.4s linear infinite}@keyframes m{to{stroke-dashoffset:-36}}@media (prefers-reduced-motion:reduce){rect{animation:none}}%3C/style%3E%3Crect width='100%25' height='100%25' fill='none' rx='12' ry='12' stroke='%2393C5FD' stroke-width='3' stroke-dasharray='10 8' stroke-linecap='round'/%3E%3C/svg%3E"),linear-gradient(110deg,rgba(239,246,255,0) 30%,rgba(219,234,254,.55) 50%,rgba(239,246,255,0) 70%);background-size:100% 100%,250% 100%;background-repeat:no-repeat;animation:aq-sheen 5s ease-in-out infinite}
.vf .vf-drop.vf-over{background-color:#EFF6FF;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cstyle%3Erect{animation:m 0.9s linear infinite}@keyframes m{to{stroke-dashoffset:-36}}@media (prefers-reduced-motion:reduce){rect{animation:none}}%3C/style%3E%3Crect width='100%25' height='100%25' fill='none' rx='12' ry='12' stroke='%232563EB' stroke-width='3' stroke-dasharray='10 8' stroke-linecap='round'/%3E%3C/svg%3E")}
@keyframes aq-sheen{0%{background-position:0 0,120% 0}60%,100%{background-position:0 0,-20% 0}}
@media (prefers-reduced-motion:reduce){.vf .vf-drop{animation:none}}
`;

function MoreOptions({ open, onToggle, filledCount, needed, children }: { open: boolean; onToggle: () => void; filledCount: number; needed: number; children: React.ReactNode }) {
  return (
    <div className="col-span-full flex flex-col">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="more-options"
        className="inline-flex min-h-10 items-center gap-2 self-start rounded-lg border border-[#BFD3FE] bg-[#EFF6FF] px-3.5 text-sm font-semibold text-[#1D4ED8] transition hover:bg-[#DBEAFE] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
      >
        {open ? 'Fewer Options' : 'More Options'}
        <ChevronDown className={cx('h-4 w-4 transition-transform duration-300', open && 'rotate-180')} />
        {!open && filledCount > 0 && <span className="text-xs font-medium text-[#526077]">({filledCount} filled)</span>}
        {needed > 0 && <span className="rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-semibold text-[#92400E]">{needed} required</span>}
      </button>
      <div
        id="more-options"
        className={cx('grid transition-[grid-template-rows,opacity] duration-300 ease-out', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}
        style={{ visibility: open ? 'visible' : 'hidden', transition: open ? undefined : 'grid-template-rows 300ms ease-out, opacity 300ms ease-out, visibility 0s linear 300ms' }}
        aria-hidden={!open}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="pt-4">{children}</div>
        </div>
      </div>
    </div>
  );
}

function Sec({
  id, num, title, desc, chip, collapsible, startOpen = true, forceOpen, children,
}: {
  id: string; num: number; title: React.ReactNode; desc?: string; chip: { text: string; tone: 'ok' | 'todo' | 'opt' }; collapsible?: boolean; startOpen?: boolean; forceOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  const shown = !collapsible || open;
  return (
    <section id={id} className={cx(CARD, 'vf-glow scroll-mt-20 md:scroll-mt-28')}>
      <div className={cx('flex flex-wrap items-center gap-3 px-5 py-4', shown && 'border-b border-[#E5E9F0]')}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EAF1FF] text-[13px] font-bold text-[#1D4ED8]">{num}</span>
        <div className="flex min-w-[200px] flex-1 flex-col">
          <h2 className="m-0 flex items-center gap-1 text-base font-bold text-[#0F172A]">{title}</h2>
          {desc ? <span className="text-[13px] text-[#526077]">{desc}</span> : null}
        </div>
        <span
          className={cx(
            'whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold',
            chip.tone === 'ok' ? 'bg-[#E8F7EE] text-[#15803D]' : chip.tone === 'todo' ? 'bg-[#FEF3C7] text-[#92400E]' : 'bg-[#F1F5F9] text-[#526077]',
          )}
        >
          {chip.text}
        </span>
        {collapsible && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={cx(BTN_S, 'min-h-9 px-3')}>
            {open ? 'Hide' : 'Show'}
            <ChevronDown className={cx('h-4 w-4 transition', open && 'rotate-180')} />
          </button>
        )}
      </div>
      {/* kept in the page when hidden, so "Still needed" links can find and open the field */}
      <div className={cx('p-3.5 sm:p-5', !shown && 'hidden')}>{children}</div>
    </section>
  );
}

export function VehicleForm({ initial, focusField }: { initial: Vehicle; focusField?: string }) {
  const isNew = !initial.id;
  // older values show (and save) in today's form: "Pickup Truck" → Truck, FWD / 2WD / 4x4 → Front-Wheel Drive …
  const [v, setV] = useState<Vehicle>(() => ({ ...initial, bodyStyle: normBodyStyle(initial.bodyStyle), drivetrain: normDrive(initial.drivetrain) }));
  const [featText, setFeatText] = useState((initial.features || []).join('\n'));
  const [safeText, setSafeText] = useState((initial.safetyFeatures || []).join('\n'));
  // the description writes itself from the details while the dealer has not typed in it (empty description)
  const [descAuto, setDescAuto] = useState(!String(initial.description || '').trim());
  const [saving, setSaving] = useState('');
  const [dirty, setDirty] = useState(false);
  const [del, setDel] = useState(false);
  const [all, setAll] = useState<Vehicle[]>([]);
  const [cgOn, setCgOn] = useState(false);
  const [hot, setHot] = useState('');

  // Where it goes besides the website — CarGurus / Facebook. Both optional: both off = website only.
  // A saved vehicle keeps its own choice; a new one starts from the dealership's channels (Business details).
  const savedChoice = typeof initial.syndicateCargurus === 'boolean' || typeof initial.syndicateFacebook === 'boolean';
  const [platforms, setPlatforms] = useState<('cargurus' | 'marketplace')[]>(
    savedChoice
      ? ([initial.syndicateCargurus !== false && 'cargurus', initial.syndicateFacebook !== false && 'marketplace'].filter(Boolean) as ('cargurus' | 'marketplace')[])
      : ['cargurus', 'marketplace'],
  );
  // after "Publish vehicle": the Facebook popup for the saved vehicle (closing it goes back to Inventory)
  const [fbVehicle, setFbVehicle] = useState<Vehicle | null>(null);
  const router = useRouter();
  const toast = useToast();
  const { tenant } = useTenant();
  const formRef = useRef<HTMLFormElement>(null);
  const status0: string = initial.status || 'PUBLISHED';
  // phones: while a field is typed in, the sticky header scrolls away and the field is centred above the keyboard
  const typing = useMobileFormFocus(formRef);
  // phones: Delete / Duplicate / Save as draft / status live in the ••• menu of the slim header
  const [more, setMore] = useState(false);
  // "More options" in Specifications: closed by default; opens by itself when a link (Still needed, CarGurus "Fix") points into it
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (hot && MORE_KEYS.includes(hot)) setMoreOpen(true);
  }, [hot]);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const away = (e: MouseEvent | TouchEvent) => moreRef.current && !moreRef.current.contains(e.target as Node) && setMore(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('touchstart', away);
      document.removeEventListener('keydown', esc);
    };
  }, [more]);

  const set = (k: string, val: unknown) => {
    setDirty(true);
    setV((x) => ({ ...x, [k]: val }));
  };

  // "Studio Background" on the cover photo (one dealership only, null for everyone else). A photo the server has on this
  // vehicle is swapped there too; one added just now is swapped in the form and saved with it
  const [savedPhotos, setSavedPhotos] = useState<string[]>(initial.id ? initial.images || [] : []);
  const swapPhoto = (from: string, to: string) => setV((x) => ({ ...x, images: x.images.map((u) => (u === from ? to : u)) }));
  const photosNow = useRef<string[]>([]);
  photosNow.current = v.images || [];
  const background = useStudioBackground({
    vehicleId: savedPhotos.includes(v.images?.[0]) ? initial.id : undefined,
    cover: v.images?.[0],
    hasPhotos: (v.images || []).length > 0,
    disabled: !!saving,
    onApplied: (from, to, saved) => {
      if (!photosNow.current.includes(from)) return false;
      if (saved) setSavedPhotos((s) => [...s, to]);
      else setDirty(true);
      swapPhoto(from, to);
      return true;
    },
    onRestore: (from, to) => {
      setDirty(true);
      swapPhoto(from, to);
    },
  });

  // Business details: the default processing fee (pre-filled in a NEW vehicle) and the dealership for the description
  const [dealerInfo, setDealerInfo] = useState<{ name?: string; city?: string; state?: string; phone?: string; fee?: number | null }>({});
  useEffect(() => {
    api('/dealer/vehicles/defaults')
      .then((r: { processingFee?: number | null; dealer?: { name?: string; city?: string; state?: string; phone?: string } }) => {
        const fee = Number(r?.processingFee) || 0;
        setDealerInfo({ ...(r?.dealer || {}), fee: fee || null });
        if (isNew && fee > 0 && !String(initial.processingFee ?? '').trim())
          setV((x) => (String(x.processingFee ?? '').trim() ? x : { ...x, processingFee: String(fee) }));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!descAuto) return;
    const t = autoDescription(v, lines(featText), lines(safeText), { name: dealerInfo.name || tenant?.name, fee: dealerInfo.fee });
    if (t !== (v.description || '')) setV((x) => ({ ...x, description: t }));
  }, [descAuto, v, featText, safeText, dealerInfo, tenant?.name]);

  // the rest of the inventory: "already in your inventory" warning + duplicate VIN / stock checks
  useEffect(() => {
    api('/dealer/vehicles?pageSize=500')
      .then((r) => {
        setAll(r.items);
        setCgOn(!!r.cargurusOn);
      })
      .catch(() => {});
  }, []);

  // Load destination platforms configured in Business details (new vehicles only: a saved vehicle keeps its choice)
  useEffect(() => {
    if (savedChoice) return;
    api('/dealer/settings')
      .then((r) => {
        const op = r?.settings?.feedOperation;
        if (op && typeof op === 'string') {
          const list = op.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) as ('cargurus' | 'marketplace')[];
          // "website" (both switched off in Business details) = website only
          setPlatforms(list.filter((p) => p === 'cargurus' || p === 'marketplace'));
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);


  // duplicate VIN (in the inventory or already sold): checked by the API while typing; saving is blocked
  const [vinDup, setVinDup] = useState<VinDup | null>(null);
  useEffect(() => {
    const vin = normVin(v.vin);
    // a saved vehicle keeping its own VIN is not checked again (the API does the same)
    if (vin.length !== 17 || (!isNew && vin === normVin(initial.vin))) {
      setVinDup(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => void checkVin(vin, v.id).then((r) => live && setVinDup(r)), 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [v.vin, v.id, isNew, initial.vin]);

  /** another published vehicle already has this stock number (trimmed, case-insensitive): publishing is blocked */
  const stockNow = String(v.stockNumber || '').trim();
  const [stockSrv, setStockSrv] = useState<StockDup | null>(null);
  useEffect(() => {
    if (!stockNow) {
      setStockSrv(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => void checkStock(stockNow, v.id).then((r) => live && setStockSrv(r)), 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [stockNow, v.id]);
  const stockDup = useMemo<StockDup | null>(() => {
    const s = stockNow.toLowerCase();
    if (!s) return null;
    const a = all.find((x) => x.id !== v.id && x.status === 'PUBLISHED' && String(x.stockNumber || '').trim().toLowerCase() === s);
    if (a) return { message: stockInUse(stockNow, a), vehicle: { id: a.id as string, name: nameOf(a), status: a.status } };
    return stockSrv;
  }, [all, v.id, stockNow, stockSrv]);

  /** Scroll to a field and highlight it (CarGurus checklist, "Fix" links). */
  const goField = useCallback((name: string) => {
    const box = formRef.current?.querySelector<HTMLElement>(`[data-f="${name}"]`);
    if (!box) return;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHot(name);
    // a hidden section opens itself on setHot: scroll again once it is shown
    setTimeout(() => box.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    // …and once more after "More options" has finished opening (300 ms)
    if (MORE_KEYS.includes(name)) setTimeout(() => box.scrollIntoView({ behavior: 'smooth', block: 'center' }), 360);
    setTimeout(() => setHot(''), 2600);
    const el = box.querySelector<HTMLElement>('input:not([type=hidden]),textarea,select,button.cs-trig');
    if (el && name !== 'images') setTimeout(() => el.focus({ preventScroll: true }), 250);
  }, []);

  useEffect(() => {
    if (focusField) setTimeout(() => goField(focusField), 350);
  }, [focusField, goField]);

  function bodyFor(status: string) {
    const b: Record<string, unknown> = {
      ...v,
      status,
      features: lines(featText),
      safetyFeatures: lines(safeText),
      vin: String(v.vin || '').toUpperCase().trim(),
      // the price box shows 35,000; the API gets 35000
      price: rawPrice(v.price),
      // CarGurus is decided for the whole inventory in Business details (no per-vehicle switch)
      syndicateCargurus: true,
      syndicateFacebook: platforms.includes('marketplace'),
    };
    for (const k of SERVER_ONLY) delete b[k];
    if (!String(b.slug || '').trim() || b.slug === initial.slug) delete b.slug;
    return b;
  }

  async function save(status: string, msg: string) {
    // only something to recognise the vehicle by; photos and every other detail can be added later
    // (CarGurus never blocks a save: with CarGurus on in Business details every vehicle is sent as it is)
    if (!String(v.make || '').trim() && !String(v.model || '').trim() && !String(v.vin || '').trim()) {
      toast.error('Enter at least a make, model or VIN.');
      goField('make');
      return;
    }
    if (vinDup) {
      toast.error(vinDup.message);
      goField('vin');
      return;
    }
    if (status === 'PUBLISHED' && !canPublish) {
      // Facebook Marketplace checks (unchanged)
      toast.error(`Please complete the required details: Marketplace: ${mpMiss.size} required field(s) missing`);
      const firstMiss = Array.from(mpMiss)[0];
      const f = MP_FIELDS.find(([, l]) => l === firstMiss)?.[0];
      if (f) goField(f);
      return;
    }
    // a published vehicle needs a stock number of its own (drafts may share one)
    if (status === 'PUBLISHED' && stockNow) {
      const taken = stockDup || (await checkStock(stockNow, v.id));
      if (taken) {
        setStockSrv(taken);
        toast.error(taken.message);
        goField('stockNumber');
        return;
      }
    }
    setSaving(status);
    try {
      const body = bodyFor(status);
      const out = isNew ? await api('/dealer/vehicles', { body }) : await api(`/dealer/vehicles/${v.id}`, { method: 'PATCH', body });
      setDirty(false);
      toast.ok(msg);
      void brandRun(); // the main photo gets the dealer's branding bands (when photo branding is on)
      // just published (new, or was a draft / sold) with Facebook on: offer to post it on Facebook straight away
      if (status === 'PUBLISHED' && mpSelected && (isNew || status0 !== 'PUBLISHED')) {
        setFbVehicle({ ...v, ...body, ...(out && typeof out === 'object' && out.id ? out : { id: v.id }) } as Vehicle);
        return;
      }
      router.push('/dealer/inventory');
    } catch (e) {
      const m = (e as Error).message;
      if (STOCK_TAKEN_RE.test(m)) {
        setStockSrv({ message: m, vehicle: { id: '', name: '', status: 'PUBLISHED' } });
        goField('stockNumber');
      }
      toast.error(m);
    } finally {
      setSaving('');
    }
  }

  async function duplicate() {
    if (dirty && !window.confirm('Duplicate without saving your changes to this vehicle?')) return;
    setSaving('dup');
    try {
      const b = bodyFor('DRAFT');
      b.vin = '';
      b.stockNumber = '';
      b.featured = false;
      delete b.slug;
      const out = await api('/dealer/vehicles', { body: b });
      toast.ok('Copy saved as a draft');
      router.push(`/dealer/inventory/${out.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving('');
    }
  }

  // Dynamic models for current make
  const availableModels = useMemo(() => {
    return getModelsForMake(v.make || '');
  }, [v.make]);
  // Facebook Marketplace: the 9 fields a listing needs (lib/marketplace)
  const mpMiss = useMemo(() => new Set(mpMissing({ ...v, images: v.images })), [v]);
  const mpOk = mpMiss.size === 0;

  // CarGurus: on / off for the whole inventory in Business details — never a requirement for saving
  const cgSelected = cgOn;
  const mpSelected = platforms.includes('marketplace');

  // Only Facebook Marketplace has required fields (its checks are unchanged). The website and CarGurus take
  // a vehicle with missing details or photos; CarGurus gets empty columns for what is missing.
  const isReq = (k: string) => {
    if (mpSelected) {
      return (
        k === 'year' || k === 'make' || k === 'model' || k === 'price' ||
        k === 'images' || k === 'mileage' || k === 'bodyStyle' ||
        k === 'exteriorColor' || k === 'interiorColor'
      );
    }
    return false;
  };

  // Validation checks for publishing/adding
  const missingReqFields = useMemo(() => {
    const miss: string[] = [];
    if (mpSelected && !mpOk) {
      miss.push('Marketplace requirements');
    }
    return miss;
  }, [mpSelected, mpOk]);

  // only the Facebook Marketplace checks can hold back publishing
  const canPublish = missingReqFields.length === 0;


  /* ───────────── what is still needed (one list for CarGurus + Marketplace) ───────────── */
  const mpMissKeys = useMemo(() => new Set(MP_FIELDS.filter(([, l]) => mpMiss.has(l)).map(([k]) => k)), [mpMiss]);
  const problem = (k: string): string => {
    if (!isReq(k)) return '';
    if (mpSelected && mpMissKeys.has(k)) {
      return k === 'mileage' && String(v.mileage ?? '').trim() !== '' ? 'Facebook Marketplace needs a mileage of more than 0.' : 'Needed for Facebook Marketplace.';
    }
    return '';
  };
  const filled = (k: string) => (k === 'images' ? (v.images || []).length > 0 : String(v[k] ?? '').trim() !== '');
  const reqList = REQ.filter(([k]) => isReq(k));
  const stillNeeded = reqList.filter(([k]) => problem(k));
  const doneCount = reqList.length - stillNeeded.length;
  const reqTotal = reqList.length;
  const left = stillNeeded.length;
  const pct = reqTotal ? Math.round((doneCount / reqTotal) * 100) : 100;
  const chipFor = (sec: string): { text: string; tone: 'ok' | 'todo' | 'opt' } => {
    const r = reqList.filter((x) => x[2] === sec);
    if (!r.length) return { text: 'Optional', tone: 'opt' };
    const d = r.filter(([k]) => !problem(k)).length;
    return d === r.length ? { text: '✓ Complete', tone: 'ok' } : { text: `${r.length - d} Required`, tone: 'todo' };
  };
  const photoN = (v.images || []).length;
  // both can be off: the vehicle is then published on the website only
  const togglePlatform = (p: 'cargurus' | 'marketplace') => {
    setDirty(true);
    setPlatforms((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  };
  const channels = ['your website', ...(cgSelected ? ['CarGurus'] : []), ...(mpSelected ? ['Facebook'] : [])];

  /* ───────────── field building blocks ───────────── */
  const dupNote = (k: string) =>
    k === 'vin' && vinDup ? (
      <span className="text-xs font-semibold text-[#B91C1C]" role="alert">
        {vinDup.message} <b>{vinDup.vehicle.name}</b> ·{' '}
        <Link className="underline" href={`/dealer/inventory/${vinDup.vehicle.id}`}>
          Open it
        </Link>
      </span>
    ) : k === 'stockNumber' && stockDup && (
      <span className="text-xs font-semibold text-[#B91C1C]" role="alert">
        {stockDup.message}
        {stockDup.vehicle.id && (
          <>
            {' '}
            <Link className="underline" href={`/dealer/inventory/${stockDup.vehicle.id}`}>
              Open it
            </Link>
          </>
        )}
      </span>
    );

  /** one field: label (+ * when needed to publish, ⓘ help, VIN counter), the control, the problem / duplicate note */
  const field = (
    k: string,
    label: string,
    control: React.ReactNode,
    o: { wide?: boolean; full?: boolean; prefix?: string; suffix?: string; counter?: React.ReactNode; raw?: boolean; after?: React.ReactNode } = {},
  ) => {
    const err = filled(k) ? problem(k) : '';
    return (
      <div key={k} data-f={k} className={cx('flex min-w-0 scroll-mt-20 flex-col gap-1 sm:gap-1.5 md:scroll-mt-28', o.full ? 'col-span-full' : o.wide && 'sm:col-span-2')}>
        <div className="flex min-h-6 items-center gap-0.5">
          <label htmlFor={`in-${k}`} className="min-w-0 truncate text-xs font-semibold text-[#1E293B] sm:text-[13px]">
            {label}
          </label>
          {isReq(k) && (
            <>
              <span aria-hidden="true" className="ml-0.5 font-bold text-[#B91C1C]">
                *
              </span>
              <span className="sr-only">(required)</span>
            </>
          )}
          <Tip text={TIPS[k]} label={label} />
          {o.counter && <span className="ml-auto">{o.counter}</span>}
        </div>
        {o.raw ? (
          control
        ) : (
          <div className={cx(BOX, 'vf-fld', err ? 'vf-err border-[#DC2626]' : 'border-[#CBD5E1]', hot === k && 'ring-2 ring-amber-400 ring-offset-2')}>
            {o.prefix && <span className="flex items-center pl-2 font-medium text-[#526077] sm:pl-3">{o.prefix}</span>}
            {control}
            {o.suffix && <span className="flex items-center pr-2 font-medium text-[#526077] sm:pr-3">{o.suffix}</span>}
          </div>
        )}
        {err && <span className="text-xs font-medium text-[#B91C1C]">{err}</span>}
        {dupNote(k)}
        {o.after}
      </div>
    );
  };
  const inp = (k: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input id={`in-${k}`} name={k} value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} className={CTRL} {...props} />
  );
  const sel = (k: string, opts: string[], placeholder: string) => (
    <ChoiceSelect id={`in-${k}`} name={k} value={String(v[k] ?? '')} options={withOptions(opts, v[k])} placeholder={placeholder} onChange={(x) => set(k, x)} className={CTRL} />
  );
  /** type or pick from a long list */
  const dl = (k: string, listId: string, opts: string[], props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <>
      <input id={`in-${k}`} name={k} list={listId} value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} className={CTRL} {...props} />
      <datalist id={listId}>
        {opts.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
    </>
  );
  const area = (value: string, onChange: (t: string) => void, props: React.TextareaHTMLAttributes<HTMLTextAreaElement> = {}) => (
    <textarea value={value} onChange={(e) => onChange(e.target.value)} className={cx(CTRL, 'min-h-[120px] resize-y py-2.5 leading-normal')} {...props} />
  );
  // one field per row on phones (labels and values never clip); more columns as the screen grows
  const GRID = 'grid grid-cols-1 gap-y-3.5 sm:gap-x-4 sm:gap-y-[18px] sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]';
  const vinLen = String(v.vin || '').trim().length;

  const publishLabel = !isNew && status0 === 'PUBLISHED' ? 'Save changes' : 'Publish vehicle';
  const doPublish = () => save('PUBLISHED', !isNew && status0 === 'PUBLISHED' ? 'Vehicle saved' : 'Published - live on your website');
  const doDraft = () => (status0 === 'SOLD' && !isNew ? save('SOLD', 'Saved') : save('DRAFT', 'Saved as draft - hidden from your website'));

  return (
    <form ref={formRef} onSubmit={(e) => e.preventDefault()} className="vf pb-12" autoComplete="off">
      <style dangerouslySetInnerHTML={{ __html: VF_CSS }} />
      {/* ===== page header =====
          phones (< 768 px): one slim sticky bar — back, title, Save and a ••• menu with the other actions; it scrolls
          away while a field is typed in so the field keeps the space above the keyboard.
          tablets / desktops: the full header. */}
      <header
        className={cx(
          'sticky top-0 z-20 -mx-4 -mt-6 mb-4 border-b border-[#E5E9F0] bg-white px-3 sm:-mx-7 sm:-mt-7 sm:px-7 md:mb-6',
          typing && 'max-md:static',
        )}
      >
        <div className="relative flex h-[54px] items-center gap-1.5 md:hidden" ref={moreRef}>
          <Link href="/dealer/inventory" aria-label="Back to inventory" className="-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[#1D4ED8] hover:bg-[#F1F5F9]">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[15px] font-bold text-[#0F172A]">{isNew ? 'Add a vehicle' : nameOf(initial) || 'Untitled vehicle'}</div>
            <div className={cx('truncate text-[11px] font-semibold', left === 0 ? 'text-[#15803D]' : 'text-[#526077]')}>
              {!isNew && <>{STATUS_TXT[status0]} · </>}
              {left === 0 ? '✓ Ready' : `${left} required left`}
            </div>
          </div>
          <button
            type="button"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 text-sm font-semibold text-white transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-[#C7D2E3] disabled:text-[#334155]"
            disabled={!canPublish || !!saving || !!stockDup}
            onClick={doPublish}
            title={stockDup ? stockDup.message : !canPublish ? 'Fill in every detail marked * first' : publishLabel}
          >
            {saving === 'PUBLISHED' ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <Check className="h-4 w-4" />}
            {!isNew && status0 === 'PUBLISHED' ? 'Save' : 'Publish'}
          </button>
          <button
            type="button"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={more}
            onClick={() => setMore(!more)}
            className={cx(
              'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#2563EB] text-[#1D4ED8] transition hover:bg-[#DBEAFE]',
              more ? 'bg-[#DBEAFE]' : 'bg-[#EFF6FF]',
            )}
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
          {more && (
            <div role="menu" className="absolute right-0 top-[50px] z-30 w-60 overflow-hidden rounded-xl border border-[#E5E9F0] bg-white py-1 text-sm shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
              <div className="border-b border-[#EEF1F6] px-3.5 py-2 text-xs text-[#526077]">
                {isNew ? 'New vehicle' : <>Status: <b className="text-[#0F172A]">{STATUS_TXT[status0]}</b></>}
                <div className={cx('mt-0.5 font-semibold', left === 0 ? 'text-[#15803D]' : 'text-[#526077]')}>
                  {left === 0 ? '✓ All required fields are complete.' : `${left} Field${left === 1 ? '' : 's'} remaining`}
                </div>
              </div>
              {!isNew && status0 === 'PUBLISHED' && tenant && (
                <a
                  role="menuitem"
                  className="flex items-center gap-2.5 px-3.5 py-2.5 text-[#0F172A] hover:bg-[#F8FAFC]"
                  href={siteUrl(tenant, `index.html#/vehicle/${encodeURIComponent(initial.legacyId || initial.id)}`)}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setMore(false)}
                >
                  <ExternalLink className="h-4 w-4 text-[#64748B]" /> View on website
                </a>
              )}
              <button role="menuitem" type="button" disabled={!!saving} onClick={() => (setMore(false), doDraft())} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50">
                <FileText className="h-4 w-4 text-[#64748B]" /> {!isNew && status0 === 'SOLD' ? 'Keep as sold' : 'Save as draft'}
              </button>
              {!isNew && (
                <>
                  <button role="menuitem" type="button" disabled={!!saving} onClick={() => (setMore(false), void duplicate())} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50">
                    <Copy className="h-4 w-4 text-[#64748B]" /> Duplicate
                  </button>
                  <button role="menuitem" type="button" onClick={() => (setMore(false), setDel(true))} className="flex w-full items-center gap-2.5 border-t border-[#EEF1F6] px-3.5 py-2.5 text-left font-semibold text-[#B91C1C] hover:bg-red-50">
                    <Trash2 className="h-4 w-4" /> Delete vehicle
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <div className="hidden max-w-[1240px] flex-wrap items-center gap-4 py-[18px] md:flex">
          <div className="flex min-w-[280px] flex-1 flex-col gap-1">
            <Link href="/dealer/inventory" className="inline-flex items-center gap-1 self-start text-[13px] font-semibold text-[#1D4ED8] hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to inventory
            </Link>
            <h1 className="m-0 truncate text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">{isNew ? 'Add a vehicle' : nameOf(initial) || 'Untitled vehicle'}</h1>
            {isNew ? (
              <p className="m-0 text-sm text-[#526077]">
                Fields marked <span className="font-bold text-[#B91C1C]">*</span> are needed to publish. Hover the{' '}
                <Info className="inline h-4 w-4 align-[-3px] text-[#64748B]" /> icon next to any field to see what it means.
              </p>
            ) : (
              <p className="m-0 text-sm text-[#526077]">
                Status: <b className="text-[#0F172A]">{STATUS_TXT[status0]}</b>
                {status0 === 'PUBLISHED' && tenant && (
                  <>
                    {' · '}
                    <a className="font-semibold text-[#1D4ED8] hover:underline" href={siteUrl(tenant, `index.html#/vehicle/${encodeURIComponent(initial.legacyId || initial.id)}`)} target="_blank" rel="noreferrer">
                      View on website
                    </a>
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex flex-wrap justify-end gap-2.5">
              {!isNew && (
                <>
                  <Button type="button" variant="danger" size="sm" onClick={() => setDel(true)}>
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={duplicate} loading={saving === 'dup'}>
                    <Copy className="h-3.5 w-3.5" /> Duplicate
                  </Button>
                </>
              )}
              <button type="button" className={BTN_S} disabled={!!saving} onClick={doDraft}>
                {(saving === 'DRAFT' || saving === 'SOLD') && <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#CBD5E1] border-t-[#0F172A]" />}
                {!isNew && status0 === 'SOLD' ? 'Keep as sold' : 'Save as draft'}
              </button>
              <button
                type="button"
                className={BTN_P}
                disabled={!canPublish || !!saving || !!stockDup}
                onClick={doPublish}
                title={stockDup ? stockDup.message : !canPublish ? 'Fill in every detail marked * first' : undefined}
              >
                {saving === 'PUBLISHED' ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <Check className="h-4 w-4" />}
                {publishLabel}
              </button>
            </div>
            <span className={cx('text-xs font-semibold', left === 0 ? 'text-[#15803D]' : 'text-[#526077]')}>
              {left === 0 ? '✓ All required fields are complete.' : `${left} Field${left === 1 ? '' : 's'} remaining`}
            </span>
          </div>
        </div>
      </header>

      {/* same VIN in the inventory or already sold: cannot be saved */}
      {vinDup && (
        <div className="mb-5 flex max-w-[1240px] flex-wrap items-center gap-4 rounded-[14px] border border-red-300 bg-red-50 p-4" role="alert">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-500 font-bold text-white">!</span>
          <div className="min-w-0 flex-1 text-sm text-red-900">
            <b className="block">{vinDup.message}</b>
            VIN {normVin(v.vin)} belongs to <b>{vinDup.vehicle.name || 'another vehicle'}</b>
            {vinDup.status === 'sold' ? ' (sold)' : ''}. Change the VIN to save this vehicle.
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => goField('vin')}>
            Fix the VIN
          </Button>
        </div>
      )}

      {/* same stock number as another published vehicle: cannot be published */}
      {stockDup && (
        <div className="mb-5 flex max-w-[1240px] flex-wrap items-center gap-4 rounded-[14px] border border-red-300 bg-red-50 p-4" role="alert">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-500 font-bold text-white">!</span>
          <div className="min-w-0 flex-1 text-sm text-red-900">
            <b className="block">{stockDup.message}</b>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => goField('stockNumber')}>
            Fix the stock number
          </Button>
        </div>
      )}

      <div className="flex max-w-[1296px] flex-wrap items-start gap-6">
        {/* ===== the form ===== */}
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
          <Sec
            id="sec-photos"
            num={1}
            title={
              <>
                Photos {isReq('images') && <span className="text-[#B91C1C]">*</span>}
                <Tip text={TIPS.images} label="photos" />
              </>
            }
            desc={`${photoN ? `${photoN} photo${photoN === 1 ? '' : 's'}. ` : ''}The first one is the cover. Drag to change the order.`}
            chip={photoN ? { text: `✓ ${photoN} photo${photoN === 1 ? '' : 's'}`, tone: 'ok' } : { text: 'At least 1 needed', tone: isReq('images') ? 'todo' : 'opt' }}
          >
            <div data-f="images" className={cx('scroll-mt-20 rounded-xl md:scroll-mt-28 transition', hot === 'images' && 'ring-2 ring-amber-400 ring-offset-4')}>
              <ImageUploader studio value={v.images} onChange={(imgs) => set('images', imgs)} background={background} />
            </div>
            {problem('images') && photoN > 0 && <p className="mt-2 text-xs font-medium text-[#B91C1C]">{problem('images')}</p>}
            <Spin360Uploader vehicleId={initial.id} />
          </Sec>

          <Sec id="sec-basics" num={2} title="The Basics" desc="Confirm your vehicle details." chip={chipFor('Basics')}>
            <div className={GRID}>
              {field('year', 'Year', inp('year', { type: 'number', min: 1900, placeholder: 'e.g. 2021', inputMode: 'numeric' }))}
              {field('make', 'Make', dl('make', 'makes-list', VEHICLE_MAKES, { placeholder: 'e.g. Toyota' }))}
              {field('model', 'Model', dl('model', 'models-list', availableModels, { placeholder: v.make ? `Models for ${v.make}…` : 'e.g. Corolla' }))}
              {field('trim', 'Trim', dl('trim', 'trims-list', trimOptions(v.make, v.model), { placeholder: 'e.g. XLT', autoComplete: 'off' }))}
              {field('vehicleType', 'Vehicle type', sel('vehicleType', VEHICLE_TYPE_OPTIONS, 'Choose…'))}
              {field('bodyStyle', 'Body style', sel('bodyStyle', BODY, 'Select body style'))}
            </div>
          </Sec>

          <Sec id="sec-price" num={3} title="Pricing & Details" chip={chipFor('Price & ID')}>
            <div className={GRID}>
              {field('price', 'Price', <PriceInput id="in-price" name="price" value={v.price} onChange={(raw) => set('price', raw)} placeholder="" className={CTRL} />, { prefix: '$' })}
              {field('processingFee', 'Processing fee', inp('processingFee', { type: 'number', min: 0, placeholder: 'e.g. 499', inputMode: 'decimal' }), { prefix: '$' })}
              {field('msrp', 'MSRP', inp('msrp', { type: 'number', min: 0, placeholder: 'Optional', inputMode: 'decimal' }), { prefix: '$' })}
              {field('mileage', 'Mileage', inp('mileage', { type: 'number', min: 0, placeholder: 'e.g. 42500', inputMode: 'numeric' }), { suffix: 'mi' })}
              {field('vin', 'VIN', inp('vin', { placeholder: '17 characters', maxLength: 17, className: cx(CTRL, 'px-2.5 font-mono text-sm uppercase tracking-normal sm:px-3.5 sm:tracking-[0.06em]') }), {
                wide: true,
                counter: <span className={cx('text-xs font-semibold tabular-nums', vinLen === 17 ? 'text-[#15803D]' : 'text-[#526077]')}>{vinLen} / 17</span>,
              })}
              {field('stockNumber', 'Stock number', inp('stockNumber', { placeholder: 'e.g. BM-1042' }))}
              {field('condition', 'Condition', sel('condition', VEHICLE_CONDITIONS.length ? VEHICLE_CONDITIONS : ['Used', 'New', 'Rebuilt', 'Salvage'], 'Select condition'))}
              {field('dealLabel', 'Deal badge', inp('dealLabel', { placeholder: 'e.g. $1,500 below market' }), { wide: true })}
            </div>
          </Sec>

          <Sec id="sec-specs" num={4} title="Specifications" chip={chipFor('Specs')} collapsible forceOpen={!!hot}>
            <div className={GRID}>
              {field('exteriorColor', 'Exterior color', dl('exteriorColor', 'ext-colors-list', EXTERIOR_COLORS, { placeholder: 'e.g. Silver' }))}
              {field('interiorColor', 'Interior color', dl('interiorColor', 'int-colors-list', INTERIOR_COLORS, { placeholder: 'e.g. Black' }))}
              {field('transmission', 'Transmission', dl('transmission', 'transmissions-list', TRANSMISSIONS, { placeholder: 'e.g. Automatic' }))}
              {field('drivetrain', 'Drivetrain', sel('drivetrain', DRIVETRAINS, 'Select drivetrain'))}
              {field('fuelType', 'Fuel type', sel('fuelType', FUEL_TYPES.length ? FUEL_TYPES : FUEL, 'Select fuel type'))}
              {field('engine', 'Engine', inp('engine', { placeholder: 'e.g. 3.5L V6' }))}
              {field('cylinders', 'Cylinders', dl('cylinders', 'cylinders-list', CYLINDERS, { placeholder: 'e.g. 6' }))}
              {/* More options: hidden by default to keep the form short; the fields stay in the form (and are saved) as before */}
              <MoreOptions
                open={moreOpen}
                onToggle={() => setMoreOpen(!moreOpen)}
                filledCount={MORE_KEYS.filter((k) => (k === 'features' ? featText.trim() !== '' : filled(k))).length}
                needed={MORE_KEYS.filter((k) => isReq(k) && !(k === 'features' ? featText.trim() : filled(k))).length}
              >
                <div className={GRID}>
                  {field('horsepower', 'Horsepower', inp('horsepower', { placeholder: 'e.g. 300', inputMode: 'numeric' }), { suffix: 'hp' })}
                  {field('interiorType', 'Interior material', sel('interiorType', INTERIOR_TYPES, 'Select material'))}
                  {field('mpg', 'Fuel economy', inp('mpg', { placeholder: 'e.g. 18 city / 24 hwy' }))}
                  {field('fuelTank', 'Tank size', inp('fuelTank', { placeholder: 'e.g. 23', inputMode: 'decimal' }), { suffix: 'gal' })}
                  {field('doors', 'Doors', inp('doors', { type: 'number', min: 0, placeholder: 'e.g. 4' }))}
                  {field('seats', 'Seats', inp('seats', { type: 'number', min: 0, placeholder: 'e.g. 5' }))}
                  {field('owners', 'Previous owners', inp('owners', { type: 'number', min: 0, placeholder: 'e.g. 1' }))}
                  {field('accidents', 'Accidents reported', inp('accidents', { type: 'number', min: 0, placeholder: 'e.g. 0' }))}
                  {field(
                    'features',
                    'Installed Options',
                    area(
                      featText,
                      (t) => {
                        setDirty(true);
                        setFeatText(t);
                      },
                      { id: 'in-features', rows: 6, placeholder: 'Heated seats\nApple CarPlay\nSunroof' },
                    ),
                    { full: true, after: <span className="text-xs text-[#526077]">One per line.</span> },
                  )}
                  {/* Online Search & Web Address (was its own card below Description) */}
                  <div className="col-span-full mt-1 flex flex-col gap-0.5 border-t border-[#E5E9F0] pt-4">
                    <h3 className="m-0 text-[14.5px] font-bold text-[#0F172A]">Online Search &amp; Web Address</h3>
                    <span className="text-[13px] text-[#526077]">Auto-Populated. Edit as needed.</span>
                  </div>
                  {field('metaTitle', 'Search title', inp('metaTitle', { placeholder: 'e.g. 2021 Toyota Corolla LE for sale in Salem' }), { wide: true })}
                  {field('slug', 'Web address', inp('slug', { placeholder: '2021-toyota-corolla-le' }), { wide: true })}
                  {field('title', 'Custom listing title', inp('title', { placeholder: 'e.g. One-owner Toyota Camry SE' }), { wide: true })}
                  {field(
                    'metaDescription',
                    'Search description',
                    area(v.metaDescription || '', (t) => set('metaDescription', t), { id: 'in-metaDescription', rows: 3, placeholder: 'A one or two sentence summary shown under the title in Google…' }),
                    { full: true },
                  )}
                </div>
              </MoreOptions>
            </div>
          </Sec>

          <Sec id="sec-desc" num={5} title="Description" desc="Describe this vehicle." chip={chipFor('Description')}>
            <div className={GRID}>
              {field(
                'description',
                'Description',
                area(
                  v.description || '',
                  (t) => {
                    setDescAuto(false);
                    set('description', t);
                  },
                  { id: 'in-description', name: 'description', rows: 7, placeholder: 'Describe the vehicle’s condition, history and highlights…' },
                ),
                {
                  full: true,
                  after: (
                    <div className="flex flex-wrap items-center gap-2.5">
                      {descAuto ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-[#526077]">
                          <Sparkles className="h-3.5 w-3.5 text-[#1D4ED8]" /> Written automatically from the details above — type in it to use your own words.
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={cx(BTN_S, 'min-h-[38px]')}
                            onClick={() => {
                              if (String(v.description || '').trim() && !window.confirm('Replace your description with one written from the vehicle details?')) return;
                              setDirty(true);
                              setDescAuto(true);
                            }}
                          >
                            <Sparkles className="h-4 w-4" /> Write it for me
                          </button>
                          <span className="text-xs text-[#526077]">Creates a draft from the details above. You can edit it anytime.</span>
                        </>
                      )}
                    </div>
                  ),
                },
              )}
            </div>
          </Sec>
        </div>

        {/* ===== publishing panel ===== */}
        <aside aria-label="Publishing checklist" className="flex min-w-0 flex-[1_1_300px] flex-col gap-4 lg:sticky lg:top-[132px]">
          <section className={cx(CARD, 'vf-glow overflow-hidden')}>
            <div className="flex flex-col gap-3 px-5 py-[18px]">
              <h2 className="m-0 text-base font-bold text-[#0F172A]">Ready to Publish?</h2>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] text-[#526077]">Required details</span>
                <span className="text-sm font-bold tabular-nums text-[#0F172A]">
                  {doneCount} of {reqTotal}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[#E5E9F0]" role="progressbar" aria-valuemin={0} aria-valuemax={reqTotal} aria-valuenow={doneCount} aria-label="Required details completed">
                <div className={cx('h-full rounded-full transition-all duration-300', left === 0 ? 'bg-[#16A34A]' : 'bg-[#2563EB]')} style={{ width: `${pct}%` }} />
              </div>
            </div>

            {left === 0 && (
              <div className="mx-5 mb-[18px] flex items-start gap-2.5 rounded-[10px] border border-[#BBE5CB] bg-[#E8F7EE] px-3.5 py-3">
                <CheckCircle2 className="mt-px h-[18px] w-[18px] shrink-0 text-[#15803D]" />
                <span className="text-[13px] text-[#14532D]">
                  <b>All set!</b> Click <b>&lsquo;{publishLabel}&rsquo;</b> to publish it.
                </span>
              </div>
            )}

            {left > 0 && (
              <div className="border-t border-[#E5E9F0] px-3 py-3.5">
                <span className="block px-2 pb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#526077]">
                  {left} required field{left === 1 ? '' : 's'} remaining
                </span>
                <div className="flex max-h-[300px] flex-col gap-0.5 overflow-y-auto">
                  {stillNeeded.map(([k, label, section]) => (
                    <button key={k} type="button" onClick={() => goField(k)} title={problem(k)} className="flex items-center gap-2.5 rounded-lg p-2 text-left hover:bg-[#F1F5F9]">
                      <span className="h-[18px] w-[18px] shrink-0 rounded-full border-2 border-[#CBD5E1]" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-[13px] font-medium text-[#0F172A]">{label}</span>
                        {filled(k) && <span className="truncate text-[11px] text-[#B91C1C]">{problem(k)}</span>}
                      </span>
                      <span className="text-xs text-[#526077]">{section}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-3 border-t border-[#E5E9F0] bg-[#F8FAFC] px-5 py-4">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#526077]">When you publish, it goes to</span>
              <div className="flex items-start gap-2.5">
                <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-[#EAF1FF] text-[#1D4ED8]">
                  <Globe className="h-4 w-4" />
                </span>
                <span className="flex flex-col">
                  <span className="text-[13px] font-semibold text-[#0F172A]">Your website</span>
                  <span className="text-xs text-[#526077]">Live as soon as you publish</span>
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-[#EAF1FF] text-[#1D4ED8]">
                  <Rss className="h-4 w-4" />
                </span>
                <span className="flex flex-1 flex-col">
                  <span className="text-[13px] font-semibold text-[#0F172A]">CarGurus</span>
                  <span className="text-xs text-[#526077]">
                    {cgSelected ? 'Your eligible vehicle listings are automatically sent to CarGurus.' : 'Off in Business details — not sent to CarGurus'}
                  </span>
                </span>
                {cgSelected && <Check className="mt-1.5 h-4 w-4 text-[#16A34A]" aria-label="Sent to CarGurus" />}
              </div>
              <label className="flex cursor-pointer items-start gap-2.5">
                <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-[#EAF1FF] text-[#1877F2]">
                  <FacebookIcon className="h-4 w-4" />
                </span>
                <span className="flex flex-1 flex-col">
                  <span className="text-[13px] font-semibold text-[#0F172A]">Facebook</span>
                  <span className="text-xs text-[#526077]">
                    {mpSelected ? 'Post it to your Pages and Marketplace right after publishing' : 'Off — not posted to Facebook'}
                  </span>
                </span>
                <input type="checkbox" className="mt-1.5 h-4 w-4 accent-[#2563EB]" checked={mpSelected} onChange={() => togglePlatform('marketplace')} aria-label="Post this vehicle to Facebook and Marketplace" />
              </label>
              <span className={cx('rounded-lg px-2.5 py-1.5 text-xs', cgSelected || mpSelected ? 'bg-white text-[#334155]' : 'bg-[#EAF1FF] font-semibold text-[#1D4ED8]')}>
                {cgSelected || mpSelected ? `Publishes to ${channels.slice(0, -1).join(', ')} and ${channels[channels.length - 1]}.` : 'Website only — CarGurus and Facebook are both off. You can turn them on any time.'}
              </span>
            </div>
          </section>

          <div className="flex items-start gap-2.5 rounded-[10px] border border-[#E5E9F0] bg-white px-3.5 py-3">
            <Info className="mt-px h-[18px] w-[18px] shrink-0 text-[#1D4ED8]" />
            <span className="text-[13px] text-[#526077]">
              Not finished? <b className="text-[#0F172A]">Save as draft</b> any time. Drafts are only visible to your team.
            </span>
          </div>
        </aside>
      </div>

      <Modal
        open={del}
        onClose={() => setDel(false)}
        title={`Delete ${nameOf(initial) || 'this vehicle'}?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDel(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={saving === 'del'}
              onClick={async () => {
                setSaving('del');
                try {
                  await api(`/dealer/vehicles/${v.id}`, { method: 'DELETE' });
                  setDirty(false);
                  toast.ok('Vehicle deleted');
                  router.push('/dealer/inventory');
                } catch (e) {
                  toast.error((e as Error).message);
                  setSaving('');
                }
              }}
            >
              Delete vehicle
            </Button>
          </>
        }
      >
        This will remove the listing from your website and all connected platforms. This cannot be undone.
      </Modal>

      <FbPostModal
        vehicle={fbVehicle}
        onClose={() => {
          setFbVehicle(null);
          router.push('/dealer/inventory');
        }}
        intro={
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
            <Check className="h-4 w-4" /> Published on your website. Post it on Facebook now?
          </div>
        }
      />
    </form>
  );
}
