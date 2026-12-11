/**
 * Storefront touches for EVERY design (built-in and uploaded theme ZIPs alike), without editing any theme file.
 *
 * Put into the <head> of every public page (next to the trade-in photo uploader, app/[[...path]]/route.ts › finishHtml).
 * Everything finds its targets by what visitors see (button and heading text), so it works with designs that do not
 * exist yet, and also when a single-page design draws its pages later (a MutationObserver looks again).
 *
 *  1. Inventory filters: hides any "Apply Filters" button that sits in a filter bar (Reset Filters stays). Results
 *     follow the fields instead: typing (≈0.4 s after the last key) and changing a dropdown run the design's own
 *     filter — its submit / click handler is called while a guard stops the browser leaving the page. Designs that
 *     already filter as you type are detected (the page redraws on its own) and left alone. If nothing reacts (a
 *     plain HTML form that needs a page load), the Apply button is shown again: nothing ever stops working.
 *  2. Vehicle page on phones (≤ 900 px, only when the layout really stacks into one column): the "Interested in this
 *     vehicle?" inquiry card is moved below "Vehicle description" / "Features & options". It goes back to its own
 *     place as soon as the screen is wider again, so the desktop layout is never touched.
 *  3. "Ask about this vehicle" (and "Request info", "Check availability", "Inquire now") buttons/links: when the page
 *     has its own inquiry form, they scroll smoothly to it (below any fixed/sticky header) and put the cursor in its
 *     first field — instead of opening /contact. Pages without the form keep the normal link.
 *  4. US English: UK spellings and UK dealer words in the page's visible text become US ones (tyres → tires,
 *     enquiry → inquiry, part exchange → trade-in …), on the server and for text drawn later — see lib/us-english.ts
 *     (switch off on its own with US_ENGLISH=off).
 *
 * Switch off with STOREFRONT_UX=off.
 */

import { US_ENGLISH_RUNTIME, usEnglishHtml } from '@/lib/us-english';

const CSS = '[data-pa-apply]{display:none!important}';

const RUNTIME = String.raw`(function(){
if(window.__paStorefrontUx)return;window.__paStorefrontUx=1;
var D=document,MOBILE="(max-width: 900px)";
var APPLY=/^\s*apply\s*filters?\b/i;
var ASK=/ask\s*about\s*(this|the)\s*(vehicle|car|truck|suv|van)|request\s*(more\s*)?info(rmation)?\b|check\s*availability|^\s*inquire(\s*now)?\s*\W*$/i;
var INQ=/interested\s*in\s*(this|the)\s*(vehicle|car|truck|suv|van)|ask\s*about\s*(this|the)\s*(vehicle|car|truck|suv|van)|inquire\s*about\s*this|vehicle\s*inquiry/i;
var DET=/^\s*(vehicle\s*)?(description|features?(\s*(&|and)\s*options)?|options|equipment|specifications?|specs|overview|highlights)\s*$/i;
function txt(e){return String((e&&(e.innerText||e.textContent))||"").replace(/\s+/g," ").trim()}
function lab(e){return txt(e)||String(e.value||e.getAttribute("aria-label")||"").trim()}
function cs(e){try{return getComputedStyle(e)}catch(x){return null}}

/* ---------- 1. inventory: no "Apply Filters", results follow the fields ---------- */
var bars=[],muts=[],ownMut=0;
function fieldOf(t){return t&&t.matches&&t.matches("select,input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=checkbox]):not([type=radio]),input[type=checkbox],input[type=radio]")}
function barOf(btn){var f=btn.form||btn.closest("form");if(f&&f.querySelector("select,input"))return f;var p=btn.parentElement;for(var i=0;p&&i<5;i++,p=p.parentElement)if(p.querySelector("select,input[type=search],input[type=text],input:not([type])"))return p;return null}
function safeBtn(b){if(b.tagName!=="A")return true;var h=(b.getAttribute("href")||"").trim();return !h||h.charAt(0)==="#"||/^javascript:/i.test(h)}
function scanApply(){
 var bs=D.querySelectorAll("button,input[type=submit],input[type=button],a,[role=button]");
 for(var i=0;i<bs.length;i++){var b=bs[i];if(b.hasAttribute("data-pa-apply"))continue;if(!APPLY.test(lab(b))||lab(b).length>40)continue;
  var bar=barOf(b);if(!bar||!safeBtn(b))continue;
  b.setAttribute("data-pa-apply","");bars.push({bar:bar,btn:b,mode:"?",t:0});}
}
function entry(t){for(var i=0;i<bars.length;i++){var e=bars[i];if(!e.bar.isConnected||!e.btn.isConnected)continue;if(e.bar.contains(t))return e}return null}
/* run the design's own filter: its click / submit handlers run, the browser never leaves the page */
function fire(e){var b=e.btn,f=b.form||b.closest("form");function g(v){if(f&&v.target===f)v.preventDefault()}
 if(f)window.addEventListener("submit",g,true);try{b.click()}catch(x){}finally{if(f)window.removeEventListener("submit",g,true)}}
function mutsIn(a,b){for(var i=muts.length-1;i>=0;i--){if(muts[i]<=a)return false;if(muts[i]<=b)return true}return false}
function react(e,typed){
 if(e.mode==="live"||e.mode==="off")return;
 var now=Date.now();if(!e.t)e.s=now;clearTimeout(e.t); /* e.s: start of this burst of typing */
 e.t=setTimeout(function(){
  e.t=0;var s=e.s,end=Date.now();
  /* the page redrew after the visitor acted, and was quiet just before: the design already filters by itself */
  if(mutsIn(s,end)&&!mutsIn(s-800,s)){e.mode="live";return}
  var before=Date.now();fire(e);
  if(e.mode==="?")setTimeout(function(){
   if(mutsIn(before,Date.now()))e.mode="fire";
   else{e.mode="off";e.btn.removeAttribute("data-pa-apply")} /* nothing happened: the design needs its button, give it back */
  },700);
 },typed?420:150);
}
D.addEventListener("input",function(v){var t=v.target;if(!fieldOf(t)||t.tagName==="SELECT")return;var e=entry(t);if(e)react(e,true)},true);
D.addEventListener("change",function(v){var t=v.target;if(!fieldOf(t))return;var e=entry(t);if(e&&(t.tagName==="SELECT"||/^(checkbox|radio|range|number|date)$/i.test(t.type||"")))react(e,false)},true);

/* ---------- 2 + 3. vehicle page: the inquiry card ---------- */
function within(a,b){return b&&a!==b&&b.contains(a)}
function inquiryCard(){
 var hs=D.querySelectorAll("h1,h2,h3,h4,h5,h6,legend,[role=heading]"),h=null,i;
 for(i=0;i<hs.length;i++)if(INQ.test(txt(hs[i]))&&txt(hs[i]).length<80){h=hs[i];break}
 var c=null;
 if(h){c=h.closest("form");if(!c||!c.querySelector("input,textarea")){c=null;for(var p=h.parentElement,n=0;p&&n<6;p=p.parentElement,n++)if(p.querySelector("input:not([type=hidden]),textarea")&&p.querySelector("button,[type=submit]")){c=p;break}}}
 if(!c){var fs=D.querySelectorAll("form[aria-label],form[id],form[class]");for(i=0;i<fs.length;i++){var f=fs[i];if((INQ.test(f.getAttribute("aria-label")||"")||/inquir/i.test((f.id||"")+" "+(typeof f.className==="string"?f.className:"")))&&f.querySelector("input:not([type=hidden]),textarea")){c=f;break}}}
 if(c&&(c===D.body||c.tagName==="MAIN"))return null;
 return c&&c.getBoundingClientRect().height>0?c:c&&cs(c)&&cs(c).display!=="none"?c:null;
}
function box(e){var s=cs(e);if(s&&s.display==="contents"){var r=null,k=e.children;for(var i=0;i<k.length;i++){var b=box(k[i]);if(!b||!b.height)continue;r=r?{top:Math.min(r.top,b.top),bottom:Math.max(r.bottom,b.bottom),left:Math.min(r.left,b.left),right:Math.max(r.right,b.right),height:1}:{top:b.top,bottom:b.bottom,left:b.left,right:b.right,height:b.height}}return r}var q=e.getBoundingClientRect();return q.height||q.width?q:null}
function detailCards(card){
 var hs=D.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]"),heads=[],out=[],i;
 for(i=0;i<hs.length;i++)if(DET.test(txt(hs[i]))&&!card.contains(hs[i]))heads.push(hs[i]);
 for(i=0;i<heads.length;i++){var c=heads[i];
  for(;;){var p=c.parentElement;if(!p||p===D.body||p.contains(card))break;var other=false;for(var j=0;j<heads.length;j++)if(j!==i&&p.contains(heads[j])){other=true;break}if(other)break;c=p}
  if(out.indexOf(c)<0)out.push(c)}
 return out;
}
var moved=null; /* {card, mark, order} */
function orderOf(e){var s=cs(e),o=s?parseInt(s.order,10)||0:0,k=e.children;for(var i=0;i<k.length;i++){var q=cs(k[i]);if(q)o=Math.max(o,parseInt(q.order,10)||0)}return o}
function restore(){if(!moved)return;var m=moved;moved=null;ownMut=Date.now();
 if(m.mark.parentNode){m.mark.parentNode.insertBefore(m.card,m.mark);m.mark.parentNode.removeChild(m.mark)}
 m.card.style.order=m.order;m.card.removeAttribute("data-pa-moved")}
function arrange(){
 if(moved&&(!moved.card.isConnected||!moved.mark.isConnected)){if(moved.mark.parentNode)moved.mark.parentNode.removeChild(moved.mark);moved=null}
 var mob=window.matchMedia&&matchMedia(MOBILE).matches;
 if(moved){if(mob)return;restore();return}
 if(!mob)return;
 var card=inquiryCard();if(!card)return;
 var cb=box(card);if(!cb)return;
 var ds=detailCards(card),last=null,lb=null;
 for(var i=0;i<ds.length;i++){var b=box(ds[i]);if(!b||b.top<cb.bottom-2)continue; /* only cards now BELOW the form */
  var ov=Math.min(b.right,cb.right)-Math.max(b.left,cb.left);if(ov<0.6*Math.min(b.right-b.left,cb.right-cb.left))continue; /* same column = stacked */
  if(!lb||b.bottom>lb.bottom){last=ds[i];lb=b}}
 if(!last)return;
 var mark=D.createComment("pa-inquiry-home");ownMut=Date.now();
 moved={card:card,mark:mark,order:card.style.order};
 card.parentNode.insertBefore(mark,card);
 last.parentNode.insertBefore(card,last.nextSibling);
 var o=orderOf(last);if(o)card.style.order=String(o);
 card.setAttribute("data-pa-moved","");
}

/* "Ask about this vehicle" → slide down to the form on the page */
/* bottom of whatever fixed / sticky bar sits at the top of the screen (the site header) */
function topOffset(){var m=0,seen=[],xs=[0.5,0.1,0.9];
 for(var i=0;i<xs.length;i++){var es=D.elementsFromPoint?D.elementsFromPoint(innerWidth*xs[i],2):[];
  for(var j=0;j<es.length;j++)for(var e=es[j];e&&e!==D.body&&e!==D.documentElement;e=e.parentElement){if(seen.indexOf(e)>=0)break;seen.push(e);var st=cs(e);if(!st||(st.position!=="fixed"&&st.position!=="sticky"))continue;var r=e.getBoundingClientRect();if(r.top<=2&&r.bottom>m&&r.height<innerHeight*0.4)m=r.bottom}}
 return m}
function goTo(card){
 var y=card.getBoundingClientRect().top+(window.pageYOffset||0)-topOffset()-14;
 try{window.scrollTo({top:Math.max(0,y),behavior:"smooth"})}catch(x){window.scrollTo(0,Math.max(0,y))}
 var f=card.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([disabled]),textarea,select");
 /* wait until every scroll (ours and any the design animates itself) has stopped, then line the form up under the header */
 var last=-1,still=0,n=0;
 (function tick(){n++;var py=window.pageYOffset||0;if(Math.abs(py-last)<1)still++;else still=0;last=py;
  if(still<3&&n<40){setTimeout(tick,70);return}
  var off=topOffset(),t=card.getBoundingClientRect().top;
  if(t<off+4||t>innerHeight*0.45)try{window.scrollTo({top:Math.max(0,py+t-off-14),behavior:"smooth"})}catch(x){window.scrollBy(0,t-off-14)}
  if(f)try{f.focus({preventScroll:true})}catch(x){try{f.focus()}catch(z){}}})();
}
D.addEventListener("click",function(v){
 if(v.defaultPrevented||v.button>0||v.metaKey||v.ctrlKey||v.shiftKey||v.altKey)return;
 var a=v.target&&v.target.closest&&v.target.closest("a,button,[role=button]");if(!a)return;
 var l=lab(a);if(l.length>60||!ASK.test(l))return;
 var card=inquiryCard();if(!card||card.contains(a))return;
 v.preventDefault();setTimeout(function(){goTo(card)},40); /* after any scroll the design starts itself, so this one wins */
},true);

/* ---------- run on load and whenever the design redraws ---------- */
var T=0;function scan(){T=0;try{scanApply()}catch(x){}try{arrange()}catch(x){}}
function soon(){if(!T)T=setTimeout(scan,120)}
if(window.MutationObserver)new MutationObserver(function(ms){var now=Date.now(),hit=false;
 for(var i=0;i<ms.length;i++){var t=ms[i].target;var inBar=false;for(var j=0;j<bars.length;j++)if(bars[j].bar.contains(t)){inBar=true;break}if(!inBar&&ms[i].type==="childList"){hit=true;break}}
 if(hit&&now-ownMut>200){muts.push(now);if(muts.length>200)muts=muts.slice(-100)}soon()}).observe(D.documentElement,{childList:true,subtree:true});
var R=0;window.addEventListener("resize",function(){clearTimeout(R);R=setTimeout(function(){if(moved)restore();arrange()},150)});
if(D.readyState==="loading")D.addEventListener("DOMContentLoaded",scan);else scan();
window.addEventListener("load",soon);
})();`;

/** the <style> + inline <script> for the <head> of a public page ('' when switched off with STOREFRONT_UX=off) */
export function storefrontUxScript(): string {
  if (process.env.STOREFRONT_UX === 'off') return '';
  const us = US_ENGLISH_RUNTIME && process.env.US_ENGLISH !== 'off' ? `<script data-pa-us-english>${US_ENGLISH_RUNTIME}</script>` : '';
  return `<style data-pa-storefront-ux>${CSS}</style><script data-pa-storefront-ux>${RUNTIME}</script>${us}`;
}

/**
 * Turns the page's visible text into US English (lib/us-english.ts), then puts the scripts into it, whatever the design's markup: right after <head> (never a <header>), else right after <html>,
 * else at the very top. Pages that already have it are left alone.
 */
export function injectStorefrontUx(page: string): string {
  const html = usEnglishHtml(page);
  const s = storefrontUxScript();
  if (!s || html.includes('data-pa-storefront-ux')) return html;
  const head = /<head(?:\s[^>]*)?>/i;
  if (head.test(html)) return html.replace(head, (m) => m + s);
  const root = /<html(?:\s[^>]*)?>/i;
  if (root.test(html)) return html.replace(root, (m) => m + s);
  return s + html;
}
