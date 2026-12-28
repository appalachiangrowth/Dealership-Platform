'use client';

/**
 * Add a vehicle (the only way to add one). The "+ Add vehicle" popup (AddVehicleChooser) opens this page:
 *  · Add Manually (?mode=manual, or /dealer/inventory/new) — no mode cards at all: the VIN box (with Scan) and a
 *    Decode VIN button, the photo uploader and the full vehicle form. AI does not read the photos here.
 *  · Add with AI (default) — two cards at the top:
 *     · Photos & VIN — type or scan the VIN (looks itself up), upload photos (AI reads them when it is on).
 *       The full vehicle form is always open below, so a dealer can also simply fill it in by hand.
 *     · Walkaround video — one video; AI takes the photos, VIN, mileage and spoken notes from it.
 * "Only you can answer these" (price, mileage, stock number, history) stays at the top. Every form value is tagged
 * VIN / AI / You / Needs you and can be changed; values the dealer changed are kept when AI finishes later. A VIN
 * decode, the photo reading and the video reading fill the form in place (no popups). Publishing uploads the
 * photos, saves the vehicle and offers Facebook.
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTenant } from '@/components/DealerShell';
import { useToast } from '@/components/toast';
import { PHOTO_ACCEPT, uploadFiles, uploadPhoto } from '@/components/ImageUploader';
import { BUSY_MESSAGE, useStudioBackground, type StudioBackground } from '@/components/StudioBackground';
import { UploadProgress } from '@/components/UploadProgress';
import { UPLOAD_CONCURRENCY, optimizePhoto, runPool } from '@/lib/photo-upload';
import { FbPostModal } from '@/components/fb/FbPostModal';
import { AQ_CSS } from '@/components/ai/aqStyles';
import { ChoiceSelect } from '@/components/ChoiceSelect';
import { PhotoGrid, type PendingPhoto } from '@/components/PhotoGrid';
import { api, mediaUrl } from '@/lib/api';
import { BODY_STYLES, DRIVETRAINS, VEHICLE_TYPE_OPTIONS, checkStock, checkVin, normBodyStyle, normDrive, normVin, StockDup, STOCK_TAKEN_RE, VinDup } from '@/lib/vin-check';
import { trimOptions } from '@/lib/trims';
import { PriceInput, rawPrice } from '@/components/PriceInput';
import { useMobileFormFocus } from '@/lib/use-mobile-form';
import { VinScannerModal } from '@/components/VinScannerModal';
import { ScanLine } from 'lucide-react';
import { brandRun } from '@/lib/branding';
import { LandscapeVideoRecorder } from '@/components/ai/LandscapeVideoRecorder';
import { Spin360Uploader, useSpin360Config } from '@/components/Spin360Uploader';
import { listingDescription } from '@/lib/listing-description';
import {
  aiApi, AiStatus, ANGLE_LABEL, arrangePhotos, bigFrame, BottomEdge, combineEdge, consensusEdge, frameTier, seekVerified, sigOfData, slotKindMismatch, walkaroundPhoto, walkaroundStatus, walkaroundUpload, WALK_ANGLE, WALK_MISSING_LABEL, type WalkError, type WalkStatus, extractAudio, extractFrames, frameBottomEdge, FRONT_CORNERS, grab, mergeVideo, nextPhotoId, openVideo, Photo, pickVideoGallery, rotateImageSource, seek, shrink, Snap, snapToFrame, uprightPhoto, Vid,
  VIDEO_PIPELINE_VERSION, videoCacheGet, videoCachePut, VideoCacheRecord, videoFingerprint, verifiedAngle, withSnapsFingerprint,
  VideoFrameVerdict, vinOk,
} from '@/lib/ai';

/* ======================= fields of the results page ======================= */
const OPT: Record<string, string[]> = {
  vtype: VEHICLE_TYPE_OPTIONS,
  body: BODY_STYLES,
  condition: ['Used', 'New'],
  ext: ['Black', 'White', 'Silver', 'Gray', 'Blue', 'Red', 'Green', 'Brown', 'Beige', 'Tan', 'Gold', 'Orange', 'Yellow', 'Purple', 'Other'],
  int: ['Black', 'Gray', 'Beige', 'Tan', 'Brown', 'White', 'Red', 'Blue', 'Other'],
  trans: ['Automatic', 'Manual', 'CVT', 'Dual-Clutch'],
  drive: DRIVETRAINS,
  fuel: ['Gasoline', 'Diesel', 'Hybrid', 'Plug-in Hybrid', 'Electric', 'Biodiesel'],
  itype: ['Cloth', 'Leather', 'Leatherette', 'Suede', 'Vinyl'],
};
// [key, label, required, tip, prefix, suffix, size, kind]
type FieldDef = [string, string, 0 | 1, string, string?, string?, string?, string?];
/** the search fields: shown inside "More Options" (no card of their own) */
const SEO_TITLE = 'Online Search & Web Address';
const SECTIONS: [string, string, FieldDef[]][] = [
  ['The Basics', 'Confirm your vehicle details.', [
    ['year', 'Year', 1, 'The model year, as 4 digits.'],
    ['make', 'Make', 1, 'The manufacturer, e.g. Toyota or Ford.'],
    ['model', 'Model', 1, 'The model name, e.g. Corolla or F-150.'],
    ['trim', 'Trim', 1, 'The version of the model, e.g. LE or XLT. Badged on the back or shown in the VIN report.'],
    ['vtype', 'Vehicle type', 0, 'The general category; decides which section of your website lists it.'],
    ['body', 'Body style', 1, 'The shape: sedan, SUV, pickup and so on. Facebook Marketplace needs it.'],
  ]],
  ['Pricing & Details', '', [
    ['price', 'Price', 1, 'The selling price buyers see, in US dollars.', '$'],
    ['fee', 'Processing fee', 0, 'Your documentation / processing fee. Filled in from Business details (Default processing fee); change it for this vehicle only. Never added to the CarGurus price.', '$'],
    ['msrp', 'MSRP', 0, 'The original manufacturer price when new. Optional.', '$'],
    ['mileage', 'Mileage', 1, 'The odometer reading in miles. AI reads it from the dashboard photo; please double-check it.', '', 'mi'],
    ['vin', 'VIN', 1, 'The 17-character Vehicle Identification Number.', '', '', 'wide'],
    ['stock', 'Stock number', 1, 'Your own stock number for this vehicle. Type it in; it is never created automatically.'],
    ['condition', 'Condition', 0, 'New or used.'],
    ['badge', 'Deal badge', 0, 'A short highlight on the listing, e.g. "One owner". Under 30 characters.', '', '', 'wide'],
  ]],
  ['Specifications', '', [
    ['ext', 'Exterior color', 1, 'The main paint color, read by AI from the photos.'],
    ['int', 'Interior color', 1, 'The main cabin color. Choose it yourself: it is never filled in by the VIN or AI.'],
    ['trans', 'Transmission', 1, 'How the vehicle changes gear.'],
    ['drive', 'Drivetrain', 0, 'Which wheels are powered.'],
    ['fuel', 'Fuel type', 0, 'What the vehicle runs on.'],
    ['engine', 'Engine', 0, 'Engine size and layout, e.g. 3.5L V6.'],
    ['hp', 'Horsepower', 0, 'Engine power output.', '', 'hp'],
    ['itype', 'Interior material', 0, 'What the seats are made of (cloth, leather …). Choose it yourself: it is never filled in by the VIN or AI. Added to the features list.'],
    ['mpg', 'Fuel economy', 0, 'Miles per gallon, city / highway. Optional.'],
    ['tank', 'Tank size', 0, 'Fuel tank size in US gallons. Optional.', '', 'gal'],
    ['doors', 'Doors', 0, 'Number of passenger doors.'],
    ['seats', 'Seats', 0, 'How many people it carries.'],
    ['owners', 'Previous owners', 0, 'Optional. How many people owned the vehicle before. Check the vehicle history report. Never filled in by AI.'],
    ['accidents', 'Accidents reported', 0, 'The number of accidents on the vehicle history report. Optional; never filled in by AI.'],
    ['options', 'Installed Options', 0, 'Options and features installed on this vehicle, one per line. Shown in the features list on your website.', '', '', 'full', 'area'],
  ]],
  ['Description', 'Describe this vehicle.', [
    ['description', 'Description', 1, 'Written by AI from the VIN record and what it saw in the photos. Edit it freely.', '', '', 'full', 'area'],
  ]],
  [SEO_TITLE, 'Auto-Populated. Edit as needed.', [
    ['seoTitle', 'Search title', 0, 'The title shown in Google results and the browser tab.', '', '', 'wide'],
    ['slug', 'Web address', 0, 'The end of this vehicle’s web address.', '', '', 'wide'],
  ]],
];
/** Specifications fields shown under "More options" (closed by default; still part of the form and saved as before) */
const MORE_KEYS = ['hp', 'itype', 'mpg', 'tank', 'doors', 'seats', 'owners', 'accidents', 'options'];
/** "Online Search & Web Address" fields: also under "More Options" (they have no card of their own any more) */
const SEO_KEYS = ['seoTitle', 'slug'];
const LABEL: Record<string, string> = {};
const REQUIRED: string[] = [];
SECTIONS.forEach((s) =>
  s[2].forEach((f) => {
    LABEL[f[0]] = f[1];
    if (f[2]) REQUIRED.push(f[0]);
  }),
);
const VSTEPS: [string, string][] = [
  ['read', 'Opening the video'], ['frames', 'Looking through your video'], ['audio', 'Listening to what you said'], ['ai', 'AI is reading the video'],
  ['close', 'Reading the VIN and mileage up close'], ['photos', 'Choosing the best photos'], ['vin', 'Looking up the VIN'],
];

type Decoded = {
  fields: Record<string, string>;
  clean: boolean;
  warnings: string[];
  safety: string[];
  checkDigitOk: boolean;
};
type You = { price: string; condition: string; owners: string; accidents: string; notes: string };
type Res = { v: Record<string, string>; src: Record<string, string>; ev: Record<string, string>; ok: Record<string, boolean> };
type Note = { kind: 'ok' | 'bad' | 'warn' | 'info'; icon: string; html: React.ReactNode };
type AiState = 'idle' | 'waiting' | 'running' | 'done' | 'error';
/** manual = Add Manually (VIN + Decode VIN, photos, full form) · photos = Photos & VIN · video = Walkaround video */
type Mode = 'manual' | 'photos' | 'video';
const MANUAL_HINT = 'Enter VIN and click Decode VIN to continue.';
// no standing hint under the VIN box (it still looks up by itself at 17 characters; decoding / error messages still show)
const AUTO_HINT = '';
/** the VIN box with its Scan icon and phone layout (on top of AQ_CSS) */
const ENTRY_CSS = `
/* VIN box and Photos box: a soft animated outline around the card only (inside, layout and inputs are unchanged) */
@property --aq-ang{syntax:'<angle>';inherits:false;initial-value:0deg}
@keyframes aq-ring{to{--aq-ang:360deg}}
@keyframes aq-halo{0%,100%{box-shadow:0 1px 2px rgba(15,23,42,.05),0 0 0 0 rgba(37,99,235,0)}50%{box-shadow:0 1px 2px rgba(15,23,42,.05),0 0 18px 1px rgba(37,99,235,.16)}}
.aq .card.glow{position:relative;animation:aq-halo 4.5s ease-in-out infinite}
.aq .card.glow::before{content:"";position:absolute;inset:-1px;border-radius:inherit;padding:1.5px;pointer-events:none;
  background:conic-gradient(from var(--aq-ang),#2563EB,#60A5FA 25%,#A5B4FC 40%,#22C55E 55%,#60A5FA 75%,#2563EB);
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;
  animation:aq-ring 6s linear infinite;opacity:.85}
@media (prefers-reduced-motion:reduce){.aq .card.glow,.aq .card.glow::before{animation:none}}
/* form fields: a quiet animated outline (gradient border drawn as the border-box background, so .fld keeps overflow:hidden).
   Red stays unmistakably red: a missing required field (.miss) gets a crimson outline that pulses; never blue or green. */
@keyframes aq-redpulse{0%,100%{box-shadow:0 0 0 0 rgba(220,38,38,0)}50%{box-shadow:0 0 0 3px rgba(220,38,38,.20)}}
.aq .fld{border-color:transparent;background:linear-gradient(var(--fld-bg,#fff),var(--fld-bg,#fff)) padding-box,conic-gradient(from var(--aq-ang),#CBD5E1,#93C5FD 30%,#CBD5E1 55%,#BFDBFE 80%,#CBD5E1) border-box;animation:aq-ring 9s linear infinite}
.aq .fld:focus-within{border-color:transparent;background:linear-gradient(var(--fld-bg,#fff),var(--fld-bg,#fff)) padding-box,conic-gradient(from var(--aq-ang),#2563EB,#60A5FA 50%,#2563EB) border-box}
.aq .fld.ai{--fld-bg:#FBFAFF;border-color:transparent;background:linear-gradient(var(--fld-bg),var(--fld-bg)) padding-box,conic-gradient(from var(--aq-ang),#C4B5FD,#A5B4FC 40%,#DDD6FE 70%,#C4B5FD) border-box}
.aq .fld.unsure{--fld-bg:#FFFDF5;border-color:transparent;background:linear-gradient(var(--fld-bg),var(--fld-bg)) padding-box,conic-gradient(from var(--aq-ang),#FCD34D,#FBBF24 40%,#FDE68A 70%,#FCD34D) border-box}
.aq .fld.miss,.aq .fld.miss:focus-within{--fld-bg:#FFFBFB;border-color:transparent;background:linear-gradient(var(--fld-bg),var(--fld-bg)) padding-box,conic-gradient(from var(--aq-ang),#DC2626,#F87171 30%,#B91C1C 55%,#EF4444 80%,#DC2626) border-box;animation:aq-ring 4s linear infinite,aq-redpulse 1.8s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.aq .fld,.aq .fld.miss{animation:none}.aq .fld.miss{box-shadow:0 0 0 2px rgba(220,38,38,.2)}}
/* the dashed photo / video drop box: the dashes travel slowly around its rounded border (an animated SVG outline;
   faster and blue while files are dragged over it). Inside of the box is unchanged. */
.aq .drop{border-color:transparent;background-color:#F8FAFC;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cstyle%3Erect{animation:m 2.4s linear infinite}@keyframes m{to{stroke-dashoffset:-36}}@media (prefers-reduced-motion:reduce){rect{animation:none}}%3C/style%3E%3Crect width='100%25' height='100%25' fill='none' rx='12' ry='12' stroke='%2393C5FD' stroke-width='3' stroke-dasharray='10 8' stroke-linecap='round'/%3E%3C/svg%3E"),linear-gradient(110deg,rgba(239,246,255,0) 30%,rgba(219,234,254,.55) 50%,rgba(239,246,255,0) 70%);background-size:100% 100%,250% 100%;background-repeat:no-repeat;animation:aq-sheen 5s ease-in-out infinite}
.aq .drop.over{background-color:#EFF6FF;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cstyle%3Erect{animation:m 0.9s linear infinite}@keyframes m{to{stroke-dashoffset:-36}}@media (prefers-reduced-motion:reduce){rect{animation:none}}%3C/style%3E%3Crect width='100%25' height='100%25' fill='none' rx='12' ry='12' stroke='%232563EB' stroke-width='3' stroke-dasharray='10 8' stroke-linecap='round'/%3E%3C/svg%3E")}
@keyframes aq-sheen{0%{background-position:0 0,120% 0}60%,100%{background-position:0 0,-20% 0}}
@media (prefers-reduced-motion:reduce){.aq .drop{animation:none}}
/* "Choose photos" while photos are being added / uploaded */
.aq .btn.off{opacity:.55;pointer-events:none}
/* "Online Search & Web Address" inside More Options */
.aq .subsec{display:flex;flex-direction:column;gap:8px;margin-top:18px;padding-top:16px;border-top:1px solid #E5E9F0}
.aq .subsec h3{margin:0;font-size:14.5px;font-weight:700;color:#0F172A}
.aq .subsec .hint{margin:-4px 0 4px}
/* "← Inventory": a bigger, bolder arrow that is easy to tap */
.aq .backlink{display:inline-flex;align-items:center;gap:6px;font-size:14px;min-height:36px;margin-left:-4px;padding:0 6px;border-radius:8px;text-decoration:none}
.aq .backlink:hover{background:#EFF6FF}
.aq .backlink .arr{font-size:24px;line-height:1;font-weight:800;transform:translateY(-1px)}
/* Publish vehicle: green · Save as draft: neutral gray */
.aq .btn.pub{background:#16A34A;border-color:#16A34A;color:#fff}
.aq .btn.pub:hover:not(:disabled){background:#15803D;border-color:#15803D}
.aq .btn.pub .spin.w{border-color:rgba(255,255,255,.45);border-top-color:#fff}
.aq .btn.draft{background:#E2E8F0;border-color:#CBD5E1;color:#1E293B}
.aq .btn.draft:hover:not(:disabled){background:#CBD5E1}
/* "More Options" (Specifications, incl. Online Search & Web Address): open / close smoothly */
.aq .more{grid-column:1/-1;display:flex;flex-direction:column}
.aq .moreb{align-self:flex-start;display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:0 14px;border-radius:8px;border:1px solid #BFD3FE;background:#EFF6FF;color:#1D4ED8;font-weight:600;cursor:pointer}
.aq .moreb:hover{background:#DBEAFE}
.aq .moreb:focus-visible{outline:2px solid #2563EB;outline-offset:2px}
.aq .chev{display:inline-block;transition:transform .3s ease}
.aq .chev.up{transform:rotate(180deg)}
.aq .aq-collapse{display:grid;grid-template-rows:0fr;opacity:0;visibility:hidden;transition:grid-template-rows .3s ease,opacity .3s ease,visibility 0s linear .3s}
.aq .aq-collapse.on{grid-template-rows:1fr;opacity:1;visibility:visible;transition:grid-template-rows .3s ease,opacity .3s ease,visibility 0s}
.aq .aq-collapse>div{min-height:0;overflow:hidden}
/* Add Manually: VIN box + Decode VIN on one row; the "N fields filled" summary under it */
.aq .vinrow{display:flex;gap:10px;align-items:stretch}
.aq .vinrow .fld{flex:1 1 auto;min-width:0}
.aq .vinrow .btn{min-height:44px}
.aq .filled-line{font-size:13.5px;font-weight:600;color:#15803D;padding:2px 2px 0}
.aq .filled{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:10px;background:#E8F7EE;border:1px solid #BBE5CB;color:#14532D;font-size:13.5px}
/* VIN box: one normal line, the Scan icon inside its right end (like "mi" in Mileage) */
.aq .fld.vinfld{min-height:44px;height:44px}
.aq .fld.vinfld input{padding-right:4px}
.aq .inscan{display:flex;align-items:center;justify-content:center;flex:0 0 44px;width:44px;border:0;border-left:1px solid #E2E8F0;background:transparent;color:#1D4ED8;cursor:pointer}
.aq .inscan:hover{background:#EFF6FF}
/* the compact dropdown (ChoiceSelect) sits in .fld like the old <select> */
.aq .fld .cs-trig{padding:0 10px 0 12px;min-height:40px}
.aq .fld .cs-trig:focus-visible{background:#F8FAFC}
.aq .inscan:focus-visible{outline:2px solid #2563EB;outline-offset:-2px}
.aq .inscan svg{width:20px;height:20px}
/* phones: two fields per row (AQ_CSS), wide controls on their own row; labels, (i) and badges kept compact */
@media (max-width:640px){
.aq .grid{gap:14px 10px}
.aq .f.mfull{grid-column:1/-1}
.aq .lbl .opt{display:none}
.aq .lr{column-gap:3px;row-gap:2px}
.aq .lr .lbl{font-size:12px;line-height:1.25}
.aq .fld input,.aq .fld select{padding:0 10px}
.aq .fld .cs-trig{padding:0 8px 0 10px}
/* VIN: the box takes the full card width with Decode VIN under it, so all 17 characters always show (320 px and up).
   16 px keeps iOS from zooming in when the box is tapped; no letter-spacing, slim padding and a 40 px Scan icon. */
.aq .vinrow{flex-direction:column;gap:8px}
.aq .vinrow .fld{flex:0 0 auto;width:100%}
.aq .vinrow .btn{width:100%;padding:0 12px;font-size:15px}
.aq .fld.vinfld input{padding:0 2px 0 10px;font-size:16px;letter-spacing:0}
.aq .inscan{flex-basis:40px;width:40px}
.aq .inscan svg{width:18px;height:18px}
}
@media (max-width:767px){
.aq .top{padding:12px 16px;gap:10px}
.aq .top h1{font-size:20px}
.aq .top p{display:none}
.aq .f,.aq .card{scroll-margin-top:12px}
.aq .modal{align-items:flex-end;padding:12px}
}
`;
/** form fields that are the answers of "Only you can answer these" (kept in step both ways) */
const YOU_KEYS: Record<string, keyof You> = { price: 'price', condition: 'condition', owners: 'owners', accidents: 'accidents' };
/** where a value came from, for the "decoded" summary */
const FILLED_BY: Record<string, string> = { vin: 'VIN', ai: 'AI', unsure: 'AI' };

const lines = (s: string) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function NoteBox({ n }: { n: Note }) {
  return (
    <div className={`note n-${n.kind}`}>
      <span>{n.icon}</span>
      <span style={{ flex: 1 }}>{n.html}</span>
    </div>
  );
}
function Tip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="tip">
      <button type="button" className="tipb" aria-label={`What is ${label}?`}>
        ⓘ
      </button>
      <span role="tooltip" className="tipx">
        {children}
      </span>
    </span>
  );
}

/* ======================= photo strip (drag, ◀ ▶, ★, ×) ======================= */
/**
 * Mouse: drag any photo. Touch: drag a photo by its grip (⠿), the rest of the strip still scrolls the page.
 * The first photo is the Cover Photo (website, CarGurus, Facebook); drop a photo on the first spot to make it the cover.
 */
/** the photos (shared PhotoGrid: same look and drag-and-drop as Edit Vehicle) — photo 1 is the cover */
function Thumbs({
  photos,
  onChange,
  pending,
  busy,
  onRotated,
  background,
}: {
  photos: Photo[];
  onChange: (p: Photo[]) => void;
  pending?: PendingPhoto[];
  busy?: (p: Photo) => boolean;
  onRotated?: (id: number) => void;
  /** "Studio Background" buttons (components/StudioBackground.tsx) */
  background?: StudioBackground | null;
}) {
  const [rotatingId, setRotatingId] = useState<number | null>(null);
  const rotateOne = async (p: Photo) => {
    if (rotatingId !== null) return;
    setRotatingId(p.id);
    try {
      const r = await rotateImageSource(p.file, 90);
      URL.revokeObjectURL(p.url);
      onRotated?.(p.id);
      onChange(photos.map((x) => (x.id === p.id ? { ...x, url: r.url, file: r.blob, data: r.data } : x)));
    } catch {
      /* ignore */
    } finally {
      setRotatingId(null);
    }
  };
  return (
    <PhotoGrid
      items={photos}
      pending={pending}
      busy={busy}
      onChange={onChange}
      keyOf={(p) => String(p.id)}
      srcOf={(p) => p.url}
      onRemove={(p) => {
        URL.revokeObjectURL(p.url);
        onChange(photos.filter((x) => x.id !== p.id));
      }}
      badge={(p) => (p.angle ? `${ANGLE_LABEL[p.angle] || p.angle}${p.quality && p.quality <= 2 ? ' · blurry?' : ''}` : null)}
      actions={(p) => (
        <>
        {background?.photoButtons(String(p.id))}
        <button
          type="button"
          onClick={() => void rotateOne(p)}
          disabled={rotatingId === p.id || !!background?.busy}
          title="Rotate 90° clockwise"
          aria-label="Rotate photo 90° clockwise"
          style={{
            width: 28,
            height: 28,
            borderRadius: '50%',
            border: 0,
            background: 'rgba(255,255,255,0.95)',
            color: '#0F172A',
            fontWeight: 700,
            fontSize: 14,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 4px rgba(15,23,42,0.28)',
          }}
        >
          {rotatingId === p.id ? '…' : '↻'}
        </button>
        </>
      )}
    />
  );
}

const FEE_NOTE = 'Your default processing fee from Business details. Change it here for this vehicle only.';

/* ================================ page ================================ */
export default function AiAddVehiclePage() {
  const router = useRouter();
  const toast = useToast();
  const { tenant } = useTenant();
  const dealer = tenant?.name || 'our dealership';
  // phones: the field being typed in is scrolled into the middle of the space above the keyboard
  const rootRef = useRef<HTMLDivElement>(null);
  useMobileFormFocus(rootRef);

  const [status, setStatus] = useState<AiStatus | null>(null);
  const [mode, _setMode] = useState<Mode>('photos');
  const modeRef = useRef<Mode>(mode);
  /** false until ?mode= has been read: the VIN / photo / mode parts wait for it, so the wrong layout never flashes */
  const [modeReady, setModeReady] = useState(false);

  // VIN
  const [vin, setVin] = useState('');
  const vinRef = useRef('');
  const [vinHint, setVinHint] = useState<{ text: string; color: string }>({ text: AUTO_HINT, color: '#526077' });
  const [vinBusy, setVinBusy] = useState(false);
  const [decoded, _setDecoded] = useState<Decoded | null>(null);
  const decodedRef = useRef<Decoded | null>(null);
  /** the VIN the current decoded record belongs to */
  const decodedVin = useRef('');
  const [vinNotes, setVinNotes] = useState<Note[]>([]);

  // photos
  const [photos, _setPhotos] = useState<Photo[]>([]);
  const photosRef = useRef<Photo[]>([]);
  const manualOrder = useRef(false);
  const sentIds = useRef<number[]>([]);
  /** which photo box a file is dragged over (the box at the top, or its copy above Publish) */
  const [dropOver, setDropOver] = useState<'' | 'top' | 'bottom'>('');
  /** "More Options" in Specifications (with the Online Search & Web Address fields): closed by default */
  const [moreOpen, setMoreOpen] = useState(false);

  // AI
  const [ai, _setAi] = useState<any>(null);
  const aiRef = useRef<any>(null);
  const [aiState, _setAiState] = useState<AiState>('idle');
  const aiStateRef = useRef<AiState>('idle');
  const [aiErr, setAiErr] = useState('');
  const [aiMs, setAiMs] = useState(0);
  const aiVer = useRef(0);
  const lastRun = useRef('');

  // video
  const vid = useRef<Vid | null>(null);
  const [vsteps, setVsteps] = useState<Record<string, { st: string; text?: string }>>({});
  const [vNotes, setVNotes] = useState<Note[]>([]);
  const [vDone, setVDone] = useState(false);
  const [vDrop, setVDrop] = useState(false);
  const [videoRecorderOpen, setVideoRecorderOpen] = useState(false);
  // Apex Drift dealers: the walkaround also becomes the 360° view and the website video. The server keeps the uploaded
  // video under this id until the vehicle is saved (sent once with the save, then cleared)
  const spin360 = useSpin360Config();
  const walkaroundId = useRef('');
  const [publishVideo, setPublishVideo] = useState(true);

  // only you
  const [you, setYou] = useState<You>({ price: '', condition: 'Used', owners: '', accidents: '', notes: '' });
  const youRef = useRef(you);
  youRef.current = you;

  // results
  const [res, setRes] = useState<Res>({ v: {}, src: {}, ev: {}, ok: {} });
  const [rewriting, setRewriting] = useState(false);
  const [saving, setSaving] = useState('');
  const [fbVehicle, setFbVehicle] = useState<any>(null);
  const [savedDraft, setSavedDraft] = useState<string | null>(null);
  /** photo id → its address on the server (uploaded once), and the photo list sent with the last save */
  const uploadedRef = useRef<Map<number, string>>(new Map());
  /** photos just picked: local previews (shown at once) while they are prepared, 6 at a time */
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [prep, setPrep] = useState<{ done: number; total: number } | null>(null);
  /** photo upload while saving / publishing (6 at a time) */
  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);
  /** "✓ 18 photos added / uploaded" for a moment after a batch */
  const [photoDone, setPhotoDone] = useState<{ n: number; label: string } | null>(null);
  useEffect(() => {
    if (!photoDone) return;
    const t = setTimeout(() => setPhotoDone(null), 3500);
    return () => clearTimeout(t);
  }, [photoDone]);
  // local previews (object URLs) of photos being prepared: released when ready, and all of them when leaving the page
  const prepPreviews = useRef(new Set<string>());
  useEffect(() => {
    const set = prepPreviews.current;
    return () => {
      set.forEach((u) => URL.revokeObjectURL(u));
      set.clear();
    };
  }, []);
  const sentImages = useRef<string[]>([]);
  // same VIN already in the inventory or sold: shown at once and saving is blocked (the API refuses it too)
  const [dup, setDup] = useState<VinDup | null>(null);
  /** another published vehicle already uses this stock number: publishing is blocked */
  const [stockDup, setStockDup] = useState<StockDup | null>(null);
  // the full form: always open in Photos & VIN (the default); with a video as soon as the VIN is decoded or AI has
  // read the video (or on request without a lookup)
  const [formOpen, setFormOpen] = useState(true);
  // fields the dealer changed in the form: kept when the VIN / AI values arrive later
  const touched = useRef<Set<string>>(new Set());

  // Business details: the default processing fee (pre-filled in every new vehicle, VIN / photos / video / manual)
  // and the dealership for the description's call to action
  const defaultsRef = useRef<{ fee: string; dealer: { name?: string; city?: string; state?: string; phone?: string } }>({ fee: '', dealer: {} });
  useEffect(() => {
    api('/dealer/vehicles/defaults')
      .then((r: { processingFee?: number | null; dealer?: { name?: string; city?: string; state?: string; phone?: string } }) => {
        const fee = Number(r?.processingFee) > 0 ? String(r.processingFee) : '';
        defaultsRef.current = { fee, dealer: r?.dealer || {} };
        // the form may already be open (Add Manually): fill the fee unless the dealer typed one
        if (fee)
          setRes((R) =>
            touched.current.has('fee') || String(R.v.fee || '').trim() || !('price' in R.v)
              ? R
              : { ...R, v: { ...R.v, fee }, src: { ...R.src, fee: 'auto' }, ev: { ...R.ev, fee: FEE_NOTE } },
          );
      })
      .catch(() => {});
  }, []);
  /**
   * The description in the dealership's format, from the details in the form:
   *   "2014 TOYOTA COROLLA LE PLUS <notes> Come check it out before it's gone. We have a $199 processing fee."
   *   (blank line) "197k miles White $6500 <VIN>"
   * notes = the dealer's own notes word for word; else the AI's short sentences (photos / video / Rewrite with AI);
   * else short facts from the details. It keeps up with the form (price, mileage, fee …) until the dealer types in it.
   */
  const aiNotesRef = useRef('');
  const descFrom = (v: Record<string, string>, notes: string) =>
    listingDescription(
      {
        year: v.year, make: v.make, model: v.model, trim: v.trim, exteriorColor: v.ext, engine: v.engine, transmission: v.trans,
        drivetrain: v.drive, mileage: v.mileage, price: v.price, vin: v.vin, processingFee: v.fee, owners: v.owners, accidents: v.accidents,
        features: lines(v.options || ''), safetyFeatures: lines(v.safety || ''), notes,
      },
      { name: defaultsRef.current.dealer.name || dealer, fee: defaultsRef.current.fee },
    );

  const setPhotos = useCallback((p: Photo[]) => {
    photosRef.current = p;
    _setPhotos(p);
  }, []);
  const setAi = (a: any) => {
    aiRef.current = a;
    _setAi(a);
  };
  const setAiState = (s: AiState) => {
    aiStateRef.current = s;
    _setAiState(s);
  };
  const setDecoded = (d: Decoded | null) => {
    decodedRef.current = d;
    _setDecoded(d);
  };

  useEffect(() => {
    aiApi<AiStatus>('status').then(setStatus).catch(() => setStatus({ hasKey: false, provider: '', model: '', video: false, voice: false }));
  }, []);
  // keep the page from being left by accident while work is on it
  useEffect(() => {
    if (!vin && !photos.length) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [vin, photos.length]);

  /* ---------------- VIN ---------------- */
  const onVin = (raw: string) => {
    const v = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17);
    setVin(v);
    vinRef.current = v;
    if (/[IOQ]/.test(v)) {
      setVinHint({ text: 'A VIN never contains I, O or Q. These are usually 1 or 0.', color: '#B91C1C' });
      return;
    }
    const manual = modeRef.current === 'manual';
    if (v.length < 17) {
      setVinHint({ text: manual ? MANUAL_HINT : AUTO_HINT, color: '#526077' });
      if (decodedRef.current) {
        setDecoded(null);
        setVinNotes([]);
      }
      return;
    }
    if (manual) {
      // Add Manually: looked up when the dealer clicks Decode VIN; a changed VIN drops the old record
      if (decodedRef.current && decodedVin.current !== v) {
        setDecoded(null);
        setVinNotes([]);
      }
      setVinHint(
        !vinOk(v)
          ? { text: 'Check this VIN: the 9th character doesn’t match the rest, which usually means a typo. You can still decode it.', color: '#92400E' }
          : decodedRef.current
            ? { text: '', color: '#526077' }
            : { text: 'Click Decode VIN to fill in the form below.', color: '#1D4ED8' },
      );
      return;
    }
    if (!vinOk(v)) setVinHint({ text: 'Check this VIN: the 9th character doesn’t match the rest, which usually means a typo. Looking it up anyway…', color: '#92400E' });
    else setVinHint({ text: 'Looking up…', color: '#526077' });
    void lookupVin(v);
  };

  const lookupVin = async (v: string) => {
    setVinBusy(true);
    setVinNotes([]);
    try {
      const d = await aiApi<Decoded>('decode-vin', { vin: v });
      if (vinRef.current !== v) return;
      const f = d.fields;
      if (!f.make || !f.year) {
        setDecoded(null);
        setVinNotes([{ kind: 'bad', icon: '⚠', html: <><b>We couldn’t find this VIN.</b> {(d.warnings || []).join(' ') || 'Check each character and try again.'}</> }]);
        return;
      }
      const notes: Note[] = [];
      if (!d.clean && d.warnings.length) notes.push({ kind: 'warn', icon: '⚠', html: <><b>The database flagged this VIN:</b> {d.warnings.join(' ')}</> });
      // no vehicle summary line here: the decoded fields are listed in the "fields decoded" card below
      setVinNotes(notes);
      setVinHint({ text: '', color: '#526077' });
      decodedVin.current = v;
      setDecoded(d);
      if (modeRef.current === 'video') await videoAfterVin(d);
    } catch (e) {
      if (vinRef.current === v) setVinNotes([{ kind: 'bad', icon: '⚠', html: (e as Error).message }]);
    } finally {
      setVinBusy(false);
    }
  };

  /** "Scan VIN" camera scanner: a scanned VIN fills the VIN box and is decoded (Photos & VIN looks itself up) */
  const [scanOpen, setScanOpen] = useState(false);
  const onScanned = (v: string) => {
    onVin(v);
    if (modeRef.current === 'manual' && !/[IOQ]/.test(v)) void lookupVin(v);
  };
  /** Add Manually: the Decode VIN button (and Enter in the VIN box) */
  const decodeNow = () => {
    const v = vinRef.current;
    if (v.length !== 17) {
      setVinHint({ text: `A VIN has 17 characters; this one has ${v.length}.`, color: '#B91C1C' });
      return;
    }
    if (/[IOQ]/.test(v)) {
      setVinHint({ text: 'A VIN never contains I, O or Q. These are usually 1 or 0.', color: '#B91C1C' });
      return;
    }
    if (!vinBusy) void lookupVin(v);
  };
  const scanBtn = (
    <button type="button" className="inscan" onClick={() => setScanOpen(true)} title="Scan VIN" aria-label="Scan VIN">
      <ScanLine aria-hidden="true" />
    </button>
  );

  /* ---------------- photos + AI (starts by itself) ---------------- */
  /**
   * A picture this browser can read is used as it is. HEIC / AVIF / BMP … that it cannot read are converted by the
   * server first (it stores every vehicle photo as .jpeg anyway) and the .jpeg is used for the preview and the AI.
   */
  const readPhoto = async (f: File): Promise<Photo | null> => {
    try {
      // big phone photos → ≤ 1440 px JPEG (fast upload when saving); the small AI copy is made from that
      return await shrink(await optimizePhoto(f, f.name), f.name);
    } catch {
      /* not readable here: let the server convert it */
    }
    try {
      const [u] = await uploadFiles([f]);
      const res = await fetch(mediaUrl(u));
      if (!res.ok) return null;
      return await shrink(await optimizePhoto(await res.blob(), f.name), f.name);
    } catch {
      return null;
    }
  };
  const addFiles = async (list: FileList | File[]) => {
    // HEIC / HEIF files often come without a type on Windows: their name decides
    const files = Array.from(list).filter((f) => f.type.startsWith('image/') || /\.(heic|heif|avif|webp|bmp)$/i.test(f.name));
    if (!files.length) return;
    if (prep || upload) {
      toast.error('Please wait until the photos being added are done.');
      return;
    }
    // every photo shows up at once as a local preview with a spinner; it turns into a ✓ when it is ready
    const stamp = Date.now();
    const items = files.map((f, i) => {
      const src = URL.createObjectURL(f);
      prepPreviews.current.add(src);
      return { key: `prep-${stamp}-${i}`, src, file: f };
    });
    setPhotoDone(null);
    setPendingPhotos(items.map(({ key, src }) => ({ key, src })));
    setPrep({ done: 0, total: items.length });
    const done: (Photo | null)[] = new Array(items.length).fill(null);
    let n = 0;
    try {
      await runPool(items, UPLOAD_CONCURRENCY, async (it, i) => {
        done[i] = await readPhoto(it.file);
        n++;
        setPrep({ done: n, total: items.length });
        setPendingPhotos((p) => p.map((x) => (x.key === it.key ? { ...x, ready: true } : x)));
      });
    } finally {
      for (const it of items) {
        if (prepPreviews.current.delete(it.src)) URL.revokeObjectURL(it.src);
      }
      setPendingPhotos([]);
      setPrep(null);
    }
    const ok = done.filter(Boolean) as Photo[];
    if (ok.length < files.length) toast.error(`${files.length - ok.length} file(s) couldn’t be read as pictures.`);
    manualOrder.current = false;
    // all of them join the list in one go (in the order picked), so the AI reads the photos once
    setPhotos([...photosRef.current, ...ok]);
    if (ok.length) setPhotoDone({ n: ok.length, label: 'added' });
  };
  const changePhotos = (p: Photo[]) => {
    manualOrder.current = true;
    setPhotos(p);
  };

  const photoKey = useMemo(() => photos.map((p) => p.id).sort((a, b) => a - b).join(','), [photos]);

  const runAI = useCallback(async () => {
    const d = decodedRef.current;
    if (!d) return;
    const ver = ++aiVer.current;
    const key = `${vinRef.current}|${photosRef.current.map((p) => p.id).sort((a, b) => a - b).join(',')}`;
    setAiState('running');
    setAiErr('');
    const sent = photosRef.current.slice(0, 40);
    sentIds.current = sent.map((p) => p.id);
    const t0 = performance.now();
    try {
      const f = d.fields;
      const r = await aiApi<{ findings: any }>('analyze', {
        vehicle: { year: f.year, make: f.make, model: f.model, trim: f.trim, body: f.body },
        images: sent.map((p) => ({ media_type: 'image/jpeg', data: p.data })),
      });
      if (ver !== aiVer.current) return;
      const labels = new Map<number, { angle: string; quality: number }>();
      (r.findings.photos || []).forEach((x: { n: number; angle: string; quality: number }) => {
        const p = sent[x.n - 1];
        if (p) labels.set(p.id, x);
      });
      let next = photosRef.current.map((p) => (labels.has(p.id) ? { ...p, angle: labels.get(p.id)!.angle, quality: labels.get(p.id)!.quality } : p));
      const coverP = r.findings.best_cover_photo ? sent[r.findings.best_cover_photo - 1] : null;
      if (!manualOrder.current) next = arrangePhotos(next, coverP ? coverP.id : null);
      setPhotos(next);
      setAi(r.findings);
      setAiMs(Math.round(performance.now() - t0));
      setAiState('done');
      lastRun.current = key;
    } catch (e) {
      if (ver !== aiVer.current) return;
      setAiState('error');
      setAiErr((e as Error).message);
    }
  }, [setPhotos]);

  useEffect(() => {
    if (mode !== 'photos') return; // Add Manually: AI does not read the photos · video: they come from the video
    if (!decoded || !photos.length) {
      aiVer.current++;
      setAiState('idle');
      setAi(null);
      lastRun.current = '';
      return;
    }
    if (lastRun.current === `${vinRef.current}|${photoKey}` && aiStateRef.current === 'done') return;
    setAiState('waiting');
    const t = setTimeout(() => void runAI(), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decoded, photoKey, mode]);

  /* ---------------- mode ---------------- */
  const setMode = (m: Mode) => {
    if (mode === m) return;
    // a walkaround video brings its own photos: the photos (and edits) of the other way are dropped
    modeRef.current = m;
    _setMode(m);
    aiVer.current++;
    photosRef.current.forEach((p) => URL.revokeObjectURL(p.url));
    setPhotos([]);
    touched.current.clear();
    setAi(null);
    setAiState('idle');
    setAiErr('');
    setVsteps({});
    setVNotes([]);
    setVDone(false);
    walkaroundId.current = '';
    lastRun.current = '';
    // Photos & VIN: the full form is always open (fill it in by hand, or let the VIN / photos fill it)
    setFormOpen(m === 'photos' || !!decodedRef.current);
    const v = vinRef.current;
    if (v.length < 17) setVinHint({ text: AUTO_HINT, color: '#526077' });
    else if (!decodedRef.current && !/[IOQ]/.test(v)) void lookupVin(v);
  };
  // ?mode=manual: Add Manually (no mode cards) · ?mode=video: Walkaround Video · otherwise Photos & VIN
  useEffect(() => {
    const m = new URLSearchParams(window.location.search).get('mode');
    if (m === 'manual' || m === 'video') {
      modeRef.current = m;
      _setMode(m);
      if (m === 'video') setFormOpen(false);
      else setVinHint({ text: MANUAL_HINT, color: '#526077' });
    }
    setModeReady(true);
  }, []);

  /* ---------------- walkaround video ---------------- */
  const vstep = (key: string, st: string, text?: string) => setVsteps((s) => ({ ...s, [key]: { st, text: text ?? s[key]?.text } }));

  const analyzeVideoInParts = async (audio: string) => {
    const v = vid.current!;
    const size = 11;
    const parts: { off: number; frames: Vid['frames'] }[] = [];
    for (let i = 0; i < v.frames.length; i += size) parts.push({ off: i, frames: v.frames.slice(i, i + size) });
    let done = 0;
    const one = async (p: (typeof parts)[number], k: number) => {
      const body = { frames: p.frames.map((f) => ({ data: f.data })), audio: k === 0 ? audio : '' };
      for (let tryN = 0; tryN < 3; tryN++) {
        try {
          const r = await aiApi('analyze-video', body);
          vstep('ai', 'run', `AI is reading the video (${++done} of ${parts.length} parts done)`);
          return r;
        } catch (e) {
          const m = (e as Error).message;
          // our own hourly cap, a sign-in or set-up problem: retrying can't help
          if (tryN === 2 || /hourly limit|sign in|not set up/i.test(m)) throw e;
          // the AI's per-minute limit: wait it out rather than lose a third of the video
          await new Promise((r) => setTimeout(r, /limit was reached/i.test(m) ? 12000 : 1500));
        }
      }
    };
    vstep('ai', 'run', `AI is reading the video (0 of ${parts.length} parts done)`);
    // two parts at a time: fewer per-minute limit hits than all at once, still about twice as fast as one by one
    const out: PromiseSettledResult<any>[] = new Array(parts.length);
    let next = 0;
    await Promise.all(
      [0, 1].map(async () => {
        while (next < parts.length) {
          const k = next++;
          out[k] = await one(parts[k], k).then(
            (value) => ({ status: 'fulfilled', value }) as PromiseFulfilledResult<any>,
            (reason) => ({ status: 'rejected', reason }) as PromiseRejectedResult,
          );
        }
      }),
    );
    const ok = out.map((x, k) => (x.status === 'fulfilled' && x.value ? { r: x.value, off: parts[k].off } : null)).filter(Boolean) as { r: any; off: number }[];
    if (!ok.length) throw (out[0] as PromiseRejectedResult).reason;
    return { findings: mergeVideo(ok), missed: out.length - ok.length };
  };

  /**
   * The VIN / odometer close-ups, captured from the video. Must finish BEFORE the listing photos are captured:
   * both move the same <video> element, and two captures at once would grab each other's moments.
   */
  const captureCloseups = async () => {
    const v = vid.current!;
    const a = aiRef.current;
    const fr: { n: number; angle: string; quality: number }[] = a.frames || [];
    const byAngle = (g: string) => fr.filter((x) => x.angle === g).sort((p, q) => q.quality - p.quality).map((x) => x.n);
    const vinN = [...new Set([...(a.vin_frames || []), ...byAngle('vin_label'), ...byAngle('document')])].slice(0, 2);
    const odoN = [...new Set([...(a.odometer_frames || []), ...byAngle('instrument_cluster'), ...byAngle('odometer'), ...byAngle('dashboard_wide'), ...byAngle('dashboard')])].slice(0, 2);
    const imgs: { kind: string; data: string }[] = [];
    for (const n of vinN) {
      const f = v.frames[n - 1];
      if (f) imgs.push({ kind: 'VIN sticker', data: f.img ? grab(f.img, 1800).toDataURL('image/jpeg', 0.92).split(',')[1] : (await bigFrame(v, f.t, 1800, 0.92)).data });
    }
    for (const n of odoN) {
      const f = v.frames[n - 1];
      if (f) imgs.push({ kind: 'instrument cluster / odometer', data: f.img ? grab(f.img, 1800).toDataURL('image/jpeg', 0.92).split(',')[1] : (await bigFrame(v, f.t, 1800, 0.92)).data });
    }
    return imgs.slice(0, 4);
  };

  /** angles the video had no good photo of (shown as a filming tip) */
  const vMissing = useRef<string[]>([]);
  /**
   * Listing photos from the video, the same every time for the same video:
   * the 14 fixed slots (both front ¾ corners, front, passenger side, both rear ¾ corners, rear, driver side, dashboard,
   * front seats, back seats, engine, trunk, wheel), filled up to 10 only with clean frames (never cropped, blurry or labels).
   * Slot 1 is always the best full-car front ¾. Every frame is turned upright on its own and the AI looks at it once
   * more (upright? a label, cut off or blurry?); a frame that fails is left out and the next best frame takes its place.
   */
  const videoPhotos = async (live: () => boolean = () => true) => {
    const v = vid.current!;
    const verdicts = ((aiRef.current.frames || []) as VideoFrameVerdict[])
      .filter((x) => v.frames[x.n - 1])
      .map((x) => ({ ...x, manual: v.frames[x.n - 1].manual != null }));
    // never a photo: frames kept only so the AI could read the VIN, and frames listed as showing a VIN sticker that the AI
    // filed under a door / cabin / bay angle (a door-jamb sticker). Labels, gauges and paperwork are excluded by frameTier.
    // (vin_frames / odometer_frames themselves mean "visible somewhere": a dashboard or front ¾ shot is still a photo.)
    const stickerSpots = new Set(['front_seats', 'interior_front', 'rear_seats_straight', 'rear_seats_side_angle', 'interior_rear', 'engine', 'trunk', 'wheels']);
    const exclude = new Set<number>([
      ...v.frames.flatMap((f, i) => (f.soft ? [i + 1] : [])),
      ...((aiRef.current.vin_frames || []) as number[]).filter((n) => stickerSpots.has(verdicts.find((x) => x.n === n)?.angle || '')),
    ]);
    const sharpOf = (n: number) => v.frames[n - 1]?.sc ?? 0;
    // ONE turn for the whole video (and one for the shutter photos), from the majority of the AI's per-frame answers:
    // a single misread frame never comes out upside down or sideways on its own
    const isSnap = (n: number) => !!v.frames[n - 1]?.img;
    const groupOf = (n: number): 'video' | 'snap' => (isSnap(n) ? 'snap' : 'video');
    const tally = (snap: boolean) => consensusEdge(verdicts.filter((x) => isSnap(x.n) === snap && frameTier(x) < 4).map(frameBottomEdge));
    const edgeFor: Record<'video' | 'snap', BottomEdge> = { video: tally(false), snap: tally(true) };
    const timeOf = (n: number) => v.frames[n - 1]?.t ?? n;
    type Shot = { x: VideoFrameVerdict; edge: BottomEdge; blob: Blob; data: string; t: number; stale?: boolean };
    /** the picture each frame showed the AI: every photo is checked against it (never the previous moment's picture) */
    const samples = new Map<number, Float32Array | null>();
    const sampleOf = async (n: number) => {
      if (!samples.has(n)) samples.set(n, v.frames[n - 1]?.data ? await sigOfData(v.frames[n - 1].data) : null);
      return samples.get(n) ?? null;
    };
    let verifyOn = true;
    const shoot = async (x: VideoFrameVerdict, edge: BottomEdge): Promise<Shot> => {
      const t = timeOf(x.n);
      const img = v.frames[x.n - 1]?.img; // a shutter photo: taken from the photo itself, not the video
      let stale = false;
      if (!img) stale = !(await seekVerified(v.el, t, verifyOn ? await sampleOf(x.n) : null));
      const p = await uprightPhoto(img || v.el, edge);
      return { x, edge, t, blob: p.blob, data: p.data, stale };
    };
    let unchecked = 0; // photos the second look gave no answer for (then the result is not cached)
    type Look = { edge: BottomEdge; problem: string; view?: string | null; facing?: string | null; whole_car?: boolean | null; framing?: number | null } | null;
    /** second look: where the AI sees the true bottom of each photo now, and anything that makes it unfit (null = no answer) */
    const check = async (list: Shot[]): Promise<Look[]> => {
      if (!list.length) return [];
      try {
        const r = await aiApi<{ photos: { n: number; bottom_edge: BottomEdge; problem?: string; view?: string | null; facing?: string | null; whole_car?: boolean | null; framing?: number | null; checked?: boolean }[] }>('check-upright', {
          images: list.map((s) => ({ media_type: 'image/jpeg', data: s.data })),
        });
        return list.map((_, i) => {
          const p = (r.photos || []).find((y) => y.n === i + 1);
          if (!(p && p.checked !== false)) unchecked++;
          return p && p.checked !== false ? { edge: p.bottom_edge, problem: p.problem || 'none', view: p.view, facing: p.facing, whole_car: p.whole_car, framing: p.framing } : null;
        });
      } catch {
        unchecked += list.length;
        return list.map(() => null);
      }
    };
    /**
     * checked, corrected once and checked again: the upright, publishable photos, and the frames that failed
     * (still not upright, or a label / gauge close-up, cut-off car or blurry frame the first look let through)
     */
    /** frame → the outside angle the second look saw on the upright photo (it re-slots the photo) */
    const relabel = new Map<number, string>();
    /** outside photos the second look saw as a close-up / cropped part of the car: ranked below full-car shots */
    const cropped = new Set<number>();
    const noteAngle = (s: Shot, l: Look) => {
      if (!l) return;
      const a = verifiedAngle(s.x.angle, l.view, l.facing);
      if (a !== s.x.angle) relabel.set(s.x.n, a);
      // an outside photo with anything cut off by the edge (or framed tight, 5/10 or less) ranks below whole-car shots
      const outside = ['front_corner', 'front', 'side', 'rear_corner', 'rear'].includes(l.view || '');
      if (outside && (l.whole_car === false || (l.framing != null && l.framing <= 5))) cropped.add(s.x.n);
    };
    const settle = async (list: Shot[]) => {
      const seen = await check(list);
      const fixed: Shot[] = [];
      const out: Shot[] = [];
      const bad = new Set<Shot>();
      // the second look as a whole: only when MOST photos of a group still look turned is the whole group turned
      // (the phone was held another way all along); a single photo that looks turned is dropped, never turned alone
      const turned = new Set<'video' | 'snap'>();
      for (const k of ['video', 'snap'] as const) {
        const edges = list.flatMap((s, i) => (groupOf(s.x.n) === k && seen[i] ? [seen[i]!.edge] : []));
        const e = consensusEdge(edges);
        if (e !== 'bottom') {
          edgeFor[k] = combineEdge(edgeFor[k], e);
          turned.add(k);
        }
      }
      for (let i = 0; i < list.length; i++) {
        // one at a time: every capture moves the same video element
        const l = seen[i];
        const k = groupOf(list[i].x.n);
        // strict label lock: a photo that shows another kind of thing than its slot (tyre ≠ gauges, bed ≠ seats) is out
        if (l && (l.problem === 'label' || l.problem === 'blurry' || slotKindMismatch(list[i].x.angle, l.view))) bad.add(list[i]);
        else if (turned.has(k)) {
          const again = await shoot(list[i].x, edgeFor[k]);
          if (again.stale) bad.add(again);
          fixed.push(again);
          out.push(again);
        } else if (!l || l.edge === 'bottom') {
          noteAngle(list[i], l);
          out.push(list[i]);
        } else bad.add(list[i]);
      }
      const recheck = await check(fixed);
      fixed.forEach((s, i) => {
        const l = recheck[i];
        if (l && (l.edge !== 'bottom' || l.problem === 'label' || l.problem === 'blurry' || slotKindMismatch(s.x.angle, l.view))) bad.add(s);
        else noteAngle(s, l);
      });
      return { ok: out.filter((s) => !bad.has(s)), failed: [...bad].map((s) => s.x.n), turned };
    };
    /** the AI's verdicts with the second look's angles applied (a re-slotted corner loses its cover score) */
    const current = () =>
      verdicts.map((v) => {
        const a = relabel.get(v.n);
        let x = a ? { ...v, angle: a, side: undefined, cover_score: FRONT_CORNERS.includes(a) ? v.cover_score : Math.min(v.cover_score ?? 0, 40) } : v;
        // a close-up / cropped outside shot: cut off (lowest outside rank), and never a cover over a full-car shot
        if (cropped.has(v.n)) x = { ...x, reject: 'cut_off', is_full_view: false, full_vehicle: false, cover_score: Math.min(x.cover_score ?? 0, 30) };
        return x;
      });

    const ready = new Map<number, Shot>();
    const failed = new Set<number>();
    // each frame's picture signature: two near-identical frames never fill two slots (a front ¾ and a "front" that are
    // the same shot a fraction of a second apart)
    for (const x of verdicts) await sampleOf(x.n);
    const sigOfN = (n: number) => samples.get(n) ?? null;
    let g = pickVideoGallery(verdicts, sharpOf, timeOf, exclude, sigOfN);
    // a frame that fails the upright check is replaced by the next best one; repeats until the set is stable
    for (let round = 0; round < 5; round++) {
      const todo = g.picked.filter((x) => !ready.has(x.n));
      if (!todo.length) break;
      const shots: Shot[] = [];
      for (const x of todo) {
        vstep('photos', 'run', `Choosing the best photos (${ready.size + shots.length + 1} of ${g.picked.length})`);
        shots.push(await shoot(x, edgeFor[groupOf(x.n)]));
      }
      // a frame the video would not show (the capture still looked like another moment) is dropped and replaced.
      // Safety: if most captures miss in the first round, the samples themselves can't be trusted on this device:
      // the check is switched off (and logged) instead of dropping every photo.
      if (round === 0 && verifyOn && shots.length >= 4 && shots.filter((s) => s.stale).length * 2 > shots.length) {
        verifyOn = false;
        console.warn('[video] frame check: most captures did not match their samples; check turned off for this video');
        shots.forEach((s) => (s.stale = false));
      }
      shots.filter((s) => s.stale).forEach((s) => failed.add(s.x.n));
      const fresh = shots.filter((s) => !s.stale);
      vstep('photos', 'run', 'Checking that every photo is upright');
      const before = relabel.size + cropped.size;
      const r = await settle(fresh);
      r.ok.forEach((s) => ready.set(s.x.n, s));
      r.failed.forEach((n) => failed.add(n));
      // a group turned as a whole: photos of it taken in earlier rounds with the old turn are taken again
      for (const [n, s] of [...ready]) if (s.edge !== edgeFor[groupOf(n)]) ready.delete(n);
      // done when nothing failed, nothing was turned and the second look moved no photo to another angle
      if (fresh.length === shots.length && !r.failed.length && !r.turned.size && relabel.size + cropped.size === before) break;
      g = pickVideoGallery(current(), sharpOf, timeOf, new Set([...exclude, ...failed]), sigOfN);
    }
    // the final order is picked again from the photos that really were taken and passed the check: a slot whose
    // newest pick was never taken (out of rounds) is filled by the best checked photo instead of staying empty.
    // The picker decides the order (slot 1 = the cover); nothing is moved afterwards.
    g = pickVideoGallery(
      current().filter((x) => ready.has(x.n)),
      sharpOf,
      timeOf,
      new Set([...exclude, ...failed]),
      sigOfN,
    );
    vMissing.current = g.missing;
    // the photos carry the checked angle (labels on the tiles, cached result)
    const final = g.picked.map((x) => ({ ...ready.get(x.n)!, x }));
    const out: Photo[] = final.map((s) => ({
      id: nextPhotoId(),
      url: URL.createObjectURL(s.blob),
      file: s.blob,
      data: s.data,
      t: s.t,
      angle: s.x.angle,
      quality: s.x.quality,
    }));
    manualOrder.current = false;
    // already in the fixed dealership order with the cover first: not re-sorted
    if (live()) setPhotos(out);
    else out.forEach((p) => URL.revokeObjectURL(p.url));
    return {
      photos: final.map((s) => {
        const m = v.frames[s.x.n - 1]?.manual;
        return { n: s.x.n, t: s.t, edge: s.edge, angle: s.x.angle, quality: s.x.quality, ...(m != null ? { manual: m } : {}) };
      }),
      missing: g.missing,
      complete: unchecked === 0,
    };
  };

  /** the exact photos of a cached result: same moments, same turn, same order (no AI calls) */
  const replayPhotos = async (rec: VideoCacheRecord, live: () => boolean = () => true) => {
    const v = vid.current!;
    /** takes the cached photos; with `check`, a capture that still shows another moment is retried, then left out */
    const take = async (check: boolean) => {
      const got: Photo[] = [];
      let k = 0;
      let misses = 0;
      for (const p of rec.photos) {
        vstep('photos', 'run', `Taking the photos (${++k} of ${rec.photos.length})`);
        const img = v.frames[p.n - 1]?.img; // a shutter photo
        if (!img) {
          const sample = check && v.frames[p.n - 1]?.data ? await sigOfData(v.frames[p.n - 1].data) : null;
          if (!(await seekVerified(v.el, p.t, sample))) {
            misses++;
            continue;
          }
        }
        const shot = await uprightPhoto(img || v.el, p.edge);
        got.push({ id: nextPhotoId(), url: URL.createObjectURL(shot.blob), file: shot.blob, data: shot.data, t: p.t, angle: p.angle, quality: p.quality });
      }
      return { got, misses };
    };
    let { got: out, misses } = await take(true);
    // most captures missing their sample means the samples can't be trusted on this device: take them unchecked
    if (misses * 2 > rec.photos.length) {
      console.warn('[video] frame check: most cached photos did not match their samples; taken without the check');
      out.forEach((p) => URL.revokeObjectURL(p.url));
      out = (await take(false)).got;
    }
    if (!live()) {
      out.forEach((p) => URL.revokeObjectURL(p.url));
      return;
    }
    vMissing.current = rec.missing || [];
    manualOrder.current = false;
    setPhotos(out);
  };

  /**
   * The walkaround on the server (FFmpeg + AI once per video, stored by the video's SHA-256): every frame turned
   * upright by FFmpeg, photos chosen by score, the same stored photos in the same order on every portal.
   * Returns null when this server can't do it (FFmpeg not installed, or an older backend): the browser method runs.
   */
  const videoOnServer = async (file: File, snaps: Snap[], live: () => boolean): Promise<{ closeups: any } | null | 'stale'> => {
    let st: WalkStatus;
    try {
      st = await walkaroundUpload(file, snaps, (pct) => live() && vstep('read', 'run', `Uploading the video (${pct}%)`));
    } catch (e) {
      const err = e as WalkError;
      if (err?.code === 'NO_FFMPEG' || err?.status === 404) {
        console.warn('[video] server walkaround not available, using the browser method:', err.message);
        return null;
      }
      throw new Error(err?.message || 'The video upload failed.');
    }
    if (!live()) return 'stale';
    walkaroundId.current = st.id;
    vstep('read', 'ok', st.status === 'done' ? 'Same video as before: using its saved photos' : `Uploaded (${(file.size / 1048576).toFixed(1)} MB)`);
    const order = ['frames', 'ai', 'close', 'photos'];
    const keyOf: Record<string, string> = { queued: 'frames', frames: 'frames', orient: 'frames', ai: 'ai', photos: 'photos', close: 'close' };
    let misses = 0;
    while (st.status !== 'done') {
      if (st.status === 'error') throw new Error(st.error || 'The video could not be processed. Please try again.');
      const key = keyOf[st.step || 'frames'] || 'frames';
      order.slice(0, order.indexOf(key)).forEach((k) => vstep(k, 'ok'));
      vstep(key, 'run', st.detail || undefined);
      await new Promise((r) => setTimeout(r, 1500));
      if (!live()) return 'stale';
      try {
        st = await walkaroundStatus(st.id);
        misses = 0;
      } catch (e) {
        // a short network hiccup while polling is retried; the job keeps running on the server
        if (++misses >= 5) throw e;
      }
    }
    const r = st.result!;
    vstep('frames', 'ok', `Checked ${r.checked} moments of your ${Math.round(r.dur)} s video and judged the ${r.candidates} best frames${r.turned ? ` (${r.turned} turned upright)` : ''}`);
    vstep('audio', 'ok', r.findings?.spoken_notes?.length ? 'Got the sound' : 'Sound checked');
    setAi(r.findings);
    vstep('ai', 'ok', 'AI read the video');
    const out: Photo[] = [];
    for (let k = 0; k < r.photos.length; k++) {
      const p = r.photos[k];
      vstep('photos', 'run', `Loading the photos (${k + 1} of ${r.photos.length})`);
      const blob = await walkaroundPhoto(r.id, p.file);
      const ph = await shrink(blob, p.label);
      out.push({ ...ph, t: p.t, angle: WALK_ANGLE[p.angle] || p.angle, quality: null });
      if (!live()) break;
    }
    if (!live()) {
      out.forEach((p) => URL.revokeObjectURL(p.url));
      return 'stale';
    }
    vMissing.current = (r.missing || []).map((m) => WALK_MISSING_LABEL[m] || m);
    manualOrder.current = false;
    // already in the dealership order (cover first, then front · side & rear · interior · cargo / engine / wheel)
    setPhotos(out);
    return { closeups: r.closeups };
  };

  /** the newest video run: a run that is no longer the newest stops (another video was picked meanwhile) */
  const videoRun = useRef(0);
  const handleVideo = async (file: File, snaps: Snap[] = []) => {
    const run = ++videoRun.current;
    const live = () => run === videoRun.current;
    if (!file.type.startsWith('video/')) {
      setVNotes([{ kind: 'bad', icon: '⚠', html: 'That isn’t a video file.' }]);
      return;
    }
    walkaroundId.current = '';
    setVsteps({});
    setVNotes([]);
    setVDone(false);
    photosRef.current.forEach((p) => URL.revokeObjectURL(p.url));
    setPhotos([]);
    setAi(null);
    setAiState('running');
    setAiErr('');
    try {
      vstep('read', 'run');
      if (vid.current) URL.revokeObjectURL(vid.current.url);
      vstep('read', 'ok');
      vstep('frames', 'run');
      let cl: any = null;
      let portraitNote: Note | null = null;
      // the server first (the same stored photos on every portal); the browser method only when the server can't
      const srv = await videoOnServer(file, snaps, live);
      if (srv === 'stale') return;
      if (srv) cl = srv.closeups;
      else {
      // the same video (same content) always gives the same result: look it up by its fingerprint first
      const opened = await openVideo(file);
      // the dealer's shutter photos are part of the fingerprint: same video + same photos = same result
      const fpVideo = await videoFingerprint(file, opened.el).catch(() => null);
      const fp = fpVideo ? await withSnapsFingerprint(fpVideo, snaps).catch(() => null) : null;
      const rec = fp ? await videoCacheGet(fp) : null;
      // another video was picked meanwhile: stop before touching the shared video state
      if (!live()) {
        URL.revokeObjectURL(opened.url);
        return;
      }
      // the shutter photos, ready to be classified with (or replayed from) the video
      const snapFrames: Vid['frames'] = [];
      for (let i = 0; i < snaps.length; i++) {
        try {
          snapFrames.push(await snapToFrame(snaps[i], i));
        } catch {
          /* an unreadable photo is skipped */
        }
      }
      const portraitTip: Note = {
        kind: 'warn',
        icon: '📱',
        html: 'Tip: This video was recorded vertically. For best full-car horizontal photos, record with your phone held sideways (Landscape).',
      };
      if (rec) {
        vid.current = {
          el: opened.el,
          url: opened.url,
          dur: opened.dur,
          frames: rec.frames.map((f) => ({ t: f.t, sc: f.sc, soft: f.soft, data: '', blob: null, ...(f.manual != null ? { manual: f.manual, img: snapFrames.find((x) => x.manual === f.manual)?.img } : {}) })),
          cands: [],
          stats: rec.stats,
          videoWidth: opened.el.videoWidth,
          videoHeight: opened.el.videoHeight,
          isPortrait: rec.isPortrait,
        };
        portraitNote = rec.isPortrait ? portraitTip : null;
        if (portraitNote) setVNotes([portraitNote]);
        vstep('frames', 'ok', `Same video as before: using its saved result (same ${rec.photos.length} photos)`);
        vstep('audio', 'ok', 'Saved from the first upload');
        setAi(rec.findings);
        vstep('ai', 'ok', 'AI reading saved from the first upload (no new AI calls)');
        vstep('close', 'run');
        cl = rec.closeups;
        vstep('photos', 'run');
        await replayPhotos(rec, live);
        if (!live()) return;
      } else {
        const v = await extractFrames(file, (pct) => live() && vstep('frames', 'run', `Looking through your video (${pct}%)`), opened);
        // only the newest run may set the video the next steps read (an older run finishing late must not replace it)
        if (!live()) {
          URL.revokeObjectURL(v.url);
          return;
        }
        // the dealer's shutter photos join the video frames: the AI classifies them all together
        v.frames.push(...snapFrames);
        vid.current = v;
        portraitNote = v.isPortrait ? portraitTip : null;
        if (portraitNote) setVNotes([portraitNote]);
        const left = [v.stats.blurry && `${v.stats.blurry} blurry`, v.stats.exposure && `${v.stats.exposure} too dark or bright`, v.stats.duplicate && `${v.stats.duplicate} repeats`].filter(Boolean);
        vstep('frames', 'ok', `Checked ${v.cands.length} moments of your ${Math.round(v.dur)} s video and kept the ${v.frames.length - snapFrames.length} sharpest${snapFrames.length ? ` + your ${snapFrames.length} photo${snapFrames.length > 1 ? 's' : ''}` : ''} for AI${left.length ? ` (left out: ${left.join(', ')})` : ''}`);
        vstep('audio', 'run');
        const audio = await extractAudio(file, 150);
        if (!live()) return;
        vstep(
          'audio',
          audio && (audio.data || audio.silent) ? 'ok' : 'err',
          audio?.data ? 'Got the sound' : audio?.silent ? 'No talking heard (that’s fine)' : 'Couldn’t read the sound (type your notes instead)',
        );
        vstep('ai', 'run');
        const r = await analyzeVideoInParts(audio?.data || '');
        if (!live()) return;
        setAi(r.findings);
        vstep('ai', 'ok', `AI read the video${r.missed ? ` (${r.missed} part${r.missed > 1 ? 's' : ''} skipped: AI was busy)` : ''}`);
        if (!live()) return;
        // VIN / odometer close-ups: captured first (they move the same video element as the photos), then read by the
        // AI while the listing photos are chosen
        vstep('close', 'run');
        let clP: Promise<any> = Promise.resolve(null);
        try {
          const imgs = await captureCloseups();
          if (imgs.length) clP = aiApi('read-closeups', { images: imgs }).catch(() => null);
        } catch {
          /* no close-ups */
        }
        vstep('photos', 'run');
        const gal = await videoPhotos(live);
        cl = await clP;
        if (!live()) return;
        // keep the result whenever the photos came out complete (10+), whether or not a VIN / odometer was readable:
        // a re-upload of the same video then gives exactly these photos
        if (fp && gal.photos.length >= 10) {
          void videoCachePut(fp, {
            v: VIDEO_PIPELINE_VERSION,
            dur: v.dur,
            isPortrait: v.isPortrait,
            checked: v.cands.length,
            stats: v.stats,
            frames: v.frames.map((f) => ({ t: f.t, sc: f.sc, ...(f.soft ? { soft: true } : {}), ...(f.manual != null ? { manual: f.manual } : {}) })),
            findings: aiRef.current,
            closeups: cl,
            photos: gal.photos,
            missing: gal.missing,
          });
        }
      }
      }
      const np = photosRef.current.length;
      vstep(
        'photos',
        np ? 'ok' : 'err',
        np ? `${np} photo${np > 1 ? 's' : ''} chosen (best of each angle), front ¾ cover first` : 'No frame was sharp and showed the whole car',
      );
      const a = { ...aiRef.current };
      const v1 = a.vin_in_video || {};
      let found: string | null = null;
      let vinWarn = '';
      if (cl?.vin?.valid) found = cl.vin.value;
      else if (vinOk(v1.value)) found = String(v1.value).toUpperCase();
      else {
        const guess = cl?.vin?.value || v1.value;
        if (guess) {
          found = String(guess).toUpperCase().replace(/[^A-Z0-9]/g, '');
          vinWarn = 'The VIN was hard to read, so one character may be wrong. Please compare it with the sticker.';
        }
      }
      if (cl?.odometer_miles?.value) a.odometer_miles = { value: cl.odometer_miles.value, confidence: cl.odometer_miles.confidence, evidence: 'Close-up of the dashboard in your video' };
      setAi(a);
      const odo = a.odometer_miles?.value;
      vstep('close', found || odo ? 'ok' : 'err', [found ? `VIN read${vinWarn ? ' (please check it)' : ''}` : 'VIN not readable', odo ? 'mileage read' : 'mileage not readable'].join(', '));
      // what the dealer said → the notes box (their own words; they can edit)
      const sn: string[] = a.spoken_notes || [];
      if (sn.length && !youRef.current.notes.trim()) setYou((y) => ({ ...y, notes: `${sn.join('. ')}.` }));
      const notes: Note[] = [
        {
          kind: 'ok',
          icon: '✓',
          html: (
            <>
              <b>Found in your video:</b>{' '}
              {[
                a.seen_vehicle || null,
                found ? 'VIN' : null,
                odo ? `${Number(odo).toLocaleString()} mi` : null,
                a.exterior_color?.value ? `${a.exterior_color.value} paint` : null,
                sn.length ? `${sn.length} spoken note${sn.length > 1 ? 's' : ''}` : null,
                `${photosRef.current.length} photos`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </>
          ),
        },
      ];
      if (portraitNote) notes.push(portraitNote);
      if (vinWarn) notes.push({ kind: 'warn', icon: '⚠', html: vinWarn });
      if (!odo) notes.push({ kind: 'warn', icon: '⚠', html: 'Mileage not read from the video. Please enter it.' });
      if (vMissing.current.length)
        notes.push({
          kind: 'info',
          icon: 'ℹ',
          html: (
            <>
              <b>Filming tip</b>
              <br />
              Keep the entire vehicle in frame as you walk around it. Hold the camera steady for one second at each corner and when facing the front, rear, and
              each side. For the interior, turn the ignition on and pause briefly on the dashboard for mileage, and on the seats.
            </>
          ),
        });
      setVNotes(notes);
      setVDone(true);
      if (found && found.length === 17) {
        vstep('vin', 'run');
        onVin(found);
      } else {
        vstep('vin', 'err', 'VIN not readable in the video. Please type it below.');
        setAiState('done');
        setTimeout(() => {
          const el = document.getElementById('aq-vin');
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el?.focus();
        }, 100);
      }
    } catch (e) {
      setAiState('error');
      setAiErr((e as Error).message);
      setVsteps((s) => Object.fromEntries(Object.entries(s).map(([k, x]) => [k, x.st === 'run' ? { ...x, st: 'err' } : x])));
      setVNotes([{ kind: 'bad', icon: '⚠', html: (e as Error).message }]);
    }
  };

  /** video: once the VIN is known — compare with what was seen, and write the description */
  const videoAfterVin = async (d: Decoded) => {
    const a = aiRef.current;
    if (!a) return;
    const f = d.fields;
    vstep('vin', 'ok', `VIN found: ${[f.year, f.make, f.model].join(' ')}`);
    const seen = String(a.seen_vehicle || '').toLowerCase();
    const next = { ...a };
    next.vehicle_matches_vin =
      seen && f.make && !seen.includes(f.make.toLowerCase())
        ? { status: 'mismatch', note: `The video looks like a ${a.seen_vehicle}, but the VIN is a ${f.make} ${f.model}.` }
        : { status: 'match', note: '' };
    setAi(next);
    setAiState('running');
    const facts = {
      dealership: dealer, Year: f.year, Make: f.make, Model: f.model, Trim: f.trim, 'Body style': f.body, Engine: f.engine, Drivetrain: f.drive, 'Fuel type': f.fuel,
      'Exterior color': a.exterior_color?.value,
      Transmission: f.trans || a.transmission?.value || '',
      Features: (a.features || []).filter((x: any) => x.confidence !== 'low').map((x: any) => x.name),
    };
    try {
      const r = await aiApi<{ text: string }>('write-description', { facts });
      setAi({ ...aiRef.current, description: r.text });
    } catch {
      setAi({ ...aiRef.current, description: '' });
    }
    setAiState('done');
  };

  /* ---------------- the full form (opens by itself) ---------------- */
  const buildResults = () => {
    const d = decodedRef.current;
    const f: Record<string, string> = d?.fields || {};
    const a = aiRef.current;
    const y = youRef.current;
    const R: Res = { v: {}, src: {}, ev: {}, ok: {} };
    const set = (k: string, val: unknown, src: string, ev?: string) => {
      R.v[k] = val == null ? '' : String(val);
      R.src[k] = R.v[k] ? src : REQUIRED.includes(k) && ['vin', 'ai', 'unsure'].includes(src) ? 'miss' : '';
      if (ev) R.ev[k] = ev;
    };
    const aiSet = (k: string, x: any, fmt?: (v: any) => string) => {
      if (x && x.value != null && x.value !== '') set(k, fmt ? fmt(x.value) : x.value, x.confidence === 'high' ? 'ai' : 'unsure', x.evidence);
      else {
        R.v[k] = '';
        R.src[k] = REQUIRED.includes(k) ? 'miss' : '';
        R.ev[k] = x && x.evidence && x.evidence !== 'not visible' ? x.evidence : 'Not visible in the photos. Please enter it.';
      }
    };
    (['year', 'make', 'model', 'trim', 'vtype', 'body', 'engine', 'hp', 'fuel', 'drive', 'trans', 'doors', 'seats'] as const).forEach((k) => set(k, f[k], 'vin'));
    if (R.v.trim) R.v.trim = R.v.trim.toUpperCase();
    if (R.v.body) R.v.body = normBodyStyle(R.v.body);
    if (R.v.drive) R.v.drive = normDrive(R.v.drive);
    ['trim', 'trans', 'body'].forEach((k) => {
      if (!R.v[k]) R.ev[k] = d ? 'Not in the VIN record. Please choose it.' : 'Please choose it.';
    });
    set('vin', vinRef.current, 'you');
    // the dealer's own stock number: typed in, never generated
    R.v.stock = '';
    R.src.stock = 'miss';
    R.ev.stock = 'Enter your own stock number.';
    set('price', rawPrice(y.price), 'you');
    set('condition', y.condition, 'you');
    set('owners', y.owners, 'you');
    set('accidents', y.accidents, 'you');
    ['msrp', 'badge', 'mpg', 'tank'].forEach((k) => set(k, '', ''));
    // the dealership's default processing fee (Business details); the dealer can change it for this vehicle
    const defFee = defaultsRef.current.fee;
    set('fee', defFee, defFee ? 'auto' : '', defFee ? FEE_NOTE : undefined);
    const vinSafety = d?.safety || [];
    // the dealer's own notes win; otherwise the AI's short sentences about what it saw
    aiNotesRef.current = String(y.notes || '').trim() ? '' : String(a?.description || '').trim();
    if (a) {
      aiSet('ext', a.exterior_color);
      if (!R.v.trans && a.transmission?.value) aiSet('trans', a.transmission); // the VIN record often leaves it out
      aiSet('mileage', a.odometer_miles, (v) => String(v).replace(/[^0-9]/g, ''));
      const feats = (a.features || []).filter((x: any) => x.confidence !== 'low').map((x: any) => x.name);
      set('options', feats.join('\n'), feats.length ? 'ai' : '', (a.features || []).map((x: any) => `${x.name} (${x.evidence})`).join(' · '));
      const aiSafe: string[] = (a.safety_features || []).filter((x: any) => x.confidence !== 'low').map((x: any) => x.name);
      const safe = vinSafety.slice();
      aiSafe.forEach((n) => {
        if (!safe.some((s) => s.toLowerCase() === n.toLowerCase())) safe.push(n);
      });
      set('safety', safe.join('\n'), aiSafe.length ? 'ai' : safe.length ? 'vin' : '', vinSafety.length ? `${vinSafety.length} from the official VIN record${aiSafe.length ? `, ${aiSafe.length} seen in photos` : ''}` : '');
    } else {
      ['ext', 'mileage'].forEach((k) => {
        R.v[k] = '';
        R.src[k] = REQUIRED.includes(k) ? 'miss' : '';
        R.ev[k] = 'No AI reading. Please enter it.';
      });
      set('options', '', '');
      set('safety', vinSafety.join('\n'), vinSafety.length ? 'vin' : '');
    }
    // interior color and interior material (cloth, leather …): never from the VIN record, photos or video —
    // always the dealer's own choice
    R.v.int = '';
    R.src.int = 'miss';
    R.ev.int = 'Choose the interior color yourself. It is never filled in automatically.';
    R.v.itype = '';
    R.src.itype = '';
    R.ev.itype = 'Choose the interior material yourself. It is never filled in automatically.';
    // AI's "Photo 3" refers to the order sent; show the number the photo has now
    if (modeRef.current !== 'video' && sentIds.current.length)
      Object.keys(R.ev).forEach((k) => {
        if (R.ev[k])
          R.ev[k] = String(R.ev[k]).replace(/Photo (\d+)/gi, (m, n) => {
            const id = sentIds.current[Number(n) - 1];
            const i = photosRef.current.findIndex((p) => p.id === id);
            return i >= 0 ? `Photo ${i + 1}` : m;
          });
      });
    // the description in the dealership's format (it keeps up as the form is filled in)
    {
      const t = descFrom(R.v, aiNotesRef.current || y.notes || '');
      R.v.description = t;
      R.src.description = t ? 'auto' : 'miss';
      R.ev.description = t
        ? `Written from ${y.notes ? 'your notes' : aiNotesRef.current ? 'the VIN record and the photos' : 'the details above'}; price, mileage and fee update as you fill them in. Type in it to make it your own.`
        : 'Please write a short description.';
    }
    const name = [R.v.year, R.v.make, R.v.model, R.v.trim].filter(Boolean).join(' ');
    set('seoTitle', `${name} for sale | ${dealer}`, 'auto');
    set('slug', slugify(name), 'auto');
    // what the dealer already changed in the form stays as they typed it
    setRes((P) => {
      for (const k of touched.current) {
        if (!(k in P.v)) continue;
        R.v[k] = P.v[k];
        R.src[k] = P.src[k];
        if (P.ev[k] !== undefined) R.ev[k] = P.ev[k];
        else delete R.ev[k];
        if (P.ok[k]) R.ok[k] = true;
      }
      return R;
    });
  };

  // an automatic description keeps up with the details until the dealer types in it
  useEffect(() => {
    if (res.src.description !== 'auto' || touched.current.has('description')) return;
    const t = descFrom(res.v, aiNotesRef.current || you.notes || '');
    if (t && t !== res.v.description) setRes((R) => (R.src.description === 'auto' ? { ...R, v: { ...R.v, description: t } } : R));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res.v, res.src.description, you.notes]);

  // open the full form as soon as the VIN is decoded or AI has read the video
  useEffect(() => {
    if (decoded || (mode === 'video' && vDone) || mode !== 'video') setFormOpen(true);
  }, [decoded, vDone, mode]);
  // and keep it filled in: new VIN / AI results and the "Only you" answers flow in (changed fields are kept)
  useEffect(() => {
    if (formOpen) buildResults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, decoded, ai, aiState, you]);

  // duplicate VIN (exact, trimmed, upper-case) — the VIN typed at the top, or the one in the form once it is open
  const formVin = normVin(formOpen && touched.current.has('vin') ? res.v.vin : vin);
  useEffect(() => {
    if (formVin.length !== 17) {
      setDup(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => void checkVin(formVin, savedDraft || undefined).then((r) => live && setDup(r)), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [formVin, savedDraft]);
  // duplicate stock number (trimmed, case-insensitive) among the published vehicles: checked while typing
  const stockNow = String(res.v.stock || '').trim();
  useEffect(() => {
    if (!stockNow) {
      setStockDup(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => void checkStock(stockNow, savedDraft || undefined).then((r) => live && setStockDup(r)), 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [stockNow, savedDraft]);

  /* ---------------- results page ---------------- */
  const setField = (k: string, val: string) => {
    // price and history are the "Only you can answer these" answers: one value, shown in both places
    if (YOU_KEYS[k]) setYou((y) => ({ ...y, [YOU_KEYS[k]]: val }));
    else touched.current.add(k);
    setRes((R) => {
      const src = { ...R.src };
      const ev = { ...R.ev };
      const ok = { ...R.ok };
      if (src[k] === 'miss' && val.trim()) {
        src[k] = 'you';
        ev[k] = '';
      }
      if (src[k] === 'unsure') ok[k] = true; // touching it counts as checked
      return { v: { ...R.v, [k]: val }, src, ev, ok };
    });
  };

  /**
   * Mileage and stock number in "Only you can answer these": the same values as in the form below (one value, shown in
   * both places). What the dealer types there is theirs and is kept when AI finishes later.
   */
  const setOwn = (k: 'mileage' | 'stock', val: string) => {
    setField(k, val);
    setRes((R) => ({ ...R, src: { ...R.src, [k]: val.trim() ? 'you' : REQUIRED.includes(k) ? 'miss' : '' }, ev: { ...R.ev, [k]: '' } }));
  };

  const missingReq = (() => {
    const m = REQUIRED.filter((k) => !String(res.v[k] || '').trim());
    if (res.v.vin && res.v.vin.length !== 17 && !m.includes('vin')) m.push('vin');
    if (res.v.price && !(Number(res.v.price) > 0) && !m.includes('price')) m.push('price');
    if (photos.length === 0) m.push('photos');
    return m;
  })();
  const toCheck = Object.keys(res.src).filter((k) => res.src[k] === 'unsure' && !res.ok[k] && res.v[k]);
  const reqTotal = REQUIRED.length + 1;
  const reqDone = reqTotal - missingReq.length;

  const goField = (k: string) => {
    // a field under the closed "More Options" (incl. Online Search & Web Address): open it first, then scroll once it has opened
    const inMore = MORE_KEYS.includes(k) || SEO_KEYS.includes(k);
    const closed = inMore && !moreOpen;
    if (inMore) setMoreOpen(true);
    const go = () => {
      document.getElementById(`f-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => (document.getElementById(`r-${k}`) as HTMLElement | null)?.focus({ preventScroll: true }), 350);
    };
    if (closed) setTimeout(go, 320);
    else go();
  };

  const rewriteDesc = async () => {
    setRewriting(true);
    const facts: Record<string, unknown> = { dealership: dealer };
    ['year', 'make', 'model', 'trim', 'body', 'engine', 'fuel', 'drive', 'trans', 'ext', 'int', 'itype', 'condition', 'owners', 'accidents'].forEach((k) => {
      if (res.v[k]) facts[LABEL[k]] = res.v[k];
    });
    const miles = Number(String(res.v.mileage || '').replace(/[^0-9]/g, ''));
    if (miles > 0) facts.Mileage = `${miles.toLocaleString('en-US')} miles`;
    facts.Features = lines(res.v.options);
    facts['Safety features'] = lines(res.v.safety);
    if (you.notes) facts['Dealer notes'] = you.notes;
    try {
      const r = await aiApi<{ text: string }>('write-description', { facts });
      // the AI writes the sentences; the header, closing line, fee and spec line are added around them
      aiNotesRef.current = r.text;
      touched.current.delete('description');
      setRes((R) => ({ ...R, v: { ...R.v, description: descFrom(R.v, r.text) }, src: { ...R.src, description: 'auto' }, ev: { ...R.ev, description: '' } }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRewriting(false);
    }
  };

  const vehicleBody = (st: 'PUBLISHED' | 'DRAFT', images: string[]) => {
    const v = res.v;
    const feats = lines(v.options);
    if (v.itype && !feats.some((x) => x.toLowerCase().includes(v.itype.toLowerCase()))) feats.push(`${v.itype} seats`);
    const body: Record<string, unknown> = {
      status: st,
      year: v.year ? Number(v.year) : null,
      make: v.make, model: v.model, trim: v.trim, vehicleType: v.vtype, bodyStyle: v.body, condition: v.condition || 'Used',
      price: rawPrice(v.price), processingFee: v.fee, msrp: v.msrp, mileage: v.mileage, vin: String(v.vin || '').toUpperCase().trim(), stockNumber: v.stock, dealLabel: v.badge,
      exteriorColor: v.ext, interiorColor: v.int, transmission: v.trans, drivetrain: v.drive, fuelType: v.fuel, engine: v.engine, horsepower: v.hp,
      mpg: v.mpg, fuelTank: v.tank, doors: v.doors, seats: v.seats, owners: v.owners, accidents: v.accidents,
      description: v.description, features: feats, safetyFeatures: lines(v.safety),
      title: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '), metaTitle: v.seoTitle, images, featured: false,
    };
    if (String(v.slug || '').trim()) body.slug = slugify(v.slug);
    return body;
  };

  /**
   * Uploads the photos that are not on the server yet and returns every photo's address in the order shown
   * (first = cover). Photos uploaded for a draft are not uploaded again, so reordering after "Save as draft" is kept.
   */
  const uploadAll = async () => {
    const list = photosRef.current;
    const todo = list.filter((p) => !uploadedRef.current.has(p.id));
    if (todo.length) {
      let n = 0;
      const errors: string[] = [];
      setSaving(`Uploading photos (0 of ${todo.length})…`);
      setUpload({ done: 0, total: todo.length });
      try {
        // one photo per request, 6 at a time; the photos were already made smaller when they were picked
        await runPool(todo, UPLOAD_CONCURRENCY, async (p, k) => {
          const file = p.file instanceof File ? p.file : new File([p.file], `photo-${k + 1}.jpg`, { type: 'image/jpeg' });
          try {
            uploadedRef.current.set(p.id, await uploadPhoto(file, { optimize: false }));
          } catch (e) {
            errors.push((e as Error).message);
          }
          n++;
          setUpload({ done: n, total: todo.length });
          setSaving(`Uploading photos (${n} of ${todo.length})…`);
        });
      } finally {
        setUpload(null);
      }
      // photos that made it are kept (not uploaded again when trying once more)
      if (errors.length) throw new Error(errors.join('\n'));
      setPhotoDone({ n: todo.length, label: 'uploaded' });
    }
    return list.map((p) => uploadedRef.current.get(p.id)).filter((u): u is string => !!u);
  };

  // "Studio Background" on the photos (one dealership only, null for everyone else). A photo that is only in the browser
  // is uploaded for it; the new address is saved with the vehicle.
  const studioPhotos = () => photosRef.current.map((p) => ({ key: String(p.id), url: uploadedRef.current.get(p.id) || '', data: p.data }));
  const background = useStudioBackground({
    photos: studioPhotos(),
    disabled: !!saving,
    upload: async (key) => {
      const p = photosRef.current.find((x) => String(x.id) === key);
      if (!p) return '';
      const file = p.file instanceof File ? p.file : new File([p.file], 'photo.jpg', { type: 'image/jpeg' });
      const url = await uploadPhoto(file, { optimize: false });
      // rotated or removed while it was uploading: not this photo anymore
      if (!photosRef.current.some((x) => x.id === p.id && x.file === p.file)) return '';
      uploadedRef.current.set(p.id, url);
      return url;
    },
    swap: (from, to) => {
      const hit = photosRef.current.find((p) => uploadedRef.current.get(p.id) === from);
      if (!hit) return false;
      uploadedRef.current.set(hit.id, to);
      setPhotos(photosRef.current.map((p) => (p.id === hit.id ? { ...p, url: mediaUrl(to) } : p)));
      return true;
    },
    // a saved draft: the server may have made the studio cover itself after the save. Use it, never pay for it again
    sync: async () => {
      if (savedDraft) {
        const server: string[] = (await api(`/dealer/vehicles/${savedDraft}`)).images || [];
        if (server.length === sentImages.current.length) {
          const copy = new Map(sentImages.current.map((u, k) => [u, server[k]] as [string, string]));
          const changed = photosRef.current.filter((p) => {
            const now = uploadedRef.current.get(p.id) || '';
            const next = copy.get(now);
            if (!next || next === now) return false;
            uploadedRef.current.set(p.id, next);
            return true;
          });
          sentImages.current = server;
          if (changed.length) setPhotos(photosRef.current.map((p) => (changed.includes(p) ? { ...p, url: mediaUrl(uploadedRef.current.get(p.id) || '') } : p)));
        }
      }
      return studioPhotos();
    },
  });

  const save = async (st: 'PUBLISHED' | 'DRAFT') => {
    if (background?.busy) {
      toast.error(BUSY_MESSAGE);
      return;
    }
    // nothing is required to save or publish (no CarGurus checks): the details marked "Needs you" and photos can be
    // added later. Only something to recognise the vehicle by is needed.
    if (!res.v.make && !res.v.model && !res.v.vin) {
      toast.error('Enter at least a make, model or VIN.');
      goField('make');
      return;
    }
    // duplicate VIN: never saved twice (in the inventory or already sold)
    const finalVin = normVin(res.v.vin);
    const again = dup || (finalVin.length === 17 ? await checkVin(finalVin, savedDraft || undefined) : null);
    if (again && again.vehicle.id !== savedDraft) {
      setDup(again);
      toast.error(again.message);
      goField('vin');
      return;
    }
    // duplicate stock number: a published vehicle needs a stock number of its own (drafts may share one)
    if (st === 'PUBLISHED' && stockNow) {
      const taken = stockDup || (await checkStock(stockNow, savedDraft || undefined));
      if (taken) {
        setStockDup(taken);
        toast.error(taken.message);
        goField('stock');
        return;
      }
    }
    try {
      // the photos in the order shown here (drag / ◀ ▶ / ★): the first one is the cover everywhere
      let images: string[] = photosRef.current.length ? await uploadAll() : [];
      if (savedDraft) {
        // a draft was saved already: update it instead of making a second copy. The server may have swapped a photo
        // for its branded copy since then (same position): keep the server's copy of each photo, in the new order.
        setSaving('Saving…');
        const server: string[] = (await api(`/dealer/vehicles/${savedDraft}`)).images || [];
        if (server.length === sentImages.current.length) {
          const copy = new Map(sentImages.current.map((u, k) => [u, server[k]] as [string, string]));
          images = images.map((u) => copy.get(u) || u);
          // so the studio photo also survives the next "Update draft"
          if (background) photosRef.current.forEach((p, k) => uploadedRef.current.set(p.id, images[k]));
        }
      }
      setSaving(st === 'PUBLISHED' ? 'Publishing…' : 'Saving draft…');
      const walk = mode !== 'video' || publishVideo ? walkaroundId.current : '';
      const body = { ...vehicleBody(st, images), ...(walk ? { walkaroundId: walk } : {}) };
      const out = savedDraft ? await api(`/dealer/vehicles/${savedDraft}`, { method: 'PATCH', body }) : await api('/dealer/vehicles', { body });
      if (walk) walkaroundId.current = '';
      sentImages.current = images;
      void brandRun(); // the main photo gets the dealer's branding bands (when photo branding is on)
      if (st === 'DRAFT') {
        setSavedDraft(out.id);
        toast.ok('Saved as a draft. It isn’t on your website yet.');
        return;
      }
      toast.ok('Vehicle published');
      if (tenant?.features?.facebook === false) router.push('/dealer/inventory');
      else setFbVehicle({ ...body, ...out });
    } catch (e) {
      const msg = (e as Error).message;
      if (STOCK_TAKEN_RE.test(msg)) {
        setStockDup({ message: msg, vehicle: { id: '', name: '', status: 'PUBLISHED' } });
        goField('stock');
      }
      toast.error(msg);
    } finally {
      setSaving('');
    }
  };

  /* ---------------- decoded summary, save buttons, duplicate VIN ---------------- */
  /** fields filled in by the VIN record or AI (not by the dealer), in form order */
  const decodedKeys = SECTIONS.flatMap((sec) => sec[2].map((f) => f[0])).filter((k) => FILLED_BY[res.src[k]] && String(res.v[k] || '').trim());
  /** Add Manually: what the VIN decode filled in (not what the dealer typed), listed under the VIN */
  const vinKeys = decodedKeys.filter((k) => res.src[k] === 'vin');
  const emptyKeys = SECTIONS.flatMap((sec) => sec[2].map((f) => f[0])).filter((k) => !String(res.v[k] || '').trim());
  const aiBusy = aiState === 'running' || aiState === 'waiting';

  const saveButtons = (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <button type="button" className="btn draft" disabled={!!saving || !!dup} onClick={() => void save('DRAFT')}>
        {savedDraft ? 'Update draft' : 'Save as draft'}
      </button>
      <button type="button" className="btn pub" disabled={!!saving || !!dup || !!stockDup} title={dup ? dup.message : stockDup ? stockDup.message : undefined} onClick={() => void save('PUBLISHED')}>
        {saving ? (
          <>
            <span className="spin w" /> {saving}
          </>
        ) : (
          '✓ Publish vehicle'
        )}
      </button>
    </div>
  );

  const dupNote = dup ? (
    <NoteBox
      n={{
        kind: 'bad',
        icon: '⛔',
        html: (
          <>
            <b>{dup.message}</b> {dup.vehicle.name ? `(${dup.vehicle.name}) ` : ''}
            <Link href={`/dealer/inventory/${dup.vehicle.id}`} className="link">
              Open it
            </Link>
          </>
        ),
      }}
    />
  ) : null;

  /* ================================ render ================================ */
  const aiBar = (() => {
    const n = photos.length;
    if (mode === 'manual' || (status && !status.hasKey))
      return n ? <div className="ai-bar" style={{ background: '#F1F5F9', color: '#475569' }}>📷 {n} photo{n > 1 ? 's' : ''}. The first one is the cover. Drag to change the order.</div> : null;
    if (mode === 'video') return n ? <div className="ai-bar" style={{ background: '#F1F5F9', color: '#475569' }}>🎥 {n} photo{n === 1 ? '' : 's'} extracted from your video and arranged in the best order. Drag to reorder.</div> : null;
    if (!n) return null;
    if (!decoded) return <div className="ai-bar" style={{ background: '#F1F5F9', color: '#475569' }}>✨ AI will read and arrange the photos as soon as the VIN is found.</div>;
    if (aiState === 'waiting' || aiState === 'running')
      return (
        <div className="ai-bar" style={{ background: '#F1EDFF', color: '#5B3FD6' }}>
          <span className="spin" />
          AI is reading and arranging {n} photo{n > 1 ? 's' : ''}… you can carry on with step 3.
        </div>
      );
    if (aiState === 'error')
      return (
        <div className="note n-bad">
          <span>⚠</span>
          <span>
            {aiErr}{' '}
            <button type="button" className="link" onClick={() => void runAI()}>
              Try again
            </button>
          </span>
        </div>
      );
    if (aiState === 'done' && ai) {
      const m = ai.vehicle_matches_vin || {};
      return (
        <>
          {m.status === 'mismatch' && <NoteBox n={{ kind: 'bad', icon: '⚠', html: <><b>These photos may show a different vehicle than the VIN.</b> {m.note}</> }} />}
          <div className="ai-bar" style={{ background: '#E8F7EE', color: '#15803D' }}>
            ✓ Photos read{manualOrder.current ? '' : ' and arranged (best cover first)'} in {(aiMs / 1000).toFixed(1)} s. Drag, ◀ ▶ or ★ to change the order.
          </div>
          {n > 40 && <NoteBox n={{ kind: 'info', icon: 'ℹ', html: `AI read the first 40 photos; the other ${n - 40} are kept and placed at the end.` }} />}
        </>
      );
    }
    return null;
  })();

  const numMark = (n: number | string, ok: boolean) => <span className={`num${ok ? ' ok' : ''}`}>{ok ? '✓' : n}</span>;

  const fieldBox = (fd: FieldDef) => {
    const [k, label, req, tip, pre, suf, size, kind] = fd;
    const s = res.src[k];
    const val = res.v[k] || '';
    const cls = `fld${s === 'unsure' && !res.ok[k] ? ' unsure' : s === 'miss' ? ' miss' : ''}`;
    let input: React.ReactNode;
    if (OPT[k])
      input = (
        <ChoiceSelect id={`r-${k}`} value={val} options={OPT[k]} onChange={(x) => setField(k, x)} />
      );
    else if (k === 'price') input = <PriceInput id="r-price" value={val} onChange={(raw) => setField('price', raw)} placeholder="" />;
    else if (k === 'trim')
      input = (
        <>
          <input id="r-trim" list="r-trim-list" autoComplete="off" value={val} onChange={(e) => setField('trim', e.target.value)} />
          <datalist id="r-trim-list">
            {trimOptions(res.v.make, res.v.model).map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        </>
      );
    else if (kind === 'area') input = <textarea id={`r-${k}`} value={val} onChange={(e) => setField(k, e.target.value)} style={k === 'description' ? undefined : { minHeight: 90 }} />;
    else
      input = (
        <input
          id={`r-${k}`}
          value={val}
          onChange={(e) => setField(k, k === 'vin' ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') : e.target.value)}
          className={k === 'vin' ? 'mono' : undefined}
          maxLength={k === 'vin' ? 17 : undefined}
          inputMode={pre === '$' || suf ? 'decimal' : undefined}
        />
      );
    return (
      <div className={`f${size ? ` ${size}` : ''}`} id={`f-${k}`} key={k}>
        <div className="lr">
          <label className="lbl" htmlFor={`r-${k}`}>
            {label} {req ? <span className="req">*</span> : null}
          </label>
          <Tip label={label}>{tip}</Tip>
        </div>
        <div className={cls}>
          {pre ? <span className="pre">{pre}</span> : null}
          {input}
          {suf ? <span className="suf">{suf}</span> : null}
        </div>
        {k === 'stock' && stockDup && (
          <span className="ev" style={{ color: '#B91C1C', fontWeight: 600 }} role="alert">
            {stockDup.message}
          </span>
        )}
        {k === 'vin' && dup && (
          <span className="ev" style={{ color: '#B91C1C', fontWeight: 600 }} role="alert">
            {dup.message}
          </span>
        )}
        {k === 'description' && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" disabled={rewriting || !status?.hasKey} onClick={() => void rewriteDesc()}>
              {rewriting ? (
                <>
                  <span className="spin" /> Writing…
                </>
              ) : (
                '✨ Rewrite with the final details'
              )}
            </button>
            <span className="hint">It uses the details above, including your notes.</span>
          </div>
        )}
      </div>
    );
  };

  /** the photos card: step 2 of Photos & VIN, step 3 of the video (plain wording when AI is off: nothing reads them) */
  const photosCard = (n: number | string, at: 'top' | 'bottom' = 'top') => {
    const manual = mode === 'manual' || (mode === 'photos' && !!status && !status.hasKey);
    return (
                <div className={`card glow${mode === 'video' ? ' vmode' : ''}`} id={at === 'bottom' ? 'aq-photos-bottom' : 'aq-photos'}>
                  {!manual && (
                  <div className="hd">
                    {numMark(n, photos.length > 0)}
                    <div style={{ flex: 1 }}>
                      <h2>{mode === 'video' ? 'Photos From Your Video' : 'Photos'}</h2>
                      <p>AI detects mileage, colors, interior, and features from your uploads.</p>
                    </div>
                  </div>
                  )}
                  <div className="bd">
                    <div
                      className={`drop${dropOver === at || prep || upload ? ' over' : ''}`}
                      onDragEnter={(e) => {
                        if (!e.dataTransfer.types.includes('Files')) return;
                        e.preventDefault();
                        setDropOver(at);
                      }}
                      onDragOver={(e) => {
                        if (!e.dataTransfer.types.includes('Files')) return;
                        e.preventDefault();
                        setDropOver(at);
                      }}
                      onDragLeave={() => setDropOver('')}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDropOver('');
                        if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
                      }}
                      aria-busy={!!(prep || upload)}
                    >
                      {(prep || upload || photoDone) && (
                        <div style={{ alignSelf: 'stretch', width: '100%' }}>
                          <UploadProgress
                            done={(prep || upload)?.done ?? 0}
                            total={(prep || upload)?.total ?? 0}
                            label={upload ? 'Uploading photos' : 'Adding photos'}
                            finished={photoDone?.n ?? null}
                            finishedLabel={photoDone?.label}
                          />
                        </div>
                      )}
                      <b>Drag photos here</b>
                      <span style={{ color: '#526077' }}>or</span>
                      <label className={`btn${prep || upload ? ' off' : ''}`} aria-disabled={!!(prep || upload)}>
                        <input
                          type="file"
                          accept={PHOTO_ACCEPT}
                          multiple
                          className="sr"
                          disabled={!!(prep || upload)}
                          onChange={(e) => {
                            if (e.target.files) void addFiles(e.target.files);
                            e.target.value = '';
                          }}
                        />
                        Choose photos
                      </label>
                      <span className="hint">{manual ? 'Upload multiple photos at once.' : 'Upload multiple photos at once. AI puts them in the best order.'}</span>
                    </div>
                    {background?.bar}
                    <Thumbs
                      background={background}
                      photos={photos}
                      onChange={changePhotos}
                      pending={pendingPhotos}
                      busy={upload ? (p) => !uploadedRef.current.has(p.id) : undefined}
                      onRotated={(id) => uploadedRef.current.delete(id)}
                    />
                    {aiBar}
                  </div>
                </div>
    );
  };

  const vinCount = (
    <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 600, color: vin.length === 17 ? '#15803D' : '#526077' }}>{vin.length} / 17</span>
  );

  return (
    <div className="aq" ref={rootRef}>
      <style dangerouslySetInnerHTML={{ __html: AQ_CSS + ENTRY_CSS }} />

      <section>
          <div className="top">
            <div style={{ flex: '1 1 360px' }}>
              <Link href="/dealer/inventory" className="link backlink" aria-label="Back to Inventory">
                <span className="arr" aria-hidden>
                  ←
                </span>
                Inventory
              </Link>
              <h1 style={{ marginTop: 4 }}>Add a vehicle</h1>
              <p>
                {mode === 'manual'
                  ? 'Decode the VIN to fill in the details, then check and complete the form below.'
                  : 'Choose how: Photos & VIN, or one walkaround video. The VIN and AI fill in the details; check and complete the form below.'}
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
              {status && modeReady && mode !== 'manual' && (
                <span className={`chip ${status.hasKey ? 's-ok' : 's-miss'}`} style={{ fontSize: 12, padding: '4px 10px' }} title={status.model}>
                  {status.hasKey ? `✨ AI ready · ${status.model.split(' · ')[0]}` : 'AI is off'}
                </span>
              )}
              {formOpen && modeReady && saveButtons}
            </div>
          </div>
          <div className="wrap">
            <div className="col">
              {/* until ?mode= is read nothing below is drawn: no flash of the AI cards before Add Manually */}
              {modeReady && (
                <>
              {mode !== 'manual' && status && !status.hasKey && (
                <NoteBox
                  n={{
                    kind: 'warn',
                    icon: '⚠',
                    html: (
                      <>
                        <b>AI isn’t switched on for this portal yet.</b> The VIN lookup still works and you can fill in the form below yourself, but photos and videos can’t be read.
                        Ask your platform admin to add the AI key (GEMINI_API_KEY) to the server.
                      </>
                    ),
                  }}
                />
              )}

              {/* Add with AI: Photos & VIN | Walkaround Video (Add Manually has no mode cards) */}
              {mode !== 'manual' && (
              <div className="modes" role="group" aria-label="How do you want to add this vehicle?">
                <button type="button" className={`modeb${mode === 'photos' ? ' on' : ''}`} onClick={() => setMode('photos')}>
                  <span className="ic">📷</span>
                  <span>
                    <b style={{ fontSize: 15 }}>Photos &amp; VIN</b>
                    <br />
                    <span className="hint">Type or scan the VIN, upload photos, and review the form below.</span>
                  </span>
                </button>
                <button
                  type="button"
                  className={`modeb${mode === 'video' ? ' on' : ''}`}
                  onClick={() => setMode('video')}
                  disabled={!!status && !status.video}
                  title={status && !status.video ? 'Video needs Gemini, OpenRouter or Qwen as the AI.' : undefined}
                >
                  <span className="ic">🎥</span>
                  <span>
                    <b style={{ fontSize: 15 }}>Walkaround video</b> <span className="chip s-ai">Fastest</span>
                    <br />
                    <span className="hint">Step 1: Upload one video. AI captures the VIN, photos, mileage, and spoken details.</span>
                  </span>
                </button>
              </div>
              )}

              {/* VIDEO */}
              {mode === 'video' && (
                <div className="card">
                  <div className="hd">
                    {numMark(1, vDone)}
                    <div style={{ flex: 1 }}>
                      <h2>Walkaround video</h2>
                      <p>One short video around and inside the car. We take the photos, VIN and mileage from it.</p>
                    </div>
                  </div>
                  <div className="bd">
                    <div
                      className={`drop${vDrop ? ' over' : ''}`}
                      onDragEnter={(e) => {
                        e.preventDefault();
                        setVDrop(true);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setVDrop(true);
                      }}
                      onDragLeave={() => setVDrop(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setVDrop(false);
                        const f = Array.from<File>(e.dataTransfer.files).find((x) => x.type.startsWith('video/'));
                        if (f) void handleVideo(f);
                      }}
                    >
                      <b>Drop the video here</b>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button type="button" className="btn p" onClick={() => setVideoRecorderOpen(true)}>
                          🎥 Record video
                        </button>
                        <label className="btn">
                          <input
                            type="file"
                            accept="video/*"
                            className="sr"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) void handleVideo(f);
                            }}
                          />
                          Upload a video
                        </label>
                      </div>
                      <span className="hint">
                        {spin360?.enabled ? 'Video recording uses your phone’s camera.' : 'Video recording uses your phone’s camera. Your video stays on your device. Only still photos and voice notes are uploaded.'}
                      </span>
                    </div>
                    {spin360?.enabled && spin360.available && (
                      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
                        <input type="checkbox" checked={publishVideo} onChange={(e) => setPublishVideo(e.target.checked)} style={{ width: 18, height: 18, marginTop: 2, flexShrink: 0 }} />
                        <span>
                          <b>Show the 3D / 360° view and this video on your website</b>
                          <br />
                          <span className="hint">Visitors hear everything you say in the video. For the 360° view, walk one full circle around the outside first.</span>
                        </span>
                      </label>
                    )}
                    {Object.keys(vsteps).length > 0 && (
                      <div className="steps">
                        {VSTEPS.map(([k, t]) => {
                          const s = vsteps[k];
                          return (
                            <div key={k} className={`stp ${s?.st || ''}`}>
                              <span className="b">{s?.st === 'run' ? <span className="spin" style={{ width: 12, height: 12 }} /> : s?.st === 'ok' ? '✓' : s?.st === 'err' ? '!' : '•'}</span>
                              <span className="t">{s?.text || t}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {vNotes.map((n, i) => (
                      <NoteBox key={i} n={n} />
                    ))}
                  </div>
                  <LandscapeVideoRecorder
                    open={videoRecorderOpen}
                    onClose={() => setVideoRecorderOpen(false)}
                    onVideoReady={(f, snaps) => void handleVideo(f, snaps)}
                  />
                </div>
              )}

              {/* VIN */}
              <div className="card glow">
                {mode !== 'manual' && (
                <div className="hd">
                  {numMark(mode === 'video' ? 2 : 1, !!decoded)}
                  <div style={{ flex: 1 }}>
                    <h2>{mode === 'video' ? 'VIN (Found in Your Video)' : 'VIN'}</h2>
                    <p>
                      {mode === 'video'
                        ? 'Filled in from the VIN sticker in your video. Verify it here, or enter it manually.'
                        : 'Type or scan your VIN, and we’ll fill in most of your car’s details from the official US vehicle database.'}
                    </p>
                  </div>
                </div>
                )}
                <div className="bd">
                  <div className="f">
                    <div className="lr">
                      <label className="lbl" htmlFor="aq-vin">
                        VIN <span className="req">*</span>
                      </label>
                      <Tip label="the VIN">
                        The 17-character Vehicle Identification Number. Find it at the bottom of the windshield on the driver’s side, or on the driver’s door frame. It never contains I, O or Q.
                      </Tip>
                      {vinCount}
                    </div>
                    {mode === 'manual' ? (
                      <div className="vinrow">
                        <div className="fld vinfld">
                          <input
                            id="aq-vin"
                            className="mono"
                            maxLength={17}
                            autoComplete="off"
                            placeholder=""
                            value={vin}
                            onChange={(e) => onVin(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                decodeNow();
                              }
                            }}
                          />
                          {scanBtn}
                        </div>
                        <button type="button" className="btn p" onClick={decodeNow} disabled={vinBusy || vin.length !== 17}>
                          {vinBusy ? (
                            <>
                              <span className="spin w" /> Decoding…
                            </>
                          ) : decoded ? (
                            'Decode again'
                          ) : (
                            'Decode VIN'
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="fld vinfld">
                        <input id="aq-vin" className="mono" maxLength={17} autoComplete="off" placeholder="" value={vin} onChange={(e) => onVin(e.target.value)} />
                        {mode === 'photos' && scanBtn}
                      </div>
                    )}
                    {vinHint.text && (
                      <span className="hint" style={{ color: vinHint.color }}>
                        {vinHint.text}
                      </span>
                    )}
                  </div>
                  {vinBusy && (
                    <div className="ai-bar" style={{ background: '#EFF6FF', color: '#1E3A8A' }}>
                      <span className="spin" />
                      Looking up the VIN…
                    </div>
                  )}
                  {vinNotes.map((n, i) => (
                    <NoteBox key={i} n={n} />
                  ))}
                  {mode === 'manual' && decoded && !vinBusy && vinKeys.length > 0 && (
                    <div className="filled-line" role="status" aria-live="polite">
                      ✓ {vinKeys.length} field{vinKeys.length === 1 ? '' : 's'} filled — please confirm the details below.
                    </div>
                  )}
                  {dup && dupNote}
                </div>
              </div>

              {/* PHOTOS */}
              {mode !== 'video' || photos.length > 0 ? photosCard(mode === 'video' ? 3 : 2) : null}
              {mode !== 'video' && spin360?.enabled && (
                <div className="card">
                  <div className="bd [&>div]:mt-0 [&>div]:border-t-0 [&>div]:pt-0">
                    <Spin360Uploader key={`${mode}${savedDraft || ''}`} vehicleId={savedDraft || undefined} onWalkaround={(id) => (walkaroundId.current = id)} />
                  </div>
                </div>
              )}

              {/* ONLY YOU (Add Manually: these are in the form itself) */}
              {mode !== 'manual' && (
              <div className="card">
                <div className="hd">
                  {numMark(mode === 'video' ? (photos.length ? 4 : 3) : 3, Number(rawPrice(you.price)) > 0 && !!String(res.v.mileage || '').trim() && !!String(res.v.stock || '').trim())}
                  <div style={{ flex: 1 }}>
                    <h2>Only You Can Answer These</h2>
                    <p>AI won’t fill in the price, stock number, or vehicle history. If AI detects the mileage from your photos, verify it here.</p>
                  </div>
                </div>
                <div className="bd">
                  <div className="grid">
                    <div className="f">
                      <div className="lr">
                        <label className="lbl" htmlFor="aq-price">
                          Price <span className="req">*</span>
                        </label>
                        <Tip label="Price">The selling price buyers see, in US dollars. Must be more than $0.</Tip>
                      </div>
                      <div className="fld">
                        <span className="pre">$</span>
                        <PriceInput id="aq-price" placeholder="" value={you.price} onChange={(raw) => setYou({ ...you, price: raw })} />
                      </div>
                    </div>
                    <div className="f">
                      <div className="lr">
                        <label className="lbl" htmlFor="aq-mileage">
                          Mileage <span className="req">*</span>
                        </label>
                        <Tip label="Mileage">The odometer reading in miles (total miles, not the trip meter).</Tip>
                      </div>
                      <div className="fld">
                        <PriceInput id="aq-mileage" inputMode="numeric" placeholder="" value={res.v.mileage || ''} onChange={(raw) => setOwn('mileage', raw.replace(/[^0-9]/g, ''))} />
                        <span className="suf">mi</span>
                      </div>
                      {(res.src.mileage === 'ai' || res.src.mileage === 'unsure') && !!res.v.mileage && (
                        <span className="hint" style={{ color: '#5B3FD6' }}>
                          ✨ Mileage detected by AI from your {mode === 'video' ? 'video' : 'photos'}. Please verify it.
                        </span>
                      )}
                    </div>
                    <div className="f mfull">
                      <div className="lr">
                        <label className="lbl" htmlFor="aq-stock">
                          Stock number <span className="req">*</span>
                        </label>
                        <Tip label="Stock number">Your own stock number for this vehicle. It is never created automatically.</Tip>
                      </div>
                      <div className="fld">
                        <input id="aq-stock" autoComplete="off" placeholder="" value={res.v.stock || ''} onChange={(e) => setOwn('stock', e.target.value)} />
                      </div>
                      {stockDup && (
                        <span className="ev" style={{ color: '#B91C1C', fontWeight: 600 }} role="alert">
                          {stockDup.message}
                        </span>
                      )}
                    </div>
                    <div className="f mfull">
                      <div className="lr">
                        <span className="lbl">Condition</span>
                        <Tip label="Condition">Whether the vehicle is new or used. Controls which search filter it appears under.</Tip>
                      </div>
                      <div className="seg">
                        {['Used', 'New'].map((x) => (
                          <button key={x} type="button" className={`segb${you.condition === x ? ' on' : ''}`} onClick={() => setYou({ ...you, condition: x })}>
                            {x}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="f">
                      <div className="lr">
                        <label className="lbl" htmlFor="aq-owners">
                          Previous owners <span className="hint opt" style={{ fontWeight: 500 }}>(optional)</span>
                        </label>
                        <Tip label="Previous owners">How many people owned the vehicle before. Check the vehicle history report.</Tip>
                      </div>
                      <div className="fld">
                        <input id="aq-owners" inputMode="numeric" placeholder="" value={you.owners} onChange={(e) => setYou({ ...you, owners: e.target.value.replace(/[^0-9]/g, '') })} />
                      </div>
                    </div>
                    <div className="f">
                      <div className="lr">
                        <label className="lbl" htmlFor="aq-acc">
                          Accidents reported <span className="hint opt" style={{ fontWeight: 500 }}>(optional)</span>
                        </label>
                        <Tip label="Accidents reported">The number of accidents on the vehicle history report. Being honest here builds buyer trust.</Tip>
                      </div>
                      <div className="fld">
                        <input id="aq-acc" inputMode="numeric" placeholder="" value={you.accidents} onChange={(e) => setYou({ ...you, accidents: e.target.value.replace(/[^0-9]/g, '') })} />
                      </div>
                    </div>
                  </div>
                  <div className="f">
                    <div className="lr">
                      <label className="lbl" htmlFor="aq-notes">
                        Anything else you want buyers to know?
                      </label>
                      <span className="hint">(optional)</span>
                    </div>
                    <div className="fld">
                      <textarea id="aq-notes" style={{ minHeight: 70 }} placeholder="e.g. Clean title, full service records, new tires" value={you.notes} onChange={(e) => setYou({ ...you, notes: e.target.value })} />
                    </div>
                    <span className="hint">Only what you write here is shared—AI won’t add history details.</span>
                  </div>
                </div>
              </div>
              )}

              {!formOpen && (
                <div className="card" style={{ padding: '16px 20px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                  <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <b>{mode === 'video' ? 'Upload the walkaround video to start' : 'Enter the VIN to start'}</b>
                    <span className="hint">
                      {mode === 'video'
                        ? 'Once AI processes your video, your completed vehicle form opens here automatically.'
                        : 'The full vehicle form opens here by itself as soon as the VIN is decoded, already filled in. Nothing to click.'}
                    </span>
                  </div>
                  <button type="button" className="link" style={{ fontSize: 13 }} onClick={() => setFormOpen(true)}>
                    Fill in the form without a VIN lookup →
                  </button>
                </div>
              )}

              {/* ===================== DECODED FIELDS + THE FULL FORM ===================== */}
              {formOpen && (
                <>
                  {mode !== 'manual' && (
                  <div className="card" id="aq-decoded">
                    <div className="hd">
                      <span className={`num${decodedKeys.length ? ' ok' : ''}`}>{decodedKeys.length ? '✓' : '•'}</span>
                      <div style={{ flex: 1 }}>
                        <h2>
                          {decodedKeys.length} Field{decodedKeys.length === 1 ? '' : 's'} Decoded
                          {aiBusy ? ' · AI is still reading…' : ''}
                        </h2>
                        <p>
                          {decodedKeys.length ? 'Pre-filled using official VIN data and AI.' : 'Nothing filled in yet. Fill in the form below.'}{' '}
                          {emptyKeys.length ? `${emptyKeys.length} field${emptyKeys.length === 1 ? ' is' : 's are'} still empty.` : 'Every field has a value.'}
                        </p>
                      </div>
                      {aiBusy && <span className="spin" />}
                    </div>
                    {decodedKeys.length > 0 && (
                      <div className="bd">
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {decodedKeys.map((k) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => goField(k)}
                              title={`${LABEL[k]} — filled in from the ${FILLED_BY[res.src[k]] === 'AI' ? 'photos / video by AI' : 'official VIN record'}`}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 320, border: '1px solid #E5E9F0', borderRadius: 999, background: '#F8FAFC', padding: '4px 10px', fontSize: 12.5, cursor: 'pointer' }}
                            >
                              <b style={{ color: '#0F172A', whiteSpace: 'nowrap' }}>{LABEL[k]}</b>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  )}
              {mode !== 'manual' && !ai && !aiBusy && status?.hasKey !== false && (aiState === 'error' || photos.length > 0) && (
                    <NoteBox n={{ kind: 'warn', icon: '⚠', html: <><b>AI didn’t read the photos</b>{aiErr ? ` (${aiErr})` : ''}. Colors, interior and mileage need to be filled in by you.</> }} />
                  )}
              {ai?.vehicle_matches_vin?.status === 'mismatch' && (
                <NoteBox n={{ kind: 'bad', icon: '⚠', html: <><b>The photos may show a different vehicle than the VIN.</b> {ai.vehicle_matches_vin.note}</> }} />
              )}
              {ai?.vin_in_photo?.value && String(ai.vin_in_photo.value).replace(/\s/g, '').toUpperCase() !== vin && (
                <NoteBox n={{ kind: 'bad', icon: '⚠', html: <b>A VIN in the photos ({ai.vin_in_photo.value}) doesn’t match the one entered.</b> }} />
              )}
              {SECTIONS.map((sec, si) => {
                const keys = sec[2].map((f) => f[0]);
                const mi = sec[2].filter((f) => f[2] && missingReq.includes(f[0])).length;
                const ck = keys.filter((k) => toCheck.includes(k)).length;
                const isSpecs = sec[0] === 'Specifications';
                // the search fields are shown inside "More Options" of Specifications: no card of their own
                if (sec[0] === SEO_TITLE) return null;
                const seoSec = SECTIONS.find((x) => x[0] === SEO_TITLE);
                const moreFilled = isSpecs ? [...MORE_KEYS, ...SEO_KEYS].filter((k) => String(res.v[k] || '').trim()).length : 0;
                return (
                  <div className="card" key={si}>
                    <div className="hd">
                      {numMark(String.fromCharCode(65 + si), !mi)}
                      <div style={{ flex: 1 }}>
                        <h2>{sec[0]}</h2>
                        {sec[1] ? <p>{sec[1]}</p> : null}
                      </div>
                      <span className={`chip ${mi ? 's-miss' : ck ? 's-unsure' : 's-ok'}`}>{mi ? `${mi} Required` : ck ? `${ck} worth a look` : '✓ Complete'}</span>
                    </div>
                    <div className="bd">
                      {isSpecs ? (
                        <div className="grid">
                          {sec[2].filter((f) => !MORE_KEYS.includes(f[0])).map(fieldBox)}
                          <div className="more">
                            <button type="button" className="moreb" aria-expanded={moreOpen} aria-controls="aq-more-options" onClick={() => setMoreOpen(!moreOpen)}>
                              {moreOpen ? 'Fewer Options' : 'More Options'} <span className={`chev${moreOpen ? ' up' : ''}`} aria-hidden>▾</span>
                              {!moreOpen && moreFilled > 0 && <span className="hint">({moreFilled} filled)</span>}
                            </button>
                            <div id="aq-more-options" className={`aq-collapse${moreOpen ? ' on' : ''}`} aria-hidden={!moreOpen}>
                              <div>
                                <div className="grid" style={{ paddingTop: 14 }}>
                                  {sec[2].filter((f) => MORE_KEYS.includes(f[0])).map(fieldBox)}
                                </div>
                                {seoSec && (
                                  <div className="subsec">
                                    <h3>{seoSec[0]}</h3>
                                    {seoSec[1] ? <p className="hint">{seoSec[1]}</p> : null}
                                    <div className="grid">{seoSec[2].map(fieldBox)}</div>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="grid">{sec[2].map(fieldBox)}</div>
                      )}
                      {si === 3 && ai && (ai.visible_condition_notes || []).length > 0 && (
                        <NoteBox
                          n={{
                            kind: 'warn',
                            icon: '👀',
                            html: (
                              <>
                                <b>AI noticed (not added to the listing; your call):</b>
                                {ai.visible_condition_notes.map((x: { note: string; evidence: string }, i: number) => (
                                  <span key={i}>
                                    <br />
                                    {x.note} <i>({x.evidence})</i>
                                  </span>
                                ))}
                              </>
                            ),
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
                  {/* the same photos again (same photos, same order), so they can be added without scrolling back up */}
                  {(mode !== 'video' || photos.length > 0) && photosCard(mode === 'video' ? 3 : 2, 'bottom')}
                  <div className="card" style={{ padding: '16px 20px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                    <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <b>{dup ? dup.message : stockDup ? stockDup.message : savedDraft ? 'Saved as a draft' : missingReq.length ? `${missingReq.length} Field${missingReq.length > 1 ? 's' : ''} remaining` : 'Ready to publish'}</b>
                      <span className="hint">{dup ? 'Change the VIN to save this vehicle.' : stockDup ? 'Change the stock number to publish this vehicle.' : 'You can publish now and complete any remaining details later.'}</span>
                    </div>
                    {saveButtons}
                  </div>
                </>
              )}
                </>
              )}
            </div>
            {formOpen && modeReady && (
            <aside className="panel">
              <div className="card glow">
                <div className="bd" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0, fontSize: 16 }}>Ready to Publish?</h2>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="hint" style={{ fontSize: 13 }}>
                      Required details
                    </span>
                    <b>
                      {reqDone} of {reqTotal}
                    </b>
                  </div>
                  <div style={{ height: 8, borderRadius: 999, background: '#E5E9F0', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${Math.round((reqDone / reqTotal) * 100)}%`, background: missingReq.length ? '#2563EB' : '#16A34A', borderRadius: 999, transition: 'width .25s' }} />
                  </div>
                  {ai && aiMs > 0 && <span className="hint">✨ AI read the {mode === 'video' ? 'video' : 'photos'} in {(aiMs / 1000).toFixed(1)} s</span>}
                </div>
                <div style={{ borderTop: '1px solid #E5E9F0', padding: 12 }}>
                  {!missingReq.length ? (
                    <div className="note n-ok" style={{ margin: 4 }}>
                      <span>✓</span>
                      <span>
                        <b>All required details are filled.</b> You can publish now.
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="hint" style={{ color: '#B91C1C', padding: '4px 8px', fontWeight: 700, textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em' }}>
                        {missingReq.length} required field{missingReq.length === 1 ? '' : 's'} remaining
                      </div>
                      {missingReq.map((k) => (
                        <button key={k} type="button" className="miss-item" onClick={() => k !== 'photos' && goField(k)}>
                          <span className="dot" />
                          <span style={{ flex: 1, fontWeight: 500 }}>
                            {LABEL[k] || 'At least one photo'} <span className="req">*</span>
                          </span>
                          <span className="hint">Fill in →</span>
                        </button>
                      ))}
                    </>
                  )}
                  {toCheck.length > 0 && (
                    <>
                      <div className="hint" style={{ color: '#92400E', padding: '10px 8px 4px', fontWeight: 700, textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em' }}>
                        Worth a quick look ({toCheck.length})
                      </div>
                      <div className="hint" style={{ padding: '0 8px 6px' }}>
                        Low-confidence AI values — pre-filled for you; please review and update if needed.
                      </div>
                      {toCheck.map((k) => (
                        <button key={k} type="button" className="miss-item" onClick={() => goField(k)}>
                          <span className="dot warn" />
                          <span style={{ flex: 1, fontWeight: 500 }}>{LABEL[k]}</span>
                          <span className="hint">{String(res.v[k]).split('\n')[0].slice(0, 18)}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </div>
            </aside>
            )}
          </div>
        </section>

      <VinScannerModal open={scanOpen} onClose={() => setScanOpen(false)} onVin={onScanned} aiOn={!!status?.hasKey} />
      {background?.dialog}


      <FbPostModal
        vehicle={fbVehicle}
        onClose={() => {
          setFbVehicle(null);
          router.push('/dealer/inventory');
        }}
        intro={
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">✓ Published on your website. Post it on Facebook now?</div>
        }
      />
    </div>
  );
}
