/**
 * Server-side content of vehicle pages (/inventory/<slug>) and blog articles (/blog/<slug>).
 *
 * The designs' pages arrive with "Loading vehicle details…" and draw the vehicle in the browser. Search engines then see
 * an empty page (Google: "Soft 404"). Here the real vehicle / article is written into the same place of the page, with
 * the design's own class names; the design's script draws over it a moment later with its buttons, forms and gallery,
 * so visitors get the same page as before, only sooner. No design files are changed and every installed version works.
 */
import { h } from './php';
import { isRichHtml, sanitizeRichHtml } from './rich-html';
import { hideCertified } from './site-extras';

export type FeedVehicle = Record<string, unknown>;
export interface SsrSite { name: string; phone: string; tel: string; /** address of the inventory page, e.g. "/inventory" */ inventory: string; blog: string }
export interface SsrPost { title: string; excerpt?: string | null; body?: string | null; category?: string | null; coverImage?: string | null; publishedAt?: string | null }

const s = (v: unknown) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => s(x && typeof x === 'object' ? (x as Record<string, unknown>).label || (x as Record<string, unknown>).name : x)).filter(Boolean) : []);
const photo = (u: string) => (/^(https?:)?\/\//i.test(u) || u.startsWith('/') ? u : '/' + u.replace(/^\.\//, ''));
const small = (u: string) => (/^\/uploads\/[^?#]+\.jpe?g$/i.test(u) ? `${u}?w=320` : u);
const whole = (v: unknown): string => {
  const n = Number(s(v).replace(/[^0-9.]/g, ''));
  return s(v) !== '' && Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '';
};

/** same rules as the designs: "2009 Toyota Tacoma DELUXE" */
export const vehicleTitle = (v: FeedVehicle) => [v.year, v.make, v.model, v.trim].map(s).filter(Boolean).join(' ') || s(v.title) || 'Vehicle listing';
const priceText = (v: FeedVehicle) => (whole(v.price) ? '$' + whole(v.price) : 'Contact for price');

/** the specification rows of the designs, in their order; empty ones are left out */
function specs(v: FeedVehicle): [string, string][] {
  const rows: [string, string][] = [
    ['Year', s(v.year)], ['Make', s(v.make)], ['Model', s(v.model)], ['Trim', s(v.trim)],
    ['Mileage', whole(v.mileage) && whole(v.mileage) + ' mi'], ['Condition', s(v.condition)], ['Body Style', s(v.body)], ['Vehicle Type', s(v.type)],
    ['Exterior Color', s(v.ext)], ['Interior Color', s(v.int)], ['Drivetrain', s(v.drivetrain)], ['Transmission', s(v.trans)], ['Engine', s(v.engine)],
    ['Horsepower', /^\d+$/.test(s(v.hp)) ? s(v.hp) + ' hp' : s(v.hp)], ['Fuel Type', s(v.fuel)], ['Fuel Economy', s(v.mpg)], ['Fuel Tank', s(v.tank)],
    ['Doors', s(v.doors)], ['Seats', s(v.seats)], ['Owners', s(v.owners)], ['Accidents', s(v.accidents)], ['Stock #', s(v.stock)], ['VIN', s(v.vin)],
  ];
  return rows.filter(([, val]) => val);
}

const paragraphs = (text: string) =>
  text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${h(p).replace(/\n/g, '<br>')}</p>`).join('');

type Parts = { v: FeedVehicle; site: SsrSite; title: string; imgs: string[]; ids: string; desc: string; feats: string[]; rows: [string, string][]; thumbs: string };

/** Apex Drift, Velocity, Launch Mode */
function apex(p: Parts): string {
  return (
    `<div class="apx-vehicle-detail apx-vehicle-detail-layout"><div class="apx-vehicle-gallery-column">` +
    (p.imgs.length ? `<div class="apx-gallery-main apx-vehicle-frame"><img decoding="async" fetchpriority="high" id="apxMainVehicleImage" src="${h(p.imgs[0])}" alt="${h(p.title)}"></div><div class="apx-gallery-thumbs" aria-label="Vehicle photos">${p.thumbs}</div>` : '') +
    `</div><div class="apx-vehicle-info-column"><div class="apx-vehicle-info-card"><div class="apx-breadcrumbs"><a href="/">Home</a> / <a href="${h(p.site.inventory)}">Inventory</a> / Vehicle details</div>` +
    `<p class="apx-eyebrow apx-listing-state">Current listing</p><h1 class="apx-detail-title">${h(p.title)}</h1><p class="apx-card-meta apx-vehicle-identifiers">${h(p.ids)}</p>` +
    `<div class="apx-vehicle-price-row"><div><span class="apx-price-label">Listed price</span><div class="apx-detail-price">${h(priceText(p.v))}</div></div><span class="apx-availability-pill is-available"><i></i>Available</span></div>` +
    `<p class="apx-spec-heading">Vehicle specifications</p><div class="apx-spec-grid apx-spec-grid-4">${p.rows.map(([k, val]) => `<div class="apx-spec-item${val.length > 16 ? ' is-wide' : ''}"><span>${h(k)}</span><b>${h(val)}</b></div>`).join('')}</div>` +
    `<div class="apx-actions apx-vehicle-actions">${p.site.tel ? `<a class="apx-btn" href="tel:${h(p.site.tel)}">Call ${h(p.site.phone)}</a>` : ''}<a class="apx-btn ghost" href="${h(p.site.inventory)}">Back to inventory</a></div></div>` +
    `<section class="apx-panel apx-vehicle-description"><div class="apx-description-heading"><p class="apx-section-kicker">THE DETAILS</p><h2>Vehicle description</h2><span class="apx-description-rule" aria-hidden="true"></span></div><div class="apx-editorial-copy">${p.desc}</div></section>` +
    (p.feats.length ? `<section class="apx-panel apx-vehicle-features"><div class="apx-description-heading"><p class="apx-section-kicker">EQUIPMENT</p><h2>Features &amp; options</h2><span class="apx-description-rule" aria-hidden="true"></span></div><ul class="apx-feature-list">${p.feats.map((f) => `<li>${h(f)}</li>`).join('')}</ul></section>` : '') +
    `</div></div>`
  );
}

/** Halcyon */
function halcyon(p: Parts): string {
  return (
    `<nav class="pg-crumbs vd-crumbs" aria-label="Breadcrumb"><a href="/">Home</a><i></i><a href="${h(p.site.inventory)}">Inventory</a><i></i><span>${h(p.title)}</span></nav><div class="vd-grid"><div class="vd-gallery">` +
    (p.imgs.length ? `<div class="vd-main" id="vdMain"><img decoding="async" fetchpriority="high" id="apxMainVehicleImage" src="${h(p.imgs[0])}" alt="${h(p.title)}"></div><div class="vd-thumbs" aria-label="Vehicle photos">${p.thumbs}</div>` : '') +
    `</div><div class="vd-info"><p class="vd-state">Current listing</p><h1 class="vd-title">${h(p.title)}</h1><p class="vd-ids">${h(p.ids)}</p>` +
    `<div class="vd-price"><div><small>Listed price</small><b>${h(priceText(p.v))}</b></div><span class="vd-pill"><i></i>Available</span></div>` +
    `<p class="vd-specs-head">Vehicle specifications</p><div class="vd-specs vd-specs-4">${p.rows.map(([k, val]) => `<div class="vd-spec${val.length > 16 ? ' is-wide' : ''}"><span>${h(k)}</span><b>${h(val)}</b></div>`).join('')}</div></div>` +
    `<section class="vd-panel vd-desc"><p class="pg-kicker">The details</p><h2>Vehicle description</h2><div class="vd-copy">${p.desc}</div></section>` +
    (p.feats.length ? `<section class="vd-panel vd-feats"><p class="pg-kicker">Equipment</p><h2>Features &amp; options</h2><ul class="vd-feat-list">${p.feats.map((f) => `<li>${h(f)}</li>`).join('')}</ul></section>` : '') +
    `</div>`
  );
}

/** Velora */
function velora(p: Parts): string {
  return (
    `<nav class="vd-crumbs" aria-label="Breadcrumb"><a href="/">Home</a>›<a href="${h(p.site.inventory)}">Inventory</a>›<b>${h(p.title)}</b></nav><div class="vd-top"><div>` +
    (p.imgs.length ? `<div class="vd-main"><img src="${h(p.imgs[0])}" alt="${h(p.title)}" fetchpriority="high"></div><div class="vd-thumbs">${p.thumbs}</div>` : '') +
    `</div><div class="vd-info"><p class="vd-brand">${h(s(p.v.make))}</p><h1>${h(p.title)}</h1><p class="vd-tag">${h(p.ids)}</p><div class="vd-price"><b>${h(priceText(p.v))}</b><span>Available</span></div><div class="vd-desc">${p.desc}</div></div></div>` +
    `<div class="vd-body"><div>${p.feats.length ? `<section class="vd-card"><h2>Features &amp; Options</h2><ul class="vd-hl">${p.feats.map((f) => `<li>${h(f)}</li>`).join('')}</ul></section>` : ''}` +
    `<section class="vd-card"><h2>Vehicle Specifications</h2><table class="vd-spec">${p.rows.map(([k, val]) => `<tr><td>${h(k)}</td><td>${h(val)}</td></tr>`).join('')}</table></section></div></div>`
  );
}

/** designs without a vehicle page of their own (the vehicle opens as a view of the home page): plain, no classes */
function plain(p: Parts): string {
  return (
    `<h1>${h(p.title)}</h1><p>${h(p.ids)}</p><p>${h(priceText(p.v))}</p>${p.imgs.map((u, i) => `<img src="${h(small(u))}" alt="${h(`${p.title} photo ${i + 1}`)}" loading="lazy">`).join('')}` +
    `<ul>${p.rows.map(([k, val]) => `<li>${h(k)}: ${h(val)}</li>`).join('')}</ul><h2>Vehicle description</h2>${p.desc}${p.feats.length ? `<h2>Features &amp; options</h2><ul>${p.feats.map((f) => `<li>${h(f)}</li>`).join('')}</ul>` : ''}<p><a href="${h(p.site.inventory)}">Inventory</a></p>`
  );
}

/**
 * Runs right after the content: the design's script replaces it. When that script cannot reach the vehicle data (a search
 * engine, a bad connection) it writes "Content could not be loaded" — then the content comes back. The page keeps the
 * title from SEO & URLs (the designs' scripts set a shorter one).
 */
const KEEP =
  '<script data-pa>(function(){var c=document.currentScript,b=c&&c.parentNode;if(!b||!window.MutationObserver)return;b.removeChild(c);var H=b.innerHTML,T=document.title,n=0;' +
  'new MutationObserver(function(){var t=b.textContent||"";if(t.length<600&&/could not be loaded/i.test(t)&&n++<2)b.innerHTML=H;if(T&&document.title!==T)document.title=T}).observe(b,{childList:true})})();</script>';

const LOADING_VEHICLE = /<(div|p)\b([^>]*)>\s*Loading vehicle details\s*(?:…|\.\.\.|&hellip;)\s*<\/\1>/i;
const LOADING_ARTICLE = /<(div|p)\b[^>]*>\s*Loading article\s*(?:…|\.\.\.|&hellip;)\s*<\/\1>/i;

export function ssrVehicle(html: string, raw: FeedVehicle, site: SsrSite): string {
  const v = hideCertified({ ...raw });
  const title = vehicleTitle(v);
  const imgs = (Array.isArray(v.images) ? v.images : []).map(s).filter(Boolean).map(photo);
  const parts: Parts = {
    v, site, title, imgs,
    ids: [s(v.stock) && 'STOCK ' + s(v.stock), s(v.vin) && 'VIN ' + s(v.vin)].filter(Boolean).join(' · '),
    desc: paragraphs(s(v.description)) || `<p>Contact ${h(site.name || 'the dealership')} for more details about this vehicle, its history and current availability.</p>`,
    feats: [...new Set([...list(v.features), ...list(v.safety)])],
    rows: specs(v),
    thumbs: '',
  };
  const m = html.match(LOADING_VEHICLE);
  if (m) {
    const look = /\bapx-/.test(m[2]) ? 'apex' : /\bvx-/.test(m[2]) ? 'velora' : 'halcyon';
    const cls = look === 'apex' ? 'apx-vehicle-thumb' : look === 'halcyon' ? 'vd-thumb' : '';
    parts.thumbs = imgs.map((u, i) => `<button${cls ? ` class="${cls}"` : ''} type="button" aria-label="View photo ${i + 1}"><img decoding="async" src="${h(small(u))}" alt="${h(`${title} photo ${i + 1}`)}" loading="lazy"></button>`).join('');
    return html.replace(LOADING_VEHICLE, () => (look === 'apex' ? apex(parts) : look === 'velora' ? velora(parts) : halcyon(parts)) + KEEP);
  }
  // the design opens the vehicle itself as soon as its script runs: this copy is taken away before it is ever painted
  const block = `<div data-pa-vehicle>${plain(parts)}</div><script data-pa>(function(){var c=document.currentScript,p=c&&c.previousElementSibling;if(p)p.parentNode.removeChild(p)})();</script>`;
  return /<body\b[^>]*>/i.test(html) ? html.replace(/<body\b[^>]*>/i, (b) => b + block) : html;
}

export function ssrArticle(html: string, p: SsrPost, site: SsrSite): string {
  const title = s(p.title);
  if (!title || !LOADING_ARTICLE.test(html)) return html;
  const body = s(p.body);
  const text = isRichHtml(body) ? `<div class="pa-article">${sanitizeRichHtml(body)}</div>` : paragraphs(body);
  const cover = s(p.coverImage) ? `<img src="${h(photo(s(p.coverImage)))}" alt="${h(title)}" style="max-width:100%;height:auto">` : '';
  const lead = s(p.excerpt);
  // the headline in the page's hero; a design without one gets it in the article
  const hero = /(<h1\b[^>]*>)\s*Loading article\s*(?:…|\.\.\.|&hellip;)\s*(<\/h1>)/i;
  const inHero = hero.test(html);
  let out = html.replace(LOADING_ARTICLE, () => `${inHero ? '' : `<h1>${h(title)}</h1>`}${cover}${text || `<p>${h(lead)}</p>`}<p><a href="${h(site.blog)}">All articles</a></p>${KEEP}`);
  out = out.replace(hero, (_m, a: string, b: string) => a + h(title) + b);
  if (lead) out = out.replace(/(<p\b[^>]*\bid="(?:apxDynamicHeroText|bpLead)"[^>]*>)[^<]*(<\/p>)/i, (_m, a: string, b: string) => a + h(lead) + b);
  return out;
}
