/**
 * Vehicle search in the browser, for every design. The matching itself is in the backend (public/vehicle-search.ts),
 * reached through /api/feed-public.php?q=… by the designs' own scripts. This script adds:
 *  · the home search bar's live match count from that same search, so the number is always the one /inventory shows
 *    (some designs first counted the few vehicles loaded on the home page)
 *  · PASearch.match(vehicle, text) for designs that filter inventory.json themselves (Classic, see adaptSearchJs)
 * Search bars: <form data-pa-search> with [data-pa-search-q], [data-pa-search-type], [data-pa-search-count], or the
 * #searchForm / #sq / #stype / #matchN of the current designs. Anything else is left alone.
 * The matching rules below are the browser copy of the backend's: keep both alike.
 */
const SCRIPT = `(function(){if(window.PASearch)return;var D=document;
var FILL={"for":1,sale:1,the:1,and:1,"with":1,vehicle:1,vehicles:1},AL={chevy:"chevrolet",vw:"volkswagen",mercedesbenz:"mercedes",pickup:"truck",pickups:"truck",crossover:"suv",crossovers:"suv"};
function plain(s){s=String(s==null?"":s);return(s.normalize?s.normalize("NFKD").replace(/[\\u0300-\\u036f]/g,""):s).toLowerCase()}
function comp(s){return plain(s).replace(/[^a-z0-9]+/g,"")}
function words(f){var o={},i,j;f.forEach(function(x){var w=plain(x).split(/[^a-z0-9]+/).filter(Boolean).slice(0,20);for(i=0;i<w.length;i++){var r="";for(j=i;j<w.length&&j<i+4;j++){r+=w[j];o[" "+r]=1}}});return Object.keys(o).join("")+" "}
function drive(d){var x=plain(d);return/4x4|4wd|four/.test(x)?"4x4 4wd":/awd|all/.test(x)?"awd":/fwd|front/.test(x)?"fwd":/rwd|rear/.test(x)?"rwd":""}
function kind(b,t){var l=[plain(b),plain(t)],k=["wagon","sedan","coupe","hatchback","convertible"];for(var i=0;i<2;i++){var x=l[i];if(/suv|crossover|sport utility/.test(x))return"suv";if(/truck|pickup/.test(x))return"truck";if(/van/.test(x))return"van";for(var j=0;j<k.length;j++)if(x.indexOf(k[j])>-1)return k[j]}return(plain(t)||plain(b)).trim()}
function doc(v){return{y:v.year?String(v.year):"",s:words([v.make,(v.model||"")+" "+(v.trim||""),String(v.title||"").replace(/^\\s*(19|20)\\d\\d\\b/,"")]),w:words([v.type,v.body,kind(v.body,v.type),v.condition,v.ext,v.engine,v.drivetrain,drive(v.drivetrain),v.trans,v.fuel]),k:comp(v.stock),v:comp(v.vin)}}
function tokens(q){var a=plain(String(q||"").replace(/\\s+/g," ").trim().slice(0,120)).split(/[\\s,;\\/|]+/).map(function(t){return t.replace(/[^a-z0-9]+/g,"")}).filter(Boolean),r=a.filter(function(t){return FILL[t]!==1});return(r.length?r:a).slice(0,8).map(function(t){return Object.prototype.hasOwnProperty.call(AL,t)?AL[t]:t})}
function has(s,t){return s.indexOf(t)>-1}function ends(s,t){var i=s.lastIndexOf(t);return i>-1&&i===s.length-t.length}
function one(d,t){if(d.y&&d.y===t)return 100;var x=has(d.s," "+t+" ");if(/^(19|20)\\d\\d$/.test(t))return x?60:d.k===t?40:0;if(x)return 80;if(d.k===t||d.v===t)return 90;if(has(d.s," "+t))return 60;if(d.y&&d.y.indexOf(t)===0)return 50;if(d.k.indexOf(t)===0)return 40;if(t.length>=3&&has(d.k,t))return 35;if(d.v.indexOf(t)===0||(t.length>=4&&ends(d.v,t))||(t.length>=5&&has(d.v,t)))return 30;return t.length>=3&&has(d.w," "+t)?20:0}
function score(v,q){var t=tokens(q),d=doc(v||{}),n=0;for(var i=0;i<t.length;i++){var s=one(d,t[i])||(t[i].length>3&&t[i].slice(-1)==="s"?one(d,t[i].slice(0,-1)):0);if(!s)return 0;n+=s}return t.length?n:1}
window.PASearch={score:score,match:function(v,q){return score(v,q)>0}};
/* home search bar */
function parts(el){var f=el&&el.closest&&el.closest("form[data-pa-search],#searchForm");if(!f)return null;var h=f.hasAttribute("data-pa-search"),q=f.querySelector(h?"[data-pa-search-q]":"#sq"),t=f.querySelector(h?"[data-pa-search-type]":"#stype"),n=f.querySelector(h?"[data-pa-search-count]":"#matchN");return q&&n&&(el===q||el===t)?{q:q,t:t,n:n}:null}
var T=0,seq=0,skip=0;
function count(p,el,type){var my=++seq,u="/api/feed-public.php?page=1&limit=1",q=p.q.value.trim(),t=p.t?p.t.value:"",k=new URLSearchParams(location.search).get("tenant");if(q)u+="&q="+encodeURIComponent(q);if(t)u+="&body="+encodeURIComponent(t.toLowerCase());if(k)u+="&tenant="+encodeURIComponent(k);
fetch(u,{credentials:"same-origin"}).then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(d){if(my!==seq)return;if(d==null||!isFinite(+d.total))throw 0;var c=String(+d.total);if(p.n.textContent!==c)p.n.textContent=c}).catch(function(){if(my!==seq)return;/* the design's own count */skip=1;try{el.dispatchEvent(new Event(type,{bubbles:true}))}finally{skip=0}})}
function on(e){if(skip||!window.fetch||!window.URLSearchParams)return;var p=parts(e.target);if(!p)return;e.stopImmediatePropagation();clearTimeout(T);var el=e.target,y=e.type;T=setTimeout(function(){count(p,el,y)},p.q===el&&p.q.value.trim()?200:0)}
D.addEventListener("input",on,true)})();`;

export const vehicleSearchScript = () => `<script data-pa data-pa-search-runtime>${SCRIPT}</script>`;

/**
 * Designs that filter the whole list in the browser (Classic's site.js): their plain text comparison becomes
 * PASearch.match. A design written differently is not changed; without the script above it works as before.
 */
export function adaptSearchJs(code: string): string {
  return code.replace(/\bhay\.indexOf\(f\.q\)\s*===?\s*-1/g, '(window.PASearch?!window.PASearch.match(v,f.q):hay.indexOf(f.q)===-1)');
}
