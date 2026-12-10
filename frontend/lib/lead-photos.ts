/**
 * Trade-in photos for EVERY design, without changing the design's own form script.
 *
 * Put into the <head> of every public page (next to the activity tracker, app/[[...path]]/route.ts › finishHtml).
 * When a design sends an inquiry to api/lead.php (fetch or XMLHttpRequest, JSON body) and the form it came from has
 * photos selected in an <input type="file">, the photos are uploaded first (POST /api/leads/upload → backend
 * /public/leads/upload), their addresses are added to the inquiry as "photos", and the design's own note
 * "Photos: 8 selected (could not be uploaded …)" becomes "Photos: 8 uploaded".
 *
 *  · which photos: the file inputs of the form that was just submitted (or of the box around the clicked button);
 *    else, for a trade-in inquiry, any file input on the page with photos in it
 *  · up to 10 JPG / PNG / WebP (and HEIC where the browser can read it): big photos are scaled to 2000 px / JPEG in the
 *    browser first (fast on phones, always under the 8 MB limit)
 *  · never blocks the inquiry: if the upload fails or takes over 60 s, the inquiry is sent exactly as the design made it
 */

const RUNTIME = `(function(){
if(window.__paLeadPhotos)return;window.__paLeadPhotos=1;
var MAX=10,LIMIT=8*1024*1024,SIDE=2000,RX=/(^|\\/)api\\/lead\\.php(\\?|#|$)/i,last=null;
function near(el){return el&&el.closest?(el.closest("form")||el.closest("[role=dialog],dialog,.modal,section,article,[class*=trade],[id*=trade]")):null}
document.addEventListener("submit",function(e){last=e.target},true);
document.addEventListener("click",function(e){var b=e.target&&e.target.closest&&e.target.closest("button,[type=submit],a[role=button],.btn");if(b){var f=b.form||near(b);if(f)last=f}},true);
function isImg(f){return f&&(/^image\\/(jpe?g|png|webp|heic|heif)$/i.test(f.type||"")||/\\.(jpe?g|png|webp|heic|heif)$/i.test(f.name||""))}
function pick(scope){var out=[];if(!scope||!scope.querySelectorAll)return out;var ins=scope.querySelectorAll("input[type=file]");for(var i=0;i<ins.length;i++){var fs=ins[i].files||[];for(var j=0;j<fs.length&&out.length<MAX;j++)if(isImg(fs[j]))out.push(fs[j])}return out}
function files(body){var l=pick(last);if(!l.length&&/trade|photo/i.test(String(body.topic||"")+" "+String(body.message||"")))l=pick(document);return l}
function shrink(f){
 if(f.size<=1500000&&/^image\\/(jpe?g|png|webp)$/i.test(f.type||""))return Promise.resolve(f);
 return new Promise(function(ok){var u=URL.createObjectURL(f),im=new Image();
  im.onload=function(){try{var w=im.naturalWidth,h=im.naturalHeight,s=Math.min(1,SIDE/Math.max(w,h)),c=document.createElement("canvas");c.width=Math.round(w*s);c.height=Math.round(h*s);var x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);c.toBlob(function(b){URL.revokeObjectURL(u);ok(b?new File([b],(f.name||"photo").replace(/\\.[a-z0-9]+$/i,"")+".jpg",{type:"image/jpeg"}):f)},"image/jpeg",0.85)}catch(e){URL.revokeObjectURL(u);ok(f)}};
  im.onerror=function(){URL.revokeObjectURL(u);ok(f)};im.src=u})}
function upload(list,F){
 return Promise.all(list.map(shrink)).then(function(fs){var fd=new FormData(),n=0;fs.forEach(function(f){if(f&&f.size<=LIMIT&&/^image\\/(jpe?g|png|webp)$/i.test(f.type||"")){fd.append("photos",f,f.name||"photo.jpg");n++}});if(!n)return[];
  var to=new Promise(function(r){setTimeout(function(){r(null)},60000)});
  return Promise.race([F("/api/leads/upload",{method:"POST",body:fd,credentials:"same-origin"}).then(function(r){return r.ok?r.json():null}),to]).then(function(j){return j&&Array.isArray(j.urls)?j.urls.slice(0,MAX):[]})}).catch(function(){return[]})}
function addPhotos(body,urls){body.photos=urls;var note="Photos: "+urls.length+" uploaded";
 var m=String(body.message||"");var re=/^[ \\t]*(photos?|pictures?|images?)[ \\t]*:[^\\n]*$/im;body.message=re.test(m)?m.replace(re,note):m;return body}
function prep(url,raw,F){var body;if(!RX.test(String(url||""))||typeof raw!=="string")return null;try{body=JSON.parse(raw)}catch(e){return null}if(!body||typeof body!=="object"||(body.photos&&body.photos.length))return null;var list=files(body);if(!list.length)return null;
 return upload(list,F).then(function(urls){return urls.length?JSON.stringify(addPhotos(body,urls)):raw})}
var F0=window.fetch;
if(F0){var F=function(a,b){return F0.call(window,a,b)};window.fetch=function(input,init){try{var url=typeof input==="string"?input:input&&input.url;var p=init&&prep(url,init.body,F);if(p)return p.then(function(body){var i={};for(var k in init)i[k]=init[k];i.body=body;return F0.call(window,input,i)})}catch(e){}return F0.apply(this,arguments)}}
var X=window.XMLHttpRequest&&XMLHttpRequest.prototype;
if(X){var o=X.open,s=X.send;X.open=function(m,u){this.__paU=u;return o.apply(this,arguments)};X.send=function(b){var x=this;try{var p=prep(x.__paU,b,F0?function(a,c){return F0.call(window,a,c)}:null);if(p&&F0){p.then(function(nb){s.call(x,nb)});return}}catch(e){}return s.apply(this,arguments)}}
})();`;

/** the inline <script> for the <head> of a public page ('' when switched off with LEAD_PHOTO_UPLOADS=off) */
export function leadPhotosScript(): string {
  if (process.env.LEAD_PHOTO_UPLOADS === 'off') return '';
  return `<script data-pa-lead-photos>${RUNTIME}</script>`;
}
