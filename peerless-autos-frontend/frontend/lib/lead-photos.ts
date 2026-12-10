/**
 * Trade-in photos for EVERY design, also uploaded custom designs, without changing the design's own form script.
 *
 * Put into the <head> of every public page (next to the activity tracker, app/[[...path]]/route.ts › finishHtml).
 *
 *  1. Remembers the photos the visitor picks: a capture-phase "change" listener on the document keeps the File objects
 *     of every <input type="file"> (inside or outside a <form>), and of photos dropped on the page — so they are still
 *     there when the design clears, replaces or detaches its input before sending.
 *  2. Catches the inquiry: fetch AND XMLHttpRequest to …/api/lead.php or …/api/leads (JSON text, FormData or
 *     URLSearchParams body). When it is a trade-in / photo inquiry and photos were picked — or the design put the photos
 *     into the request itself as data:image/… text — they are uploaded first to /api/leads/upload (?tenant= of the
 *     address + X-Site-Host, so https://sites.…/?tenant=<dealer> works), and their addresses replace whatever the
 *     design put in "photos" (file names, data URLs, a count …). "Photos: 5 attached" in the message becomes
 *     "Photos: 5 uploaded".
 *  3. Never blocks the inquiry: if the upload fails or takes over 60 s, the inquiry is sent exactly as the design made it
 *     (api/lead.php then still uploads photo files / data URLs that are inside the request).
 *
 * Big photos are scaled to 2000 px JPEG in the browser first (fast on phones, under the 8 MB limit); max 10.
 */

const RUNTIME = `(function(){
if(window.__paLeadPhotos)return;window.__paLeadPhotos=1;
var MAX=10,LIMIT=8*1024*1024,SIDE=2000,UP="/api/leads/upload";
var LEAD=/(^|\\/)api\\/(lead\\.php|leads\\/?)(\\?|#|$)/i;
var KEYS=["photos","photos[]","images","images[]","pictures","attachments","files","tradeInPhotos","trade_photos","tradePhotos","vehiclePhotos","photo","image"];
var picked=[];
function isImg(f){return !!f&&typeof f==="object"&&typeof f.size==="number"&&(/^image\\/(jpe?g|png|webp|heic|heif)$/i.test(f.type||"")||/\\.(jpe?g|png|webp|heic|heif)$/i.test(f.name||""))}
function same(a,b){return a.name===b.name&&a.size===b.size&&a.lastModified===b.lastModified}
function keep(list){for(var i=0;i<list.length;i++){var f=list[i];if(!isImg(f))continue;var dup=false;for(var j=0;j<picked.length;j++)if(same(picked[j],f)){dup=true;break}if(!dup)picked.push(f)}if(picked.length>40)picked=picked.slice(-40)}
document.addEventListener("change",function(e){var t=e.target;if(t&&t.tagName==="INPUT"&&String(t.type).toLowerCase()==="file"&&t.files&&t.files.length)keep(t.files)},true);
document.addEventListener("drop",function(e){var d=e.dataTransfer;if(d&&d.files&&d.files.length)keep(d.files)},true);
function current(){var out=[],ins=document.querySelectorAll("input[type=file]");for(var i=0;i<ins.length;i++){var fs=ins[i].files||[];for(var j=0;j<fs.length;j++)if(isImg(fs[j]))out.push(fs[j])}return out}
/* the photos to send: what the inputs hold now (reflects removals), else what was picked; trimmed to the count the design wrote */
function chosen(text){var l=current();if(!l.length)l=picked.slice();var m=/(?:^|\\n)\\s*(?:photos?|pictures?|images?)\\s*:\\s*(\\d+)/i.exec(text||"");if(m){var n=+m[1];if(n>0&&n<l.length)l=l.slice(-n)}return l.slice(0,MAX)}
function strs(v,out){if(v==null)return;if(typeof v==="string"){out.push(v);return}if(Array.isArray(v))for(var i=0;i<v.length;i++)strs(v[i],out)}
function dataBlob(s){try{var m=/^data:(image\\/(?:jpe?g|png|webp));base64,(.+)$/i.exec(s);if(!m)return null;var b=atob(m[2]),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return new File([a],"photo."+(m[1].split("/")[1].replace("jpeg","jpg")),{type:m[1].toLowerCase()})}catch(e){return null}}
function shrink(f){
 if(f.size<=1500000&&/^image\\/(jpe?g|png|webp)$/i.test(f.type||""))return Promise.resolve(f);
 return new Promise(function(ok){var u=URL.createObjectURL(f),im=new Image();
  im.onload=function(){try{var w=im.naturalWidth,h=im.naturalHeight,s=Math.min(1,SIDE/Math.max(w,h)),c=document.createElement("canvas");c.width=Math.round(w*s);c.height=Math.round(h*s);var x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);c.toBlob(function(b){URL.revokeObjectURL(u);ok(b?new File([b],(f.name||"photo").replace(/\\.[a-z0-9]+$/i,"")+".jpg",{type:"image/jpeg"}):f)},"image/jpeg",0.85)}catch(e){URL.revokeObjectURL(u);ok(f)}};
  im.onerror=function(){URL.revokeObjectURL(u);ok(f)};im.src=u})}
function tenant(){try{var q=new URLSearchParams(location.search);return q.get("tenant")||q.get("pa_tenant")||""}catch(e){return""}}
function upload(list,F){
 return Promise.all(list.map(shrink)).then(function(fs){var fd=new FormData(),n=0,t=tenant();fs.forEach(function(f){if(f&&f.size<=LIMIT&&/^image\\/(jpe?g|png|webp)$/i.test(f.type||"")){fd.append("photos",f,f.name||"photo.jpg");n++}});if(!n)return[];if(t)fd.append("tenant",t);
  var to=new Promise(function(r){setTimeout(function(){r(null)},60000)});
  return Promise.race([F(UP+(t?"?tenant="+encodeURIComponent(t):""),{method:"POST",body:fd,credentials:"same-origin",headers:{"X-Site-Host":location.host}}).then(function(r){return r.ok?r.json():null}),to]).then(function(j){return j&&Array.isArray(j.urls)?j.urls.slice(0,MAX):[]})}).catch(function(){return[]})}
function note(msg,n){var re=/^[ \\t]*(photos?|pictures?|images?)[ \\t]*:[^\\n]*$/im;msg=String(msg||"");return re.test(msg)?msg.replace(re,"Photos: "+n+" uploaded"):msg}
var TRADE=/trade|photo|picture|image/i;
/* JSON body → a promise of the new JSON text, or null = send unchanged */
function prepJson(raw,F){var b;try{b=JSON.parse(raw)}catch(e){return null}if(!b||typeof b!=="object"||Array.isArray(b))return null;
 var given=[];KEYS.forEach(function(k){strs(b[k],given)});
 var datas=given.filter(function(s){return /^data:image\\//i.test(s)}),done=given.filter(function(s){return s.indexOf("/uploads/")>=0});
 var text=String(b.message||"")+" "+String(b.topic||"")+" "+given.join(" ");
 var list=datas.length?datas.map(dataBlob).filter(Boolean).slice(0,MAX):(TRADE.test(text)||given.length?chosen(b.message):[]);
 if(!list.length||(done.length&&!datas.length))return null;
 return upload(list,F).then(function(urls){if(!urls.length)return null;KEYS.forEach(function(k){if(k!=="photos"&&b[k]!=null){var s=[];strs(b[k],s);if(s.some(function(x){return /^data:/i.test(x)})||k==="photos[]")delete b[k]}});b.photos=urls;b.message=note(b.message,urls.length);picked=[];return JSON.stringify(b)})}
/* FormData / URLSearchParams body → a promise of the new body, or null */
function prepForm(body,F){var fd=body,isFD=typeof FormData!=="undefined"&&body instanceof FormData;
 if(isFD){var ents=[],big=false;fd.forEach(function(v,k){ents.push([k,v]);if(isImg(v)&&(v.size>1500000||!/^image\\/(jpe?g|png|webp)$/i.test(v.type||"")))big=true});
  var hasFile=ents.some(function(e){return isImg(e[1])});
  /* the files travel with it (api/lead.php uploads them): big phone photos are scaled down first, so none is over 8 MB */
  if(hasFile){if(!big)return null;return Promise.all(ents.map(function(e){return isImg(e[1])?shrink(e[1]):e[1]})).then(function(vs){var n=new FormData();ents.forEach(function(e,i){var v=vs[i];if(typeof v==="string")n.append(e[0],v);else n.append(e[0],v,v.name||"photo.jpg")});picked=[];return n})}}
 var text="";try{body.forEach(function(v,k){if(typeof v==="string")text+=" "+k+" "+v.slice(0,400)})}catch(e){}
 if(!TRADE.test(text))return null;var list=chosen(body.get&&body.get("message"));if(!list.length)return null;
 return upload(list,F).then(function(urls){if(!urls.length)return null;KEYS.forEach(function(k){try{body.delete(k)}catch(e){}});urls.forEach(function(u){body.append("photos",u)});try{if(body.get("message")!=null)body.set("message",note(body.get("message"),urls.length))}catch(e){}picked=[];return body})}
function prep(url,body,F){try{if(!LEAD.test(String(url||"").split("#")[0])||/\\/api\\/leads\\/upload/i.test(String(url)))return null;
 if(typeof body==="string")return prepJson(body,F);
 if(body&&typeof body==="object"&&typeof body.append==="function"&&typeof body.forEach==="function")return prepForm(body,F)}catch(e){}return null}
var F0=window.fetch;
if(F0){var F=function(a,b){return F0.call(window,a,b)};
 window.fetch=function(input,init){
  try{var url=typeof input==="string"||input instanceof URL?String(input):input&&input.url;
   var p=init&&prep(url,init.body,F);
   if(p)return p.then(function(nb){var i={};for(var k in init)i[k]=init[k];if(nb!=null)i.body=nb;return F0.call(window,input,i)},function(){return F0.call(window,input,init)});
   if(!init&&typeof Request!=="undefined"&&input instanceof Request&&LEAD.test(url)&&/^post$/i.test(input.method)){var rq=input.clone();
    return rq.text().then(function(t){var q=prepJson(t,F);return q?q.then(function(nb){return F0.call(window,nb!=null?new Request(input,{body:nb}):input)}):F0.call(window,input)})}
  }catch(e){}
  return F0.apply(this,arguments)}}
var X=window.XMLHttpRequest&&XMLHttpRequest.prototype;
if(X){var o=X.open,s=X.send;X.open=function(m,u){this.__paU=u;return o.apply(this,arguments)};
 X.send=function(b){var x=this;try{var p=F0&&prep(x.__paU,b,function(a,c){return F0.call(window,a,c)});if(p){p.then(function(nb){s.call(x,nb!=null?nb:b)},function(){s.call(x,b)});return}}catch(e){}return s.apply(this,arguments)}}
})();`;

/** the inline <script> for the <head> of a public page ('' when switched off with LEAD_PHOTO_UPLOADS=off) */
export function leadPhotosScript(): string {
  if (process.env.LEAD_PHOTO_UPLOADS === 'off') return '';
  return `<script data-pa-lead-photos>${RUNTIME}</script>`;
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
