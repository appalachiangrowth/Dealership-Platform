/**
 * <ActivityTracker /> for the dealer websites.
 *
 * The websites are the original theme files rendered by app/[[...path]]/route.ts (app/layout.tsx is never used for
 * them), so the tracker is a small inline script put into the <head> of every public page by finishHtml() — once per
 * page, on every design, without blocking rendering (a few KB, it starts once the page is parsed). Portal previews
 * (pa_live, pa_theme_preview, pa_page_preview) and pages shown inside a frame are never tracked.
 *
 *  · visitorId  vis_<uuid> in localStorage + first-party cookie pa_vid (365 days). api/lead.php reads the cookie, so
 *               every inquiry form (theme forms, test drive / trade-in / financing, Pages & SEO contact forms) carries it.
 *  · events     PAGE_VIEW / VIEW_VDP (vehicle id: from the server on vehicle pages, else #/vehicle/<id>,
 *               #vehicle-<slug>, vehicle.html?id=), SCROLL_DEPTH 25/50/75/100, TIME_SPENT (only while the tab is
 *               visible), WHATSAPP_CLICK, CALL_CLICK (tel:, wa.me, api.whatsapp.com …), EMAIL_CLICK (mailto:),
 *               CLICK (every link / button / tab / menu click: "Button: Get my offer", "Link: Inventory → /inventory"),
 *               PHOTO_VIEW (gallery photos and arrows), SEARCH (site search text), FILTER (inventory dropdowns,
 *               checkboxes, sliders: "Make: Honda"), FORM_SUBMIT. What visitors TYPE into forms is never recorded
 *               (only search text). The first page view of a page load carries "Referrer: <address>" when the visitor
 *               came from another site. Every event carries its own time (ts) so the admin log keeps exact order. FORM_START,
 *               GET_DIRECTIONS (any link to Google / Apple Maps, Waze, Bing, OpenStreetMap or geo:, and any link or
 *               button labelled "Directions" / "Get directions" or marked data-pa-directions — on every design: contact
 *               page, header, footer, location blocks, vehicle pages). detail = "Google Maps · <destination>" when the
 *               link carries one (destination / daddr / q / place path, or data-destination on the element).
 *               Sent with sendBeacon; the link opens as usual (never prevented or delayed).
 *               Single-page designs: every view change (pushState / hashchange) is a new page view.
 *  · sending    queued in memory, POST /api/track every 9 s (fetch keepalive), and with navigator.sendBeacon when
 *               the tab is hidden or the page is left.
 */

export interface TrackerConfig {
  /** dealership id (= dealer slug) */
  dealerSlug: string;
  /** vehicle shown on this address (vehicle pages), when the server knows it */
  vehicleId?: string;
  vehicleTitle?: string;
}

const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const RUNTIME = `(function(C){
try{if(window.top!==window.self)return}catch(e){return}
/* automated browsers (WebDriver: Selenium / Puppeteer / Playwright, headless Chrome, PhantomJS) are not visitors */
try{if(navigator.webdriver||/HeadlessChrome|PhantomJS|Electron\\/|Lighthouse/i.test(navigator.userAgent||""))return}catch(e){}
if(window.__paTrk)return;window.__paTrk=1;
var K="pa_vid",RX=/^[A-Za-z0-9_-]{8,80}$/,vid="";
function rc(n){var m=document.cookie.match(new RegExp("(?:^|; )"+n+"=([^;]*)"));return m?decodeURIComponent(m[1]):""}
function uuid(){try{if(window.crypto&&crypto.randomUUID)return crypto.randomUUID()}catch(e){}var b=new Uint8Array(16);try{crypto.getRandomValues(b)}catch(e){for(var i=0;i<16;i++)b[i]=Math.random()*256|0}b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h=[];for(var j=0;j<16;j++)h.push((b[j]+256).toString(16).slice(1));return h.slice(0,4).join("")+"-"+h.slice(4,6).join("")+"-"+h.slice(6,8).join("")+"-"+h.slice(8,10).join("")+"-"+h.slice(10).join("")}
try{vid=localStorage.getItem(K)||""}catch(e){}
if(!RX.test(vid))vid=rc(K);
if(!RX.test(vid))vid="vis_"+uuid();
try{localStorage.setItem(K,vid)}catch(e){}
document.cookie=K+"="+vid+"; Path=/; Max-Age=31536000; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");
window.PA_VID=vid;
var Q=[],EP="/api/track";
function send(b,beacon){var body=JSON.stringify({dealerSlug:C.d,visitorId:vid,events:b});if(beacon&&navigator.sendBeacon){try{if(navigator.sendBeacon(EP,new Blob([body],{type:"application/json"})))return}catch(e){}}try{fetch(EP,{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true,credentials:"same-origin"})["catch"](function(){})}catch(e){}}
function flush(beacon){while(Q.length)send(Q.splice(0,25),beacon)}
function push(e){if(!e.pagePath)e.pagePath=cur();if(!e.ts)e.ts=Date.now();Q.push(e);if(Q.length>=25)flush();return e}
function hash(){var h="";try{h=(window.PA_LOC&&window.PA_LOC.hash)||location.hash||""}catch(e){h=location.hash||""}return h}
function cur(){var h=hash();return (location.pathname+location.search+(/^#\\/?[a-z]/i.test(h)?h:"")).slice(0,300)}
var P0=cur();
function vdp(){var p=cur();if(C.v&&p===P0)return{id:C.v,t:C.t};var m=hash().match(/^#\\/?vehicle[\\/-]([^?&#\\/]+)/i);if(m)return{id:decodeURIComponent(m[1])};try{var s=new URLSearchParams(location.search);if(/vehicle/i.test(location.pathname)&&s.get("id"))return{id:s.get("id")}}catch(e){}return null}
var V=null,REF=1;
function refd(){try{var r=document.referrer;if(!r)return"";var u=new URL(r);if(u.host===location.host)return"";return("Referrer: "+u.origin+u.pathname).slice(0,200)}catch(e){return""}}
function vis(){return document.visibilityState!=="hidden"}
function pause(){if(V&&V.on){V.ms+=Date.now()-V.on;V.on=0}}
function resume(){if(V&&!V.on&&vis())V.on=Date.now()}
function spent(){if(!V)return;pause();var s=Math.round(Math.min(V.ms,1800000)/1000);V.ms=0;if(s>=1)push({eventType:"TIME_SPENT",durationSec:s,vehicleId:V.v||undefined,pagePath:V.p});resume()}
function start(){var p=cur(),i=vdp();
if(V&&p===V.p)return;
if(V&&Date.now()-V.t0<1500&&!V.m[25]&&Q.indexOf(V.ev)>-1){V.p=p;V.ev.pagePath=p;if(i){V.v=i.id;V.ev.eventType="VIEW_VDP";V.ev.vehicleId=i.id;if(i.t)V.ev.vehicleTitle=i.t}return}
if(V)spent();
V={p:p,v:i&&i.id,t0:Date.now(),ms:0,on:vis()?Date.now():0,m:{},f:0,c:0};
var rd=REF?refd():"";REF=0;
V.ev=push(i?{eventType:"VIEW_VDP",vehicleId:i.id,vehicleTitle:i.t||undefined,detail:rd||undefined}:{eventType:"PAGE_VIEW",detail:rd||undefined})}
function depth(t){if(!V)return;var d=document.documentElement,b=document.body,h=Math.max(d.scrollHeight,b?b.scrollHeight:0),vh=window.innerHeight||d.clientHeight,y=window.pageYOffset||d.scrollTop||0,pct=h>vh+4?Math.round((y+vh)/h*100):0;
if(t&&t.nodeType===1&&t.scrollHeight>t.clientHeight+4){pct=Math.max(pct,Math.round((t.scrollTop+t.clientHeight)/t.scrollHeight*100))}
[25,50,75,100].forEach(function(m){if(pct>=m-1&&!V.m[m]){V.m[m]=1;push({eventType:"SCROLL_DEPTH",scrollDepth:m,vehicleId:V.v||undefined,pagePath:V.p})}})}
var raf=0;document.addEventListener("scroll",function(e){if(raf)return;var t=e.target;raf=requestAnimationFrame(function(){raf=0;depth(t)})},{capture:true,passive:true});
var DIRS=/^(geo|maps|comgooglemaps|waze|baidumap):|^(https?:)?\\/\\/((www\\.|maps\\.)?google\\.[a-z.]{2,8}\\/maps|maps\\.google\\.[a-z.]{2,8}|goo\\.gl\\/maps|maps\\.app\\.goo\\.gl|g\\.page|maps\\.apple\\.com|(www\\.)?waze\\.com\\/(ul|live-map)|(www\\.)?bing\\.com\\/maps|(www\\.)?openstreetmap\\.org)/i,DTX=/\\bdirections?\\b/i,lastDir=0;
function dirInfo(h,el){var p="",d=(el&&(el.getAttribute("data-destination")||el.getAttribute("data-address")))||"";
if(h){try{var u=new URL(h,location.href),o=u.hostname+" "+u.protocol;
p=/apple|^ maps:/.test(o)?"Apple Maps":/waze/.test(o)?"Waze":/bing/.test(o)?"Bing Maps":/openstreetmap/.test(o)?"OpenStreetMap":/google|goo\\.gl|g\\.page/.test(o)?"Google Maps":/^ geo:/.test(o)?"Maps app":"";
if(p&&!d){var s=u.searchParams;d=s.get("destination")||s.get("daddr")||s.get("q")||s.get("query")||s.get("address")||s.get("ll")||"";
if(!d){var m=u.pathname.match(/\\/maps\\/(?:dir\\/(?:[^\\/]*\\/)?|place\\/|search\\/)([^\\/@]+)/);if(m)d=decodeURIComponent(m[1].replace(/\\+/g," "))}
if(!d&&/^ geo:/.test(o))d=u.pathname}}catch(e){}}
return [p,String(d).replace(/\\s+/g," ").trim()].filter(Boolean).join(" · ").slice(0,200)}
/* what a clicked element is called: aria-label, visible text, title, value or its picture's alt */
function nm(el){var t=(el.getAttribute("aria-label")||"").trim();if(!t)t=(el.innerText||el.textContent||"").replace(/\\s+/g," ").trim();
if(!t)t=(el.getAttribute("title")||el.getAttribute("value")||"").trim();if(!t){var im=el.querySelector&&el.querySelector("img[alt]");if(im)t=im.getAttribute("alt")||""}
if(!t)t=el.id?"#"+el.id:(el.getAttribute("name")||"");return t.length>70?t.slice(0,67)+"…":t}
function where(h){try{var u=new URL(h,location.href);if(/^(javascript|data|blob):/i.test(u.protocol))return"";return(u.host===location.host?u.pathname+u.search+(/^#\\/?[a-z]/i.test(u.hash)?u.hash:""):u.host+u.pathname).slice(0,110)}catch(e){return""}}
var lastClick="",lastClickT=0;
function logClick(type,detail){var now=Date.now();if(!V||(detail===lastClick&&now-lastClickT<700)||V.c>=150)return;lastClick=detail;lastClickT=now;V.c++;push({eventType:type,vehicleId:V.v||undefined,detail:detail.slice(0,200)})}
var GAL="[class*=gallery],[class*=Gallery],[class*=slider],[class*=Slider],[class*=carousel],[class*=Carousel],[class*=lightbox],[class*=swiper],[class*=thumb],[class*=photo],[class*=Photo],[data-gallery],[data-fancybox]";
document.addEventListener("click",function(e){var t=e.target,a=t&&t.closest?t.closest("a[href]"):null,h=a?a.getAttribute("href")||"":"",ev="";
if(a){if(/^tel:/i.test(h))ev="CALL_CLICK";else if(/^whatsapp:/i.test(h)||/^(https?:)?\\/\\/(wa\\.me|api\\.whatsapp\\.com|web\\.whatsapp\\.com|chat\\.whatsapp\\.com|(www\\.)?whatsapp\\.com\\/send)/i.test(h))ev="WHATSAPP_CLICK";else if(/^mailto:/i.test(h))ev="EMAIL_CLICK"}
if(ev){var to=h.replace(/^(tel|mailto|whatsapp):/i,"").split("?")[0],n0=nm(a);push({eventType:ev,vehicleId:V&&V.v||undefined,detail:(n0&&n0!==to?n0+" · "+to:to).slice(0,200)});flush(true);return}
var el=t&&t.closest?t.closest("a[href],button,[role=button],[data-pa-directions],[data-directions]"):null;
if(el){var tx=(el.textContent||"").replace(/\\s+/g," ").trim(),lb=[tx.length<=80?tx:"",el.getAttribute("aria-label")||"",el.getAttribute("title")||""].join(" ");
var link=a&&el===a?h:(el.getAttribute("data-href")||el.getAttribute("data-url")||(a?h:""));
if(el.hasAttribute("data-pa-directions")||el.hasAttribute("data-directions")||(link&&DIRS.test(link))||DTX.test(lb)){
var now=Date.now();if(now-lastDir<1000)return;lastDir=now;
push({eventType:"GET_DIRECTIONS",vehicleId:V&&V.v||undefined,detail:dirInfo(link,el)||undefined});flush(true);return}}
/* photos: a picture, or a button inside a gallery / slider / lightbox (arrows, thumbnails) */
var g=t&&t.closest?t.closest(GAL):null,img=t&&t.tagName==="IMG"?t:null;
if(img&&(!a||g)||(g&&el&&!a)){var w=img?(img.getAttribute("alt")||(img.currentSrc||img.src||"").split("/").pop().split("?")[0]):nm(el);
logClick("PHOTO_VIEW",(img?"Photo: ":"Gallery: ")+(w||"photo"));return}
/* every other link / button / tab / menu click */
var c=t&&t.closest?t.closest("a[href],button,[role=button],[role=tab],[role=menuitem],[role=link],[role=option],input[type=submit],input[type=button],input[type=reset],summary,[onclick],[data-action]"):null;if(!c)return;
var tg=c.tagName,ro=c.getAttribute("role")||"",k=tg==="A"||ro==="link"?"Link":ro==="tab"?"Tab":ro==="menuitem"?"Menu":ro==="option"?"Option":tg==="SUMMARY"?"Toggle":"Button";
var dest=tg==="A"?where(c.getAttribute("href")||""):"",label=nm(c)||(dest?"":"(no label)");
logClick("CLICK",k+": "+label+(dest&&dest!==label?" → "+dest:""))},true);
/* site search text and inventory filters. What visitors type into contact / lead forms is never recorded. */
function isLeadForm(f){return !!(f&&f.querySelector&&f.querySelector("input[type=email],input[type=tel],textarea"))}
function fieldName(el){var l="";try{if(el.id){var lb=document.querySelector('label[for="'+el.id.replace(/"/g,"")+'"]');if(lb)l=lb.textContent||""}}catch(e){}
if(!l&&el.closest){var p=el.closest("label");if(p)l=p.textContent||""}l=(l||el.getAttribute("aria-label")||el.getAttribute("name")||el.getAttribute("placeholder")||el.id||"").replace(/\\s+/g," ").trim();return l.length>40?l.slice(0,37)+"…":l}
var SRX=/search|keyword|query|^q$/i,lastSearch="";
function isSearch(el){return el.type==="search"||SRX.test(el.name||"")||SRX.test(el.id||"")||SRX.test(el.getAttribute("placeholder")||"")||SRX.test(el.getAttribute("aria-label")||"")}
function logSearch(el){var v=String(el.value||"").trim().slice(0,100);if(v&&v!==lastSearch){lastSearch=v;push({eventType:"SEARCH",vehicleId:V.v||undefined,detail:v})}}
document.addEventListener("change",function(e){var el=e.target;if(!V||!el||!el.tagName)return;var tg=el.tagName,ty=String(el.type||"").toLowerCase(),f=el.form||(el.closest&&el.closest("form"));
if(tg==="INPUT"&&(ty==="text"||ty==="search")){if(isSearch(el)&&!isLeadForm(f))logSearch(el);return}
if(isLeadForm(f))return;
var val="";if(tg==="SELECT"){var o=el.options&&el.options[el.selectedIndex];val=o?(o.text||o.value):el.value}
else if(ty==="checkbox"||ty==="radio")val=ty==="radio"?"chosen":(el.checked?"on":"off");else if(ty==="range"||ty==="number")val=String(el.value);else return;
var n=fieldName(el);push({eventType:"FILTER",vehicleId:V.v||undefined,detail:((n?n+": ":"")+String(val).replace(/\\s+/g," ").trim()).slice(0,200)})},true);
document.addEventListener("keydown",function(e){var el=e.target;if(e.key!=="Enter"||!V||!el||el.tagName!=="INPUT"||!isSearch(el)||isLeadForm(el.form))return;logSearch(el)},true);
document.addEventListener("submit",function(e){var f=e.target;if(!V||!f||!f.querySelector)return;
if(!isLeadForm(f)&&Array.prototype.some.call(f.querySelectorAll("input"),isSearch))return;
var hd=f.querySelector("h1,h2,h3,h4,legend");var n=(f.getAttribute("aria-label")||f.getAttribute("name")||f.id||(hd&&hd.textContent)||"form").replace(/\\s+/g," ").trim().slice(0,80);
push({eventType:"FORM_SUBMIT",vehicleId:V.v||undefined,detail:"Form: "+n});flush(true)},true);
document.addEventListener("focusin",function(e){var el=e.target;if(!V||V.f||!el||!el.tagName||!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))return;var f=el.form||(el.closest&&el.closest("form"));if(!f)return;
var s=[el.type,el.name,el.id,f.id,f.className,f.getAttribute("role")].join(" ");if(/search|newsletter|subscribe/i.test(s)||el.type==="search")return;
V.f=1;push({eventType:"FORM_START",vehicleId:V.v||undefined})},true);
var tm=0;function route(){clearTimeout(tm);tm=setTimeout(start,60)}
["pushState","replaceState"].forEach(function(k){var o=history[k];if(!o)return;history[k]=function(){var r=o.apply(this,arguments);route();return r}});
window.addEventListener("popstate",route);window.addEventListener("hashchange",route);
document.addEventListener("visibilitychange",function(){if(vis())resume();else{spent();pause();flush(true)}});
window.addEventListener("pagehide",function(){spent();if(V)V.on=0;flush(true)});
setInterval(function(){flush(false)},9000);
var go=function(){start()};if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",go);else go();
})`;

/** the inline <script> for the <head> of a public page */
export function activityTrackerScript(c: TrackerConfig): string {
  if (!c.dealerSlug || process.env.VISITOR_TRACKING === 'off') return '';
  const conf = { d: c.dealerSlug, v: c.vehicleId || '', t: c.vehicleTitle || '' };
  return `<script data-pa-tracker>${RUNTIME}(${js(conf)});</script>`;
}
