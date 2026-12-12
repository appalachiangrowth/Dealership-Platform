/**
 * Trade-in photos for EVERY design, also uploaded custom designs and older theme versions, without changing the
 * design's own form script.
 *
 * Put into the <head> of every public page (next to the activity tracker, app/[[...path]]/route.ts > finishHtml).
 *
 *  1. Remembers the photos the visitor picks (capture-phase "change"/"drop" listeners), and lets every photo picker
 *     also offer iPhone .heic / .heif files.
 *  2. window.PaPhotos - the shared photo pipeline the themes call directly (ft-financing-tradein-20261212.js):
 *       up to 20 photos of ANY format (JPG, PNG, WebP, HEIC/HEIF, GIF, AVIF ...) -> standard JPEG:
 *         - HEIC/HEIF (by type, file name or the file's own ftyp header) -> heic2any, loaded on demand from
 *           /pa-lib/heic2any.js (this site, cached for a year) or the jsDelivr CDN; if that fails, the browser's own
 *           decoder (Safari/iOS read HEIC natively)
 *         - pass 1: longest side 1600 px, JPEG quality 0.80, white background (transparent PNGs), EXIF rotation applied
 *         - whole batch over 9.5 MB -> re-encoded at 1280 px / 0.70, then 1024 / 0.62, then 860 / 0.55 until it fits,
 *           so the upload is ALWAYS under 10 MB
 *       -> one multipart upload to /api/leads/upload (?tenant= + X-Site-Host) with a status box
 *          "Optimizing & uploading photos... / Uploading photos... 42%".
 *  3. Catches the inquiry of designs that do not upload by themselves: fetch AND XMLHttpRequest to .../api/lead.php or
 *     .../api/leads (JSON, FormData or URLSearchParams). Photos picked, or data:image text anywhere in the request
 *     (also nested, e.g. tradeIn.photos[].data) are optimized + uploaded first; their addresses go into "photos"
 *     (and tradeIn.photos), every data URL is removed, and the message line becomes "Photos: N uploaded".
 *  4. BLOCKS on failure: if a photo cannot be read or the upload fails, the inquiry is NOT sent (fetch rejects, XHR
 *     fires "error") and the visitor sees a clear message - never a lead silently without its photos.
 */

const RUNTIME = `(function(){
if(window.__paLeadPhotos)return;window.__paLeadPhotos=3;
/* --------- settings --------- */
var MAX=20,                       /* photos per inquiry */
    BUDGET=9.5*1024*1024,         /* the whole batch, after optimizing (always under 10 MB) */
    RAW_MAX=60*1024*1024,         /* a single picked file (raw HEIC / PNG) */
    PASSES=[[1600,0.8],[1280,0.7],[1024,0.62],[860,0.55]], /* [longest side px, JPEG quality]: first = normal, then only if the batch is too big */
    UP="/api/leads/upload",
    HEIC_LIBS=["/pa-lib/heic2any.js?v=0.0.4","https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js"];
var DATA=/^data:(?:image\\/[a-z0-9.+-]+|application\\/octet-stream);base64,/i;
var LEAD=/(^|\\/)api\\/(lead\\.php|leads\\/?)(\\?|#|$)/i;
var KEYS=["photos","photos[]","images","images[]","pictures","attachments","files","tradeInPhotos","trade_photos","tradePhotos","vehiclePhotos","photo","image"];
var TRADE=/trade|photo|picture|image/i;
var picked=[];

/* --------- which files are photos --------- */
function isHeicName(f){return /^image\\/hei[cf](-sequence)?$/i.test(f.type||"")||/\\.(heic|heif)$/i.test(f.name||"")}
function isImg(f){return !!f&&typeof f==="object"&&typeof f.size==="number"&&(/^image\\//i.test(f.type||"")||/\\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(f.name||""))}
function same(a,b){return a.name===b.name&&a.size===b.size&&a.lastModified===b.lastModified}
function keep(list){for(var i=0;i<list.length;i++){var f=list[i];if(!isImg(f))continue;var dup=false;for(var j=0;j<picked.length;j++)if(same(picked[j],f)){dup=true;break}if(!dup)picked.push(f)}if(picked.length>60)picked=picked.slice(-60)}
document.addEventListener("change",function(e){var t=e.target;if(t&&t.tagName==="INPUT"&&String(t.type).toLowerCase()==="file"&&t.files&&t.files.length)keep(t.files)},true);
document.addEventListener("drop",function(e){var d=e.dataTransfer;if(d&&d.files&&d.files.length)keep(d.files)},true);
/* photo pickers also offer iPhone .heic / .heif files (desktop browsers hide them behind accept="image/*") */
function widen(root){try{var ins=(root||document).querySelectorAll?((root||document).querySelectorAll("input[type=file]")):[];for(var i=0;i<ins.length;i++){var a=ins[i].getAttribute("accept")||"";if(/image/i.test(a)&&!/heic/i.test(a))ins[i].setAttribute("accept",a+",.heic,.heif")}}catch(e){}}
function startWiden(){widen(document);try{new MutationObserver(function(ms){for(var i=0;i<ms.length;i++)for(var j=0;j<ms[i].addedNodes.length;j++){var n=ms[i].addedNodes[j];if(n.nodeType===1)widen(n.tagName==="INPUT"?n.parentNode:n)}}).observe(document.documentElement,{childList:true,subtree:true})}catch(e){}}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",startWiden);else startWiden();
function current(){var out=[],ins=document.querySelectorAll("input[type=file]");for(var i=0;i<ins.length;i++){var fs=ins[i].files||[];for(var j=0;j<fs.length;j++)if(isImg(fs[j]))out.push(fs[j])}return out}
/* the photos to send: what the inputs hold now (reflects removals), else what was picked; trimmed to the count the design wrote */
function chosen(text){if(/(?:^|\\n)\\s*(?:photos?|pictures?|images?)\\s*:\\s*(?:none|0|no)\\b/i.test(text||""))return[];var l=current();if(!l.length)l=picked.slice();var m=/(?:^|\\n)\\s*(?:photos?|pictures?|images?)\\s*:\\s*(\\d+)/i.exec(text||"");if(m){var n=+m[1];if(n>0&&n<l.length)l=l.slice(-n)}return l.slice(0,MAX)}

/* --------- status / error box --------- */
var box=null;
function ui(kind,text){
 try{if(!box){box=document.createElement("div");box.setAttribute("data-pa-photo-status","");box.style.cssText="position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483647;max-width:min(92vw,460px);padding:12px 16px;border-radius:12px;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.25);display:flex;gap:10px;align-items:flex-start";document.body.appendChild(box)}
  if(!kind){box.style.display="none";return}
  box.style.display="flex";box.setAttribute("role",kind==="error"?"alert":"status");
  box.style.background=kind==="error"?"#fff1f2":"#0f172a";box.style.color=kind==="error"?"#881337":"#fff";box.style.border=kind==="error"?"1px solid #fecdd3":"0";
  box.innerHTML="";var ic=document.createElement("span");ic.textContent=kind==="error"?"\\u26A0":"\\u23F3";ic.style.flex="none";box.appendChild(ic);
  var t=document.createElement("span");t.style.flex="1";t.textContent=text;box.appendChild(t);
  if(kind==="error"){var x=document.createElement("button");x.type="button";x.textContent="\\u00D7";x.setAttribute("aria-label","Close");x.style.cssText="border:0;background:none;color:inherit;font-size:20px;line-height:1;cursor:pointer;padding:0 0 0 6px";x.onclick=function(){ui(null)};box.appendChild(x)}
 }catch(e){}}

/* --------- decode -> JPEG --------- */
function loadScript(src){return new Promise(function(ok,no){var s=document.createElement("script");s.src=src;s.async=true;var t=setTimeout(function(){no(new Error("timeout"))},30000);s.onload=function(){clearTimeout(t);ok()};s.onerror=function(){clearTimeout(t);no(new Error("load"))};document.head.appendChild(s)})}
var heicLib=null;
function heic2any(){if(window.heic2any)return Promise.resolve(window.heic2any);if(heicLib)return heicLib;var i=0;
 heicLib=new Promise(function(ok,no){(function next(){if(i>=HEIC_LIBS.length){heicLib=null;no(new Error("heic2any"));return}loadScript(HEIC_LIBS[i++]).then(function(){window.heic2any?ok(window.heic2any):next()},next)})()});return heicLib}
function sniffHeic(f){return f.slice(0,32).arrayBuffer().then(function(b){var a=new Uint8Array(b),s="";for(var i=4;i<12&&i<a.length;i++)s+=String.fromCharCode(a[i]);return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/.test(s)}).catch(function(){return false})}
/* a picture the canvas can draw: { src, w, h, done() } */
function decode(blob){
 if(window.createImageBitmap){return createImageBitmap(blob,{imageOrientation:"from-image"}).then(function(b){return{src:b,w:b.width,h:b.height,done:function(){try{b.close()}catch(e){}}}},function(){return viaImg(blob)})}
 return viaImg(blob)}
function viaImg(blob){return new Promise(function(ok,no){var u=URL.createObjectURL(blob),im=new Image();im.decoding="async";
 im.onload=function(){ok({src:im,w:im.naturalWidth,h:im.naturalHeight,done:function(){URL.revokeObjectURL(u)}})};
 im.onerror=function(){URL.revokeObjectURL(u);no(new Error("decode"))};im.src=u})}
function encode(pic,side,q){return new Promise(function(ok,no){try{
 var s=Math.min(1,side/Math.max(pic.w,pic.h)),w=Math.max(1,Math.round(pic.w*s)),h=Math.max(1,Math.round(pic.h*s)),c=document.createElement("canvas");c.width=w;c.height=h;
 var g=c.getContext("2d");g.fillStyle="#fff";g.fillRect(0,0,w,h);g.imageSmoothingQuality="high";g.drawImage(pic.src,0,0,w,h);
 var fin=function(b){c.width=c.height=0;b&&b.size?ok(b):no(new Error("encode"))};
 if(c.toBlob)c.toBlob(fin,"image/jpeg",q);else{var d=c.toDataURL("image/jpeg",q),bin=atob(d.split(",")[1]),a=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)a[i]=bin.charCodeAt(i);fin(new Blob([a],{type:"image/jpeg"}))}
}catch(e){no(e)}})}
function jpgName(f,i){return String((f&&f.name)||("photo-"+(i+1))).replace(/\\.[a-z0-9]+$/i,"").replace(/[^\\w.-]+/g,"-").slice(0,60)+".jpg"}
/* one photo (any format) -> JPEG at the first pass: iPhone HEIC/HEIF via heic2any, then the browser's own decoder */
function prepare(f,i){
 if(!f||!f.size)return Promise.reject(new Error("empty"));
 if(f.size>RAW_MAX)return Promise.reject(new Error("big"));
 return (isHeicName(f)?Promise.resolve(true):(/^image\\/(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.type||"")?Promise.resolve(false):sniffHeic(f))).then(function(heic){
  var src=heic?heic2any().then(function(h){return h({blob:f,toType:"image/jpeg",quality:0.92})}).then(function(r){return Array.isArray(r)?r[0]:r}).then(decode).catch(function(){return decode(f)}):decode(f);
  return src.then(function(pic){return encode(pic,PASSES[0][0],PASSES[0][1]).then(function(b){pic.done();return{name:jpgName(f,i),blob:b}},function(e){pic.done();throw e})});
 })}
/* the whole batch under BUDGET: later passes re-encode the first-pass JPEGs smaller (only when needed) */
function fit(list){var total=function(l){return l.reduce(function(s,x){return s+x.blob.size},0)};
 if(total(list)<=BUDGET)return Promise.resolve(list);
 var p=1;return (function next(cur){if(p>=PASSES.length)return Promise.reject(new Error("budget"));var pass=PASSES[p++];
  return list.reduce(function(acc,x){return acc.then(function(out){return decode(x.blob).then(function(pic){return encode(pic,pass[0],pass[1]).then(function(b){pic.done();out.push({name:x.name,blob:b});return out})})})},Promise.resolve([])).then(function(out){return total(out)<=BUDGET?out:next(out)})})(list)}
/* any files -> JPEG photos under the batch budget (status shown while working) */
function process(files,onStatus){var list=[].slice.call(files||[]).filter(isImg).slice(0,MAX),out=[],n=list.length;
 if(!n)return Promise.resolve([]);
 return list.reduce(function(acc,f,i){return acc.then(function(){onStatus&&onStatus("Optimizing photos\\u2026 "+(i+1)+" of "+n);return prepare(f,i).then(function(x){out.push(x)})})},Promise.resolve()).then(function(){onStatus&&onStatus("Optimizing photos\\u2026");return fit(out)})}
function tenant(){try{var q=new URLSearchParams(location.search);return q.get("tenant")||q.get("pa_tenant")||""}catch(e){return""}}
/* JPEG photos -> their /uploads/... addresses (rejects with a message the customer can read) */
function upload(photos,onProgress,url){return new Promise(function(ok,no){
 var fd=new FormData(),t=tenant();photos.forEach(function(p){fd.append("photos",p.blob,p.name)});if(t)fd.append("tenant",t);
 var x=new XMLHttpRequest();x.open("POST",(url||UP)+(t?"?tenant="+encodeURIComponent(t):""),true);x.timeout=180000;
 try{x.setRequestHeader("X-Site-Host",location.host)}catch(e){}
 if(x.upload)x.upload.onprogress=function(e){if(e.lengthComputable&&onProgress)onProgress(Math.round(e.loaded/e.total*100))};
 x.onload=function(){var j=null;try{j=JSON.parse(x.responseText)}catch(e){}
  if(x.status>=200&&x.status<300&&j&&Array.isArray(j.urls)&&j.urls.length===photos.length)ok(j.urls);
  else no(new Error((j&&j.message)||(x.status===413?"The photos are too large.":"The photos could not be uploaded.")))};
 x.onerror=function(){no(new Error("Connection problem while uploading the photos."))};x.ontimeout=function(){no(new Error("Uploading the photos took too long."))};
 x.send(fd)})}
var FAIL_TAIL=" Your request was NOT sent. Please try again, or remove the photos and send it without them.";
function why(e){var t=why0(e);return /[.!?]$/.test(t)?t:t+"."}
function why0(e){var m=String(e&&e.message||"");if(m==="budget")return"These photos are too large to send together. Please choose fewer photos.";if(m==="big")return"One of the photos is too large (over 60 MB).";if(/decode|encode|heic|empty/.test(m))return"One of the photos could not be read. Please use JPG, PNG, WebP or HEIC photos.";return m||"The photos could not be uploaded."}
/* the full flow with the status box: optimize -> upload -> addresses */
function send(files){var status=function(t){ui("busy",t+" Please keep this page open.")};status("Optimizing & uploading photos\\u2026");
 return process(files,status).then(function(photos){if(!photos.length)throw new Error("decode");status("Uploading photos\\u2026 0%");
  return upload(photos,function(p){status("Uploading photos\\u2026 "+p+"%")})}).then(function(urls){ui(null);return urls},function(e){ui("error",why(e)+FAIL_TAIL);var err=new Error(why(e));err.paPhotos=true;throw err})}
window.PaPhotos={max:MAX,budget:BUDGET,isImage:isImg,isHeic:isHeicName,prepare:prepare,fit:fit,process:process,upload:upload,send:send,status:ui,version:3};

/* --------- catching the inquiry (designs that do not upload by themselves) --------- */
function strs(v,out){if(v==null)return;if(typeof v==="string"){out.push(v);return}if(Array.isArray(v))for(var i=0;i<v.length;i++)strs(v[i],out)}
/* every data:image/\\u2026 text anywhere in the inquiry (also nested, e.g. tradeIn.photos[].data) */
function deepData(v,out,d){if(d>6||v==null)return;if(typeof v==="string"){if(DATA.test(v))out.push(v);return}if(typeof v==="object")for(var k in v)if(Object.prototype.hasOwnProperty.call(v,k))deepData(v[k],out,d+1)}
function scrub(v,d){if(d>6||v==null||typeof v!=="object")return;for(var k in v){if(!Object.prototype.hasOwnProperty.call(v,k))continue;var x=v[k];if(typeof x==="string"&&DATA.test(x))v[k]="";else scrub(x,d+1)}}
function dataBlob(s,i){try{var m=/^data:([a-z0-9.+\\/-]+);base64,(.+)$/i.exec(s);if(!m)return null;var b=atob(m[2]),a=new Uint8Array(b.length);for(var j=0;j<b.length;j++)a[j]=b.charCodeAt(j);var t=/^image\\//i.test(m[1])?m[1].toLowerCase():"";return new File([a],"photo-"+(i+1)+"."+(t?t.split("/")[1].replace("jpeg","jpg").replace(/\\W.*$/,""):"jpg"),{type:t})}catch(e){return null}}
function note(msg,n){var re=/^[ \\t]*(photos?|pictures?|images?)[ \\t]*:[^\\n]*$/im;msg=String(msg||"");return re.test(msg)?msg.replace(re,"Photos: "+n+" uploaded"):msg+(msg?"\\n":"")+"Photos: "+n+" uploaded"}
/* JSON body -> a promise of the new JSON text, or null = send unchanged */
function prepJson(raw){var b;try{b=JSON.parse(raw)}catch(e){return null}if(!b||typeof b!=="object"||Array.isArray(b))return null;
 if(b.paPhotosHandled)return null; /* the design uploaded its photos itself (PaPhotos) */
 var given=[];KEYS.forEach(function(k){strs(b[k],given)});
 var datas=[];deepData(b,datas,0);var done=given.filter(function(s){return s.indexOf("/uploads/")>=0});
 var text=String(b.message||"")+" "+String(b.topic||"")+" "+String(b.leadType||"")+" "+given.join(" ");
 var list=datas.length?datas.map(dataBlob).filter(Boolean).slice(0,MAX):(TRADE.test(text)||given.length?chosen(b.message):[]);
 if(!list.length||(done.length&&!datas.length))return null;
 return send(list).then(function(urls){KEYS.forEach(function(k){if(k!=="photos"&&b[k]!=null){var s=[];strs(b[k],s);if(s.some(function(x){return /^data:/i.test(x)})||k==="photos[]")delete b[k]}});scrub(b,0);
  b.photos=urls;if(b.tradeIn&&typeof b.tradeIn==="object"){b.tradeIn.photos=urls.slice();delete b.tradeIn.photosNotUploaded}b.message=note(b.message,urls.length);picked=[];return JSON.stringify(b)})}
/* FormData / URLSearchParams body -> a promise of the new body, or null */
function prepForm(body){var isFD=typeof FormData!=="undefined"&&body instanceof FormData;
 if(isFD){var ents=[];body.forEach(function(v,k){ents.push([k,v])});var imgs=ents.filter(function(e){return typeof e[1]!=="string"&&isImg(e[1])});
  /* photo files inside the inquiry: every one becomes an optimized JPEG (batch under 10 MB); api/lead.php stores them */
  if(imgs.length){var st=function(t){ui("busy",t+" Please keep this page open.")};st("Optimizing photos\\u2026");
   return process(imgs.map(function(e){return e[1]}),st).then(function(ph){if(!ph.length)throw new Error("decode");ui("busy","Sending\\u2026 Please keep this page open.");
    var n=new FormData(),k=0,key=imgs[0][0];ents.forEach(function(e){if(typeof e[1]==="string")n.append(e[0],e[0]==="message"?note(e[1],ph.length):e[1])});
    ph.forEach(function(p){n.append(key,p.blob,p.name)});picked=[];return n},function(e){ui("error",why(e)+FAIL_TAIL);var err=new Error(why(e));err.paPhotos=true;throw err})}}
 var text="";try{body.forEach(function(v,k){if(typeof v==="string")text+=" "+k+" "+v.slice(0,400)})}catch(e){}
 if(!TRADE.test(text))return null;var list=chosen(body.get&&body.get("message"));if(!list.length)return null;
 return send(list).then(function(urls){KEYS.forEach(function(k){try{body.delete(k)}catch(e){}});urls.forEach(function(u){body.append("photos",u)});try{if(body.get("message")!=null)body.set("message",note(body.get("message"),urls.length))}catch(e){}picked=[];return body})}
function prep(url,body){try{if(!LEAD.test(String(url||"").split("#")[0])||/\\/api\\/leads\\/upload/i.test(String(url)))return null;
 if(typeof body==="string")return prepJson(body);
 if(body&&typeof body==="object"&&typeof body.append==="function"&&typeof body.forEach==="function")return prepForm(body)}catch(e){}return null}
/* photos that could not be optimized / uploaded: the inquiry is NOT sent (never a lead silently without its photos) */
var F0=window.fetch;
if(F0){window.fetch=function(input,init){
  try{var url=typeof input==="string"||input instanceof URL?String(input):input&&input.url;
   var p=init&&prep(url,init.body);
   if(p)return p.then(function(nb){var i={};for(var k in init)i[k]=init[k];if(nb!=null)i.body=nb;return F0.call(window,input,i)},function(e){return Promise.reject(new TypeError(e&&e.message||"Photo upload failed"))});
   if(!init&&typeof Request!=="undefined"&&input instanceof Request&&LEAD.test(url)&&/^post$/i.test(input.method)){var rq=input.clone();
    return rq.text().then(function(t){var q=prepJson(t);return q?q.then(function(nb){return F0.call(window,nb!=null?new Request(input,{body:nb}):input)}):F0.call(window,input)})}
  }catch(e){}
  return F0.apply(this,arguments)}}
var X=window.XMLHttpRequest&&XMLHttpRequest.prototype;
if(X){var o=X.open,s=X.send;X.open=function(m,u){this.__paU=u;return o.apply(this,arguments)};
 X.send=function(b){var x=this;try{var p=prep(x.__paU,b);if(p){p.then(function(nb){s.call(x,nb!=null?nb:b)},function(){["error","loadend"].forEach(function(t){try{x.dispatchEvent(new ProgressEvent(t))}catch(e){}})});return}}catch(e){}return s.apply(this,arguments)}}
})();`;

/** the inline <script> for the <head> of a public page ('' when switched off with LEAD_PHOTO_UPLOADS=off) */
export function leadPhotosScript(): string {
  if (process.env.LEAD_PHOTO_UPLOADS === 'off') return '';
  return `<script data-pa-lead-photos="3">${RUNTIME}</script>`;
}

/**
 * Puts the script into a page, whatever the design's markup: right after <head> (never a <header>), else right after
 * <html>, else at the very top. Pages that already have it are left alone.
 */
export function injectLeadPhotos(html: string): string {
  const s = leadPhotosScript();
  if (!s || html.includes('data-pa-lead-photos')) return html;
  const head = /<head(?:\s[^>]*)?>/i;
  if (head.test(html)) return html.replace(head, (m) => m + s);
  const root = /<html(?:\s[^>]*)?>/i;
  if (root.test(html)) return html.replace(root, (m) => m + s);
  return s + html;
}
