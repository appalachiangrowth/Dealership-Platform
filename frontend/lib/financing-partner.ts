/**
 * Outside financing company of a dealership (Platform Admin › dealership › Settings › Financing company; theme-context
 * `financingPartner`). Works with every design that has the shared Financing & Trade-In component (data-ft-lender,
 * data-ft-open="financing"), so nothing of it is in a theme and theme updates never remove it:
 *   · the "Financing" menu shows this one company and opens the popup without a vehicle (data-ft-open: the design's own
 *     handler); the application page is only the link behind it, for designs without the popup script
 *   · "Apply for Financing" on a vehicle keeps its popup (vehicle card, look) and lists only this company, with where to
 *     send documents, the company's phone number and the disclosure
 *   · every other financing button opens that same popup instead of the built-in form, so no inquiry is saved
 * Not set for a dealership: the page is returned exactly as it is.
 */
import { h } from './php';
import { injectHead } from './seo';
import { outsideScripts } from './spa';

export interface FinancingPartner {
  name: string;
  applyUrl: string;
  documentEmails?: string[];
  documents?: string;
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
    e: (p.documentEmails || []).filter(Boolean),
    d: p.documents || 'documents',
    t: String(p.phone || '').replace(/[^0-9+]/g, ''),
    x: String(p.disclosure || '').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean),
  };
  return injectHead(out, `<style id="pa-fin-css">${CSS}</style><script id="pa-fin">(function(P){${RUNTIME}})(${js(data)});</script>`);
}

/** :where() = only for designs without their own style for the company list; the pa-fin-… parts are ours */
const CSS = [
  ':where(.ft-lender-list){display:grid;gap:12px}',
  ':where(.ft-lender){display:flex;align-items:center;gap:14px;padding:14px;border:1px solid rgba(127,127,127,.3);border-radius:14px;color:inherit;text-decoration:none}',
  ':where(.ft-lender-mono){flex:none;display:grid;place-items:center;width:46px;height:46px;border-radius:12px;background:var(--ft-accent,#2563eb);color:var(--ft-on-accent,#fff);font-weight:800}',
  ':where(.ft-lender-txt){flex:1;min-width:0;display:grid;gap:3px}',
  ':where(.ft-lender-go){flex:none;display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:999px;background:var(--ft-accent,#2563eb);color:var(--ft-on-accent,#fff);font-weight:700}',
  ':where(.ft-lender-go svg,.ft-lender-foot svg){flex:none;width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2.2}',
  ':where(.ft-lender-foot){display:flex;gap:9px;margin:18px 0 0;font-size:.82rem;line-height:1.5}',
  '.pa-fin-docs{display:flex;flex-wrap:wrap;align-items:center;gap:12px 16px;margin:12px 0 0;padding:14px;border:1px dashed var(--ft-line,rgba(127,127,127,.35));border-radius:var(--ft-radius-sm,14px);color:var(--ft-text,inherit)}',
  '.pa-fin-docs p{flex:1 1 240px;min-width:0;margin:0;font-size:.86rem;line-height:1.5;color:var(--ft-muted,inherit)}',
  '.pa-fin-docs p b{color:var(--ft-text,inherit)}',
  '.pa-fin-docs p b.pa-fin-docs-t{display:block;font-size:.95rem}',
  '.ft-lender-foot a[href^="tel:"]:last-child{white-space:nowrap}',
  'html.ft-modal-open .pa-mbar{z-index:100}', // Apex Drift on phones: its sticky header covered the popup's close button
  '.pa-fin-mail{flex:none;display:inline-flex;align-items:center;gap:7px;padding:10px 15px;border:1px solid var(--ft-accent,currentColor);border-radius:var(--ft-btn-radius,999px);color:var(--ft-text,inherit);font-size:.82rem;font-weight:700;text-decoration:none;white-space:nowrap}',
  '.pa-fin-mail:hover,.pa-fin-mail:focus-visible{background:var(--ft-accent,#2563eb);color:var(--ft-on-accent,#fff)}',
  '.pa-fin-mail svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
  '.pa-fin-note{margin:14px 0 0;padding:12px 14px;border-radius:var(--ft-radius-sm,14px);background:var(--ft-field,rgba(127,127,127,.1))}',
  '.pa-fin-note p{margin:0;font-size:.8rem;line-height:1.55;color:var(--ft-muted,inherit)}',
  '.pa-fin-note p+p{margin-top:8px}',
].join('');

/**
 * In the browser: the design's scripts draw the popup, so its content is changed as soon as it appears (a mutation
 * callback runs before the browser paints, the built-in form is never seen). Links a design draws itself are fixed too.
 * E-mail links: phones and tablets open their mail app; computers open a new Gmail message in the Google account signed in
 * to the browser (most have no mail app set up, so a mailto: link does nothing there).
 */
const RUNTIME = `
var D=document,A=' target="_blank" rel="noopener noreferrer"';
function E(s){return String(s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function mono(){var w=P.n.replace(/[^A-Za-z0-9 ]/g," ").split(/\\s+/).filter(Boolean);return((w[0]||"?").charAt(0)+(w[1]||(w[0]||"").slice(1)||"").charAt(0)).toUpperCase()}
var N=navigator,PH=/Android|iPhone|iPad|iPod|Mobile/i.test(N.userAgent)||(/Mac/.test(N.platform||"")&&N.maxTouchPoints>1);
function mail(to){return PH?'href="mailto:'+E(to.map(function(x){return encodeURIComponent(x).replace(/%40/g,"@")}).join(","))+'"':'href="'+E("https://mail.google.com/mail/?view=cm&fs=1&tf=1&to="+encodeURIComponent(to.join(",")))+'"'+A}
function parts(){
return'<div class="ft-lender-list" role="list"><a class="ft-lender" role="listitem" href="'+E(P.u)+'"'+A+' aria-label="Apply with '+E(P.n)+' (opens in a new tab)"><span class="ft-lender-mono" aria-hidden="true">'+E(mono())+'</span><span class="ft-lender-txt"><b class="ft-lender-n">'+E(P.n)+'</b><small>Secure online application \\u00b7 opens in a new tab</small></span><span class="ft-lender-go">Apply <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span></a></div>'
+(P.e.length?'<div class="pa-fin-docs"><p><b class="pa-fin-docs-t">Send your documents</b>Email your <b>'+E(P.d)+'</b> to '+E(P.n)+'.</p><a class="pa-fin-mail" '+mail(P.e)+'><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>Email Documents</a></div>':"")
+'<p class="ft-lender-foot"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg><span>Your application goes directly to the company you choose.'+(P.t?' Questions? <a href="tel:'+E(P.t)+'">Call '+E(P.n)+'</a>':"")+'</span></p>'
+(P.x.length?'<div class="pa-fin-note" role="note">'+P.x.map(function(t){return"<p>"+E(t)+"</p>"}).join("")+"</div>":"")}
function whole(veh,modal){return'<div class="ft-lenders" data-pa-fin><p class="ft-kicker">Vehicle financing</p><h2 class="ft-h"'+(modal?' id="ftTitle"':"")+'>Choose your <em>financing company</em></h2><p class="ft-muted">Select our financing partner below to start your application.</p>'+(veh?veh.outerHTML:"")+'<p class="ft-lender-label">Our financing partners</p>'+parts()+"</div>"}
function links(){var as=D.querySelectorAll("a[data-ft-lender]"),seen=[];for(var i=0;i<as.length;i++){var a=as[i],box=a.closest("ul,.ags-dd-menu,[class*=menu]")||a.parentNode;if(seen.indexOf(box)>=0){a.parentNode.removeChild(a);continue}seen.push(box);
if(a.getAttribute("href")!==P.u)a.setAttribute("href",P.u);if(a.getAttribute("target")!=="_blank")a.setAttribute("target","_blank");if(a.getAttribute("rel")!=="noopener noreferrer")a.setAttribute("rel","noopener noreferrer");if(a.getAttribute("data-ft-open")!=="financing")a.setAttribute("data-ft-open","financing");if((a.textContent||"").indexOf(P.n)<0)a.textContent=P.n}}
function popup(){
var L=D.querySelectorAll(".ft-lenders:not([data-pa-fin])"),i,x;
for(i=0;i<L.length;i++)L[i].outerHTML=whole(L[i].querySelector(".ft-veh"),!!L[i].closest(".ft-modal"));
var F=D.querySelectorAll('form[data-ft-form="financing"]');
for(i=0;i<F.length;i++){var m=F[i].closest(".ft-modal-body");x=whole(F[i].querySelector(".ft-veh"),!!m);if(m)m.innerHTML=x;else F[i].outerHTML=x}}
function run(){links();popup()}
new MutationObserver(run).observe(D.documentElement,{childList:true,subtree:true});
D.addEventListener("DOMContentLoaded",run);window.addEventListener("load",run);
D.addEventListener("click",links,true);
`.trim();
