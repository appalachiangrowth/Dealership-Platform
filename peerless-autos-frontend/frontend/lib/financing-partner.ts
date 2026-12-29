/**
 * Outside financing company of a dealership (Platform Admin › dealership › Settings › Financing company; theme-context
 * `financingPartner`). Works with every design that has the shared Financing & Trade-In component (data-ft-lender,
 * data-ft-open="financing"), so nothing of it is in a theme and theme updates never remove it:
 *   · the "Financing" menu shows this one company and opens the popup without a vehicle (data-ft-open: the design's own
 *     handler); the application page is only the link behind it, for designs without the popup script
 *   · the popup keeps the design's look (its colours and fonts) and shows only this: "Vehicle Financing", the company with
 *     "Apply for Financing" and its phone number, and the disclosure
 *   · every other financing button opens that same popup instead of the built-in form, so no inquiry is saved
 * Not set for a dealership: the page is returned exactly as it is.
 */
import { h } from './php';
import { injectHead } from './seo';
import { outsideScripts } from './spa';

export interface FinancingPartner {
  name: string;
  applyUrl: string;
  phone?: string;
  disclosure?: string;
}

const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** one or more lender links of the design next to each other (Financing One, Financing Two) */
const LENDER_LINKS = /<a\b[^>]*\sdata-ft-lender(?=[\s=>])[^>]*>[\s\S]*?<\/a>(?:\s*<a\b[^>]*\sdata-ft-lender(?=[\s=>])[^>]*>[\s\S]*?<\/a>)*/gi;

export function injectFinancingPartner(html: string, p?: FinancingPartner | null): string {
  if (!p || !p.name || !/^https:\/\//i.test(String(p.applyUrl || ''))) return html;
  const out = outsideScripts(html, (part) =>
    part.replace(LENDER_LINKS, (m) => {
      const cls = /^<a\b[^>]*\sclass=("[^"]*"|'[^']*')/i.exec(m);
      return `<a href="${h(p.applyUrl)}"${cls ? ` class=${cls[1]}` : ''} data-ft-lender data-ft-open="financing" target="_blank" rel="noopener noreferrer">${h(p.name)}</a>`;
    }),
  );
  const data = {
    n: p.name,
    u: p.applyUrl,
    t: String(p.phone || '').replace(/[^0-9+]/g, ''),
    x: String(p.disclosure || '').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean),
  };
  return injectHead(out, `<style id="pa-fin-css">${CSS}</style><script id="pa-fin">(function(P){${RUNTIME}})(${js(data)});</script>`);
}

/** colours, corners and fonts come from the design (--ft-…) */
const CSS = [
  'html.ft-modal-open .pa-mbar{z-index:100}', // Apex Drift on phones: its sticky header covered the popup's close button
  '.pa-fin{text-align:left}',
  '.pa-fin .pa-fin-h{margin:0 56px 24px 0!important;font-size:clamp(25px,3vw,32px);line-height:1.15;text-transform:none}',
  '.pa-fin-card{display:grid;gap:18px;padding:22px 24px;border-radius:var(--ft-radius-sm,14px);background:var(--ft-field,rgba(127,127,127,.1))}',
  '.pa-fin-card b{font:700 1.3rem/1.25 var(--ft-head,inherit);color:var(--ft-text,inherit);overflow-wrap:anywhere}',
  '.pa-fin a.pa-fin-go{display:flex;align-items:center;justify-content:center;gap:10px;min-height:54px;padding:12px 18px;border-radius:12px;background:var(--ft-accent,#2563eb);color:var(--ft-on-accent,#fff);font:700 1.05rem/1.2 var(--ft-font,inherit);text-align:center;text-decoration:none;transition:filter .2s}',
  '.pa-fin a.pa-fin-go:hover{filter:brightness(1.08)}',
  '.pa-fin a.pa-fin-tel{display:flex;align-items:center;justify-content:center;gap:9px;min-height:44px;color:var(--ft-accent-text,var(--ft-accent,inherit));font:700 1rem/1.3 var(--ft-font,inherit);text-align:center;text-decoration:none}',
  '.pa-fin a.pa-fin-tel:hover{text-decoration:underline;text-underline-offset:3px}',
  '.pa-fin a:focus-visible{outline:2px solid var(--ft-accent-text,var(--ft-accent,currentColor));outline-offset:3px}',
  '.pa-fin svg{flex:none;width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}',
  '.pa-fin-note{margin:26px 0 0;padding:22px 0 0;border-top:1px solid var(--ft-line,rgba(127,127,127,.3))}',
  '.pa-fin-note p,.pa-fin-note h3{margin:0;font:400 .98rem/1.55 var(--ft-font,inherit);letter-spacing:0;text-transform:none;color:var(--ft-muted,inherit)}',
  '.pa-fin-note h3{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-weight:700;color:var(--ft-text,inherit)}',
  '.pa-fin-note p+p{margin-top:14px}',
  // the close button on one line with the title
  '@media(min-width:641px){.ft-modal-panel:has(.pa-fin) .ft-modal-x{top:calc(clamp(24px,3vw,36px) - 3px);right:clamp(24px,3vw,36px)}}',
  '@media(max-width:640px){.pa-fin .pa-fin-h{margin-bottom:18px!important}.pa-fin-card{gap:14px;padding:18px 16px}.pa-fin-note{margin-top:20px;padding-top:18px}.ft-modal-panel:has(.pa-fin) .ft-modal-x{top:16px;right:16px}}',
].join('');

/**
 * In the browser: the design's scripts draw the popup, so its content is changed as soon as it appears (a mutation
 * callback runs before the browser paints, the built-in form is never seen). Links a design draws itself are fixed too.
 */
const RUNTIME = `
var D=document,A=' target="_blank" rel="noopener noreferrer"';
function E(s){return String(s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function note(){if(!P.x.length)return"";var o="",m=/^\\W*disclosure:\\s*/i.exec(P.x[0]),i,t;
for(i=0;i<P.x.length;i++){t=P.x[i];if(!i&&m){o+='<h3><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5.5M12 7.5v.01"/></svg>Disclosure:</h3>';t=t.slice(m[0].length)}if(t)o+="<p>"+E(t)+"</p>"}
return'<div class="pa-fin-note" role="note">'+o+"</div>"}
function whole(modal){return'<div class="ft-lenders pa-fin" data-pa-fin><h2 class="ft-h pa-fin-h"'+(modal?' id="ftTitle"':"")+'>Vehicle Financing</h2><div class="pa-fin-card"><b>'+E(P.n)+'</b><a class="pa-fin-go" href="'+E(P.u)+'"'+A+' aria-label="Apply for Financing with '+E(P.n)+' (opens in a new tab)">Apply for Financing <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18 18 6M8 6h10v10"/></svg></a>'
+(P.t?'<a class="pa-fin-tel" href="tel:'+E(P.t)+'" title="'+E(P.t)+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16.5v3a1.5 1.5 0 0 1-1.7 1.5A17 17 0 0 1 3 4.7 1.5 1.5 0 0 1 4.5 3h3A1.5 1.5 0 0 1 9 4.3c.1 1 .4 2 .7 2.9a1.5 1.5 0 0 1-.3 1.6L8 10.1a13 13 0 0 0 5.9 5.9l1.3-1.3a1.5 1.5 0 0 1 1.6-.3c.9.3 1.9.6 2.9.7a1.5 1.5 0 0 1 1.3 1.4z"/></svg>Contact '+E(P.n)+"</a>":"")+"</div>"+note()+"</div>"}
function links(){var as=D.querySelectorAll("a[data-ft-lender]"),seen=[];for(var i=0;i<as.length;i++){var a=as[i],box=a.closest("ul,.ags-dd-menu,[class*=menu]")||a.parentNode;if(seen.indexOf(box)>=0){a.parentNode.removeChild(a);continue}seen.push(box);
if(a.getAttribute("href")!==P.u)a.setAttribute("href",P.u);if(a.getAttribute("target")!=="_blank")a.setAttribute("target","_blank");if(a.getAttribute("rel")!=="noopener noreferrer")a.setAttribute("rel","noopener noreferrer");if(a.getAttribute("data-ft-open")!=="financing")a.setAttribute("data-ft-open","financing");if((a.textContent||"").indexOf(P.n)<0)a.textContent=P.n}}
function popup(){
var L=D.querySelectorAll(".ft-lenders:not([data-pa-fin])"),i,x;
for(i=0;i<L.length;i++)L[i].outerHTML=whole(!!L[i].closest(".ft-modal"));
var F=D.querySelectorAll('form[data-ft-form="financing"]');
for(i=0;i<F.length;i++){var m=F[i].closest(".ft-modal-body");x=whole(!!m);if(m)m.innerHTML=x;else F[i].outerHTML=x}}
function run(){links();popup()}
new MutationObserver(run).observe(D.documentElement,{childList:true,subtree:true});
D.addEventListener("DOMContentLoaded",run);window.addEventListener("load",run);
D.addEventListener("click",links,true);
`.trim();
