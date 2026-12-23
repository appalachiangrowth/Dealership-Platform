/**
 * "Related vehicles" on vehicle pages, for every design (installed or future). The backend ranks the vehicles
 * (/public/feed?related=…: same make and type → same make → same type → closest price and year); here the carousel is
 * written into the server's HTML, so it is there for search engines and without JavaScript.
 *
 * Where it goes: an element with data-pa-related in the design's vehicle page; without one, right below the vehicle.
 * Single-page designs (no vehicle.html) draw their vehicle in the browser: there the script fills the same carousel.
 * Theme authors: --pa-rel-accent, --pa-rel-card, --pa-rel-line and --pa-rel-radius restyle it.
 */
import { h } from './php';
import type { FeedVehicle } from './vdp-ssr';

export const RELATED_LIMIT = 8;
/** put by markRelated below the vehicle; replaced or removed by fillRelated */
const MARK = '<!--pa-related-->';
const HOOK = /(<(div|section|aside)\b[^>]*\sdata-pa-related(?=[\s=>])[^>]*>)[\s\S]*?(<\/\2>)/i;
const BOX = /<(div|p)\b[^>]*>\s*Loading vehicle details\s*(?:…|\.\.\.|&hellip;)\s*<\/\1>\s*<\/div>/i;

const s = (v: unknown) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());
const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** before the vehicle is written into the page: remembers the place below it */
export function markRelated(html: string): string {
  if (HOOK.test(html)) return html;
  if (BOX.test(html)) return html.replace(BOX, (m) => m + MARK);
  return html;
}

const CSS =
  '.pa-rel{--g:18px;--n:4;box-sizing:border-box;width:100%;max-width:1320px;margin:0 auto;padding:clamp(28px,4vw,56px) clamp(16px,2.5vw,32px);text-align:left;font-size:16px;line-height:1.4;clear:both}' +
  '.pa-rel *{box-sizing:border-box}.pa-rel-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 0 18px}' +
  '.pa-rel h2.pa-rel-title{font-size:clamp(1.35rem,2.2vw,1.9rem);line-height:1.2;margin:0;padding:0;text-align:left}' +
  '.pa-rel-nav{display:flex;gap:8px;flex:none}.pa-rel-nav[hidden]{display:none}' +
  '.pa-rel-nav button{width:44px;height:44px;margin:0;padding:0;border:1px solid var(--pa-rel-line,color-mix(in srgb,currentColor 28%,transparent));border-radius:50%;background:transparent;color:inherit;display:grid;place-items:center;cursor:pointer}' +
  '.pa-rel-nav button:disabled{opacity:.35;cursor:default}.pa-rel-nav svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
  '.pa-rel ul.pa-rel-track{display:grid;grid-auto-flow:column;grid-auto-columns:calc((100% - (var(--n) - 1)*var(--g))/var(--n));gap:var(--g);list-style:none;margin:0;padding:4px 0 12px;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x proximity;scrollbar-width:thin}' +
  '.pa-rel li.pa-rel-item{display:flex;scroll-snap-align:start;margin:0;padding:0;list-style:none;min-width:0}.pa-rel li.pa-rel-item::before{content:none}' +
  '.pa-rel a.pa-rel-card{display:flex;flex-direction:column;width:100%;min-width:0;color:inherit;text-decoration:none;border:1px solid var(--pa-rel-line,color-mix(in srgb,currentColor 16%,transparent));border-radius:var(--pa-rel-radius,14px);overflow:hidden;background:var(--pa-rel-card,color-mix(in srgb,currentColor 5%,transparent));transition:border-color .2s}' +
  '.pa-rel a.pa-rel-card:hover{border-color:var(--pa-rel-accent,currentColor)}.pa-rel a:focus-visible,.pa-rel button:focus-visible,.pa-rel-track:focus-visible{outline:2px solid var(--pa-rel-accent,currentColor);outline-offset:2px}' +
  '.pa-rel-photo{display:grid;place-items:center;aspect-ratio:4/3;background:color-mix(in srgb,currentColor 8%,transparent);font-size:.8rem;overflow:hidden}.pa-rel-photo img{display:block;width:100%;height:100%;max-width:none;object-fit:cover;margin:0}' +
  '.pa-rel-body{display:flex;flex-direction:column;gap:6px;padding:14px 16px 16px;flex:1}.pa-rel-name{font-weight:700;overflow-wrap:anywhere}.pa-rel-meta{font-size:.86rem;opacity:.78}.pa-rel-price{margin-top:auto;padding-top:4px;font-size:1.1rem;font-weight:700;color:var(--pa-rel-accent,inherit)}' +
  '@media(max-width:1080px){.pa-rel{--n:3}}@media(max-width:780px){.pa-rel{--n:2}}@media(max-width:560px){.pa-rel{--n:1.25;--g:14px}}@media(prefers-reduced-motion:no-preference){.pa-rel-track{scroll-behavior:smooth}}';
/** the designs' own, less precise lists of other vehicles (and Velora's), while this carousel is shown */
const HIDE = '#apxVehicleContent .apx-related,#vdRelated,.similar-wrap.pa-rel-off,.vd-sim.pa-rel-off{display:none!important}';

/**
 * Card and section markup, once: this function also runs in the browser for single-page designs, so it uses nothing
 * from outside itself. e = HTML escape.
 */
const RENDER = `function(list,base,e){
var S=function(v){return v==null||typeof v==="object"?"":String(v).trim()},N=function(v){var x=S(v).replace(/[^0-9.]/g,"");return x&&isFinite(+x)?Math.round(+x).toLocaleString("en-US"):""};
var P=function(u){u=S(u);return !u||/^(https?:)?\\/\\//i.test(u)||u.charAt(0)==="/"?u:"/"+u.replace(/^\\.\\//,"")};
var li=list.map(function(v){
var n=[v.year,v.make,v.model,v.trim].map(S).filter(Boolean).join(" ")||S(v.title)||"Vehicle",m=[N(v.mileage)&&N(v.mileage)+" mi",S(v.trans),S(v.body)||S(v.type)].filter(Boolean).join(" \\u00b7 "),i=P(v.thumb);
var u=S(v.path)?"/"+base+"/"+encodeURIComponent(S(v.path)):"/vehicle.html?id="+encodeURIComponent(S(v.id));
return '<li class="pa-rel-item"><a class="pa-rel-card" href="'+e(u)+'"><span class="pa-rel-photo">'+(i?'<img src="'+e(i)+'" alt="'+e(n)+'" loading="lazy" decoding="async" width="600" height="450">':"Photo coming soon")+'</span><span class="pa-rel-body"><span class="pa-rel-name">'+e(n)+"</span>"+(m?'<span class="pa-rel-meta">'+e(m)+"</span>":"")+'<span class="pa-rel-price">'+(+N(v.price).replace(/,/g,"")>0?"$"+N(v.price):"Contact for price")+"</span></span></a></li>"}).join("");
var b=function(d,l,p){return '<button type="button" data-pa-rel="'+d+'" aria-label="'+l+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+p+'"/></svg></button>'};
return '<div class="pa-rel" role="region" aria-label="Related vehicles"><div class="pa-rel-head"><h2 class="pa-rel-title">Related vehicles</h2><div class="pa-rel-nav" hidden>'+b("-1","Previous vehicles","M15 5l-7 7 7 7")+b("1","Next vehicles","M9 5l7 7-7 7")+'</div></div><ul class="pa-rel-track" tabindex="0" aria-label="Related vehicles">'+li+"</ul></div>"}`;
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const render = new Function(`return (${RENDER})`)() as (list: FeedVehicle[], base: string, esc: (v: unknown) => string) => string;

/** arrows (shown only when there is more to see), and the carousel of single-page designs */
const RUNTIME = `(function(){if(window.__paRelated)return;window.__paRelated=1;var D=document,C=__CFG__,R=${RENDER};
function E(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function wire(){var l=D.querySelectorAll(".pa-rel");for(var i=0;i<l.length;i++)if(!l[i].__pa){l[i].__pa=1;one(l[i])}}
function one(b){var t=b.querySelector(".pa-rel-track"),n=b.querySelector(".pa-rel-nav"),x=n.querySelectorAll("button");
function up(){var m=t.scrollWidth-t.clientWidth;n.hidden=m<4;x[0].disabled=t.scrollLeft<4;x[1].disabled=t.scrollLeft>m-4}
n.addEventListener("click",function(e){var a=e.target.closest("button");if(a)t.scrollBy({left:+a.getAttribute("data-pa-rel")*t.clientWidth*.9})});
t.addEventListener("scroll",up,{passive:true});window.addEventListener("resize",up);window.addEventListener("load",up);up()}
wire();if(D.readyState==="loading")D.addEventListener("DOMContentLoaded",wire);
if(!C.spa||!window.fetch)return;
/* single-page designs: their own "similar vehicles" block is replaced while a vehicle is open */
var seen={},T=0;
function slug(){var m=location.pathname.match(/^\\/([^?#]+)\\/([^\\/]+)\\/?$/);return m&&m[1]===C.base?decodeURIComponent(m[2]):""}
function get(k){if(!seen[k]){var q=new URLSearchParams(location.search).get("tenant");seen[k]=fetch("/api/feed-public.php?related="+encodeURIComponent(k)+"&limit="+C.limit+(q?"&tenant="+encodeURIComponent(q):""),{credentials:"same-origin"}).then(function(r){return r.ok?r.json():null}).then(function(d){return d&&d.vehicles||[]}).catch(function(){delete seen[k];return[]})}return seen[k]}
function scan(){T=0;var k=slug(),b=D.querySelector(".similar-wrap,.vd-sim,[data-pa-related]");if(!k||!b)return;if(b.getAttribute("data-pa-for")===k)return;b.setAttribute("data-pa-for",k);
get(k).then(function(l){if(!l.length||!b.isConnected||slug()!==k)return;var own=b.hasAttribute("data-pa-related"),p=own?b:b.nextElementSibling;if(!own&&!(p&&p.hasAttribute("data-pa-rel-box"))){p=D.createElement("div");p.setAttribute("data-pa-rel-box","");b.parentNode.insertBefore(p,b.nextSibling)}
p.innerHTML=R(l,C.base,E);if(!own)b.classList.add("pa-rel-off");wire();try{D.dispatchEvent(new CustomEvent("pa:related",{detail:{vehicles:l}}))}catch(x){}})}
function soon(){if(!T)T=setTimeout(scan,120)}
soon();window.addEventListener("popstate",soon);if(window.MutationObserver)new MutationObserver(soon).observe(D.documentElement,{childList:true,subtree:true})})();`;

const script = (base: string, spa: boolean) => `<script data-pa data-pa-related-runtime>${RUNTIME.replace('__CFG__', () => js({ base, spa, limit: RELATED_LIMIT }))}</script>`;

/** the carousel in the server's HTML of a vehicle page; no vehicles = the page stays as the design made it */
export function fillRelated(html: string, vehicles: FeedVehicle[], base: string): string {
  if (!vehicles.length) return html.replace(MARK, '');
  const box = render(vehicles, base, h);
  const extra = `<style data-pa-related-style>${CSS}${HIDE}</style>`;
  if (HOOK.test(html)) return html.replace(HOOK, (_m, open: string, _t: string, close: string) => open + extra + box + close + script(base, false));
  const put = () => extra + box + script(base, false);
  if (html.includes(MARK)) return html.replace(MARK, put);
  // a design without a vehicle page: its links for search engines; the browser draws the carousel in the vehicle view
  if (html.includes('<div data-pa-vehicle>')) {
    const links = `<h2>Related vehicles</h2><ul>${vehicles.filter((v) => s(v.path)).map((v) => `<li><a href="/${h(base)}/${encodeURIComponent(s(v.path))}">${h([v.year, v.make, v.model, v.trim].map(s).filter(Boolean).join(' ') || s(v.title))}</a></li>`).join('')}</ul>`;
    return html.replace('<div data-pa-vehicle>', '<div data-pa-vehicle><!--pa-v-->').replace(/(<!--pa-v-->[\s\S]*?)(<\/div><script data-pa>)/, (_m, a: string, b: string) => a.replace('<!--pa-v-->', '') + links + b);
  }
  // an unknown layout: above the footer
  return /<footer\b/i.test(html) ? html.replace(/<footer\b/i, (m) => put() + m) : html;
}

/** single-page designs: the script on every page, because a vehicle can be opened from any view */
export const relatedSpaRuntime = (base: string) => `<style data-pa-related-style>${CSS}${HIDE}</style>${script(base, true)}`;
