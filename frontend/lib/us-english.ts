/**
 * US English on every storefront, whatever the design (built-in or an uploaded theme ZIP) — no theme file is edited.
 *
 * UK spellings and UK car-dealer words become their US forms, case kept: tyres → tires, colour → color,
 * enquiry → inquiry, centre → center, licence → license, petrol → gas, number plate → license plate,
 * part exchange → trade-in, MOT → inspection, service history → service records, "All stock" → "All inventory" …
 * (the full list is RULES below). Only words a visitor reads change:
 *  - usEnglishHtml(): on the server, the text between tags, <title>, and the placeholder / title / alt / aria-label
 *    attributes (plus meta descriptions and the value of submit buttons). Never inside <script>, <style>, <textarea>,
 *    <pre>/<code>/<template>, never class names, links, ids, form values or any other attribute.
 *  - US_ENGLISH_RUNTIME: in the browser, the same rules for text the design's scripts draw after the page loads
 *    (vehicle cards, detail pages …), followed with a MutationObserver. What visitors type is never touched.
 * Words match whole only ("Stock number", "bootstrap", "real estate", "centered-grid" stay as they are); "Estate",
 * "Finance", "Deposit" and "Boot" change only when they are a whole label on their own.
 *
 * Switch off with US_ENGLISH=off.
 */

type Rules = { words: Record<string, string>; phrases: [string, string][]; upperWords: Record<string, string>; labels: Record<string, string> };

export const RULES: Rules = {
 "words": {
  "tyre": "tire",
  "tyres": "tires",
  "enquiry": "inquiry",
  "enquiries": "inquiries",
  "enquire": "inquire",
  "enquired": "inquired",
  "enquires": "inquires",
  "enquiring": "inquiring",
  "colour": "color",
  "colours": "colors",
  "coloured": "colored",
  "colourful": "colorful",
  "colouring": "coloring",
  "colourway": "colorway",
  "colourways": "colorways",
  "specialise": "specialize",
  "specialised": "specialized",
  "specialises": "specializes",
  "specialising": "specializing",
  "authorise": "authorize",
  "authorised": "authorized",
  "authorises": "authorizes",
  "authorising": "authorizing",
  "authorisation": "authorization",
  "unauthorised": "unauthorized",
  "organise": "organize",
  "organised": "organized",
  "organises": "organizes",
  "organising": "organizing",
  "organisation": "organization",
  "organisations": "organizations",
  "personalise": "personalize",
  "personalised": "personalized",
  "personalises": "personalizes",
  "personalising": "personalizing",
  "personalisation": "personalization",
  "customise": "customize",
  "customised": "customized",
  "customises": "customizes",
  "customising": "customizing",
  "customisation": "customization",
  "centre": "center",
  "centres": "centers",
  "centred": "centered",
  "centring": "centering",
  "catalogue": "catalog",
  "catalogues": "catalogs",
  "favourite": "favorite",
  "favourites": "favorites",
  "favourited": "favorited",
  "licence": "license",
  "licences": "licenses",
  "licenced": "licensed",
  "aluminium": "aluminum",
  "kerb": "curb",
  "kerbs": "curbs",
  "windscreen": "windshield",
  "windscreens": "windshields",
  "fuelled": "fueled",
  "fuelling": "fueling",
  "travelling": "traveling",
  "travelled": "traveled",
  "traveller": "traveler",
  "travellers": "travelers",
  "cancelled": "canceled",
  "cancelling": "canceling",
  "petrol": "gas",
  "bonnet": "hood",
  "gearbox": "transmission",
  "gearboxes": "transmissions",
  "logbook": "title",
  "saloon": "sedan",
  "saloons": "sedans",
  "recognise": "recognize",
  "recognised": "recognized",
  "recognises": "recognizes",
  "recognising": "recognizing",
  "realise": "realize",
  "realised": "realized",
  "realises": "realizes",
  "realising": "realizing",
  "prioritise": "prioritize",
  "prioritised": "prioritized",
  "prioritising": "prioritizing",
  "optimise": "optimize",
  "optimised": "optimized",
  "optimises": "optimizes",
  "optimising": "optimizing",
  "optimisation": "optimization",
  "minimise": "minimize",
  "minimised": "minimized",
  "minimising": "minimizing",
  "maximise": "maximize",
  "maximised": "maximized",
  "maximising": "maximizing",
  "finalise": "finalize",
  "finalised": "finalized",
  "finalising": "finalizing",
  "summarise": "summarize",
  "summarised": "summarized",
  "summarising": "summarizing",
  "apologise": "apologize",
  "apologised": "apologized",
  "analyse": "analyze",
  "analysed": "analyzed",
  "analyses": "analyzes",
  "analysing": "analyzing",
  "utilise": "utilize",
  "utilised": "utilized",
  "categorise": "categorize",
  "categorised": "categorized",
  "standardise": "standardize",
  "standardised": "standardized",
  "synchronise": "synchronize",
  "synchronised": "synchronized",
  "visualise": "visualize",
  "visualised": "visualized",
  "emphasise": "emphasize",
  "emphasised": "emphasized",
  "normalise": "normalize",
  "normalised": "normalized",
  "memorise": "memorize",
  "behaviour": "behavior",
  "behaviours": "behaviors",
  "labour": "labor",
  "honour": "honor",
  "neighbour": "neighbor",
  "neighbours": "neighbors",
  "neighbouring": "neighboring",
  "programme": "program",
  "programmes": "programs",
  "metre": "meter",
  "metres": "meters",
  "litre": "liter",
  "litres": "liters",
  "kilometre": "kilometer",
  "kilometres": "kilometers",
  "grey": "gray",
  "greyed": "grayed",
  "whilst": "while",
  "amongst": "among",
  "learnt": "learned",
  "spelt": "spelled",
  "enrol": "enroll",
  "enrolment": "enrollment",
  "fulfil": "fulfill",
  "fulfilment": "fulfillment",
  "modelling": "modeling",
  "modelled": "modeled",
  "labelled": "labeled",
  "labelling": "labeling",
  "signalling": "signaling",
  "focussed": "focused",
  "judgement": "judgment",
  "postcode": "ZIP code",
  "postcodes": "ZIP codes",
  "defence": "defense",
  "offence": "offense",
  "manoeuvre": "maneuver",
  "manoeuvres": "maneuvers",
  "handbrake": "parking brake",
  "cambelt": "timing belt",
  "satnav": "navigation"
 },
 "phrases": [
  [
   "number[ -]plates",
   "license plates"
  ],
  [
   "number[ -]plate",
   "license plate"
  ],
  [
   "part[ -]exchanges",
   "trade-ins"
  ],
  [
   "part[ -]exchange",
   "trade-in"
  ],
  [
   "log books?",
   "title"
  ],
  [
   "road tax",
   "registration fees"
  ],
  [
   "car parks",
   "parking lots"
  ],
  [
   "car park",
   "parking lot"
  ],
  [
   "hpi checks?",
   "vehicle history report"
  ],
  [
   "service history",
   "service records"
  ],
  [
   "test drive booking",
   "schedule test drive"
  ],
  [
   "book a test drive",
   "schedule a test drive"
  ],
  [
   "book your test drive",
   "schedule your test drive"
  ],
  [
   "sat nav",
   "navigation"
  ],
  [
   "people carriers",
   "minivans"
  ],
  [
   "people carrier",
   "minivan"
  ],
  [
   "wing mirrors",
   "side mirrors"
  ],
  [
   "wing mirror",
   "side mirror"
  ],
  [
   "estate cars",
   "station wagons"
  ],
  [
   "estate car",
   "station wagon"
  ],
  [
   "boot space",
   "trunk space"
  ],
  [
   "boot capacity",
   "trunk capacity"
  ],
  [
   "in the boot",
   "in the trunk"
  ],
  [
   "all stock",
   "all inventory"
  ],
  [
   "new stock",
   "new inventory"
  ],
  [
   "our stock",
   "our inventory"
  ],
  [
   "view stock",
   "view inventory"
  ],
  [
   "browse stock",
   "browse inventory"
  ],
  [
   "full stock",
   "full inventory"
  ],
  [
   "current stock",
   "current inventory"
  ],
  [
   "stock list",
   "inventory list"
  ],
  [
   "used car stock",
   "used car inventory"
  ],
  [
   "finance options",
   "financing options"
  ],
  [
   "finance application",
   "financing application"
  ],
  [
   "finance calculator",
   "financing calculator"
  ],
  [
   "finance available",
   "financing available"
  ],
  [
   "finance department",
   "financing department"
  ],
  [
   "car finance",
   "car financing"
  ],
  [
   "apply for finance",
   "apply for financing"
  ],
  [
   "deposit amount",
   "down payment amount"
  ],
  [
   "initial deposit",
   "down payment"
  ],
  [
   "no deposit",
   "no down payment"
  ]
 ],
 "upperWords": {
  "MOT": "inspection",
  "MOTs": "inspections"
 },
 "labels": {
  "Estate": "Station Wagon",
  "Estates": "Station Wagons",
  "Finance": "Financing",
  "Deposit": "Down payment",
  "Boot": "Trunk"
 }
} as Rules;

/* one implementation (plain ES5) shared by the server and the browser, so both always give the same result */
const CORE = String.raw`
 var esc=function(s){return s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')};
 var P='(^|[^A-Za-z0-9_\\-./#@$])',A='(?![A-Za-z0-9_\\-])';
 var W=Object.keys(R.words).sort(function(a,b){return b.length-a.length});
 var wordRx=new RegExp(P+'('+W.map(esc).join('|')+')'+A,'gi');
 var phr=R.phrases.map(function(x){return [new RegExp(P+'('+x[0]+')'+A,'gi'),x[1]]});
 var UP=Object.keys(R.upperWords);
 var upRx=new RegExp(P+'('+UP.map(esc).join('|')+')'+A,'g');
 var any=new RegExp('('+W.map(esc).join('|')+'|'+R.phrases.map(function(x){return x[0]}).join('|')+'|'+UP.map(esc).join('|')+')','i');
 function fix(src,rep){if(src.length>1&&src===src.toUpperCase()&&/[A-Z]/.test(src))return rep.toUpperCase();if(/\s/.test(src)&&/^([A-Z][a-z]*[\s-]+)+[A-Z]/.test(src))return rep.replace(/(^|[\s-])([a-z])/g,function(m,a,b){return a+b.toUpperCase()});if(/^[A-Z]/.test(src))return rep.charAt(0).toUpperCase()+rep.slice(1);return rep}
 return function(text){
  if(!text)return text;
  var t=text.trim();
  if(Object.prototype.hasOwnProperty.call(R.labels,t))return text.replace(t,R.labels[t]);
  if(!any.test(text))return text;
  var out=text;
  phr.forEach(function(p){out=out.replace(p[0],function(m,pre,w){return pre+fix(w,p[1])})});
  out=out.replace(wordRx,function(m,pre,w){return pre+fix(w,R.words[w.toLowerCase()])});
  out=out.replace(upRx,function(m,pre,w,off,s){var rep=R.upperWords[w],before=(s.slice(0,off)+pre).replace(/\s+$/,'');return pre+(!before||/[.!?:|\u2022\u00b7\u2014\u2013(\[]$/.test(before)?rep.charAt(0).toUpperCase()+rep.slice(1):rep)});
  return out};
`;
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const us = (new Function('R', CORE) as (r: Rules) => (text: string) => string)(RULES);

/** one piece of visible text in US English */
export function usEnglish(text: string): string {
  return us(text);
}

const TEXT_ATTR = /^(placeholder|title|alt|aria-label)$/i;
function tag(t: string): string {
  const metaText = /^<meta\b/i.test(t) && /\b(name|property)\s*=\s*["']?(description|og:title|og:description|twitter:title|twitter:description|og:image:alt)\b/i.test(t);
  const button = /^<input\b/i.test(t) && /\btype\s*=\s*["']?(submit|button)\b/i.test(t);
  return t.replace(/(\s)([\w:-]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (m: string, sp: string, name: string, eq: string, dq?: string, sq?: string) => {
    const v = dq !== undefined ? dq : (sq ?? '');
    if (!(TEXT_ATTR.test(name) || (metaText && /^content$/i.test(name)) || (button && /^value$/i.test(name)))) return m;
    const nv = us(v);
    return nv === v ? m : sp + name + eq + (dq !== undefined ? '"' + nv + '"' : "'" + nv + "'");
  });
}

/** a whole served page in US English: visible text and text attributes only (see the top of this file) */
export function usEnglishHtml(html: string): string {
  if (process.env.US_ENGLISH === 'off') return html;
  return html.replace(
    /<!--[\s\S]*?-->|<(script|style|textarea|pre|code|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>|<[!/?A-Za-z][^>]*>|[^<]+|</gi,
    (seg: string) =>
      seg.startsWith('<!--') || /^<(script|style|textarea|pre|code|template|noscript)\b/i.test(seg) ? seg : /^<[!/?A-Za-z]/.test(seg) ? tag(seg) : us(seg),
  );
}

/** the browser half, for lib/storefront-ux.ts (an inline script: nothing in it needs escaping) */
export const US_ENGLISH_RUNTIME = String.raw`(function(){
if(window.__paUsEnglish)return;window.__paUsEnglish=1;
var us=(function(R){
 var esc=function(s){return s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')};
 var P='(^|[^A-Za-z0-9_\\-./#@$])',A='(?![A-Za-z0-9_\\-])';
 var W=Object.keys(R.words).sort(function(a,b){return b.length-a.length});
 var wordRx=new RegExp(P+'('+W.map(esc).join('|')+')'+A,'gi');
 var phr=R.phrases.map(function(x){return [new RegExp(P+'('+x[0]+')'+A,'gi'),x[1]]});
 var UP=Object.keys(R.upperWords);
 var upRx=new RegExp(P+'('+UP.map(esc).join('|')+')'+A,'g');
 var any=new RegExp('('+W.map(esc).join('|')+'|'+R.phrases.map(function(x){return x[0]}).join('|')+'|'+UP.map(esc).join('|')+')','i');
 function fix(src,rep){if(src.length>1&&src===src.toUpperCase()&&/[A-Z]/.test(src))return rep.toUpperCase();if(/\s/.test(src)&&/^([A-Z][a-z]*[\s-]+)+[A-Z]/.test(src))return rep.replace(/(^|[\s-])([a-z])/g,function(m,a,b){return a+b.toUpperCase()});if(/^[A-Z]/.test(src))return rep.charAt(0).toUpperCase()+rep.slice(1);return rep}
 return function(text){
  if(!text)return text;
  var t=text.trim();
  if(Object.prototype.hasOwnProperty.call(R.labels,t))return text.replace(t,R.labels[t]);
  if(!any.test(text))return text;
  var out=text;
  phr.forEach(function(p){out=out.replace(p[0],function(m,pre,w){return pre+fix(w,p[1])})});
  out=out.replace(wordRx,function(m,pre,w){return pre+fix(w,R.words[w.toLowerCase()])});
  out=out.replace(upRx,function(m,pre,w,off,s){var rep=R.upperWords[w],before=(s.slice(0,off)+pre).replace(/\s+$/,'');return pre+(!before||/[.!?:|\u2022\u00b7\u2014\u2013(\[]$/.test(before)?rep.charAt(0).toUpperCase()+rep.slice(1):rep)});
  return out};
})({"words":{"tyre":"tire","tyres":"tires","enquiry":"inquiry","enquiries":"inquiries","enquire":"inquire","enquired":"inquired","enquires":"inquires","enquiring":"inquiring","colour":"color","colours":"colors","coloured":"colored","colourful":"colorful","colouring":"coloring","colourway":"colorway","colourways":"colorways","specialise":"specialize","specialised":"specialized","specialises":"specializes","specialising":"specializing","authorise":"authorize","authorised":"authorized","authorises":"authorizes","authorising":"authorizing","authorisation":"authorization","unauthorised":"unauthorized","organise":"organize","organised":"organized","organises":"organizes","organising":"organizing","organisation":"organization","organisations":"organizations","personalise":"personalize","personalised":"personalized","personalises":"personalizes","personalising":"personalizing","personalisation":"personalization","customise":"customize","customised":"customized","customises":"customizes","customising":"customizing","customisation":"customization","centre":"center","centres":"centers","centred":"centered","centring":"centering","catalogue":"catalog","catalogues":"catalogs","favourite":"favorite","favourites":"favorites","favourited":"favorited","licence":"license","licences":"licenses","licenced":"licensed","aluminium":"aluminum","kerb":"curb","kerbs":"curbs","windscreen":"windshield","windscreens":"windshields","fuelled":"fueled","fuelling":"fueling","travelling":"traveling","travelled":"traveled","traveller":"traveler","travellers":"travelers","cancelled":"canceled","cancelling":"canceling","petrol":"gas","bonnet":"hood","gearbox":"transmission","gearboxes":"transmissions","logbook":"title","saloon":"sedan","saloons":"sedans","recognise":"recognize","recognised":"recognized","recognises":"recognizes","recognising":"recognizing","realise":"realize","realised":"realized","realises":"realizes","realising":"realizing","prioritise":"prioritize","prioritised":"prioritized","prioritising":"prioritizing","optimise":"optimize","optimised":"optimized","optimises":"optimizes","optimising":"optimizing","optimisation":"optimization","minimise":"minimize","minimised":"minimized","minimising":"minimizing","maximise":"maximize","maximised":"maximized","maximising":"maximizing","finalise":"finalize","finalised":"finalized","finalising":"finalizing","summarise":"summarize","summarised":"summarized","summarising":"summarizing","apologise":"apologize","apologised":"apologized","analyse":"analyze","analysed":"analyzed","analyses":"analyzes","analysing":"analyzing","utilise":"utilize","utilised":"utilized","categorise":"categorize","categorised":"categorized","standardise":"standardize","standardised":"standardized","synchronise":"synchronize","synchronised":"synchronized","visualise":"visualize","visualised":"visualized","emphasise":"emphasize","emphasised":"emphasized","normalise":"normalize","normalised":"normalized","memorise":"memorize","behaviour":"behavior","behaviours":"behaviors","labour":"labor","honour":"honor","neighbour":"neighbor","neighbours":"neighbors","neighbouring":"neighboring","programme":"program","programmes":"programs","metre":"meter","metres":"meters","litre":"liter","litres":"liters","kilometre":"kilometer","kilometres":"kilometers","grey":"gray","greyed":"grayed","whilst":"while","amongst":"among","learnt":"learned","spelt":"spelled","enrol":"enroll","enrolment":"enrollment","fulfil":"fulfill","fulfilment":"fulfillment","modelling":"modeling","modelled":"modeled","labelled":"labeled","labelling":"labeling","signalling":"signaling","focussed":"focused","judgement":"judgment","postcode":"ZIP code","postcodes":"ZIP codes","defence":"defense","offence":"offense","manoeuvre":"maneuver","manoeuvres":"maneuvers","handbrake":"parking brake","cambelt":"timing belt","satnav":"navigation"},"phrases":[["number[ -]plates","license plates"],["number[ -]plate","license plate"],["part[ -]exchanges","trade-ins"],["part[ -]exchange","trade-in"],["log books?","title"],["road tax","registration fees"],["car parks","parking lots"],["car park","parking lot"],["hpi checks?","vehicle history report"],["service history","service records"],["test drive booking","schedule test drive"],["book a test drive","schedule a test drive"],["book your test drive","schedule your test drive"],["sat nav","navigation"],["people carriers","minivans"],["people carrier","minivan"],["wing mirrors","side mirrors"],["wing mirror","side mirror"],["estate cars","station wagons"],["estate car","station wagon"],["boot space","trunk space"],["boot capacity","trunk capacity"],["in the boot","in the trunk"],["all stock","all inventory"],["new stock","new inventory"],["our stock","our inventory"],["view stock","view inventory"],["browse stock","browse inventory"],["full stock","full inventory"],["current stock","current inventory"],["stock list","inventory list"],["used car stock","used car inventory"],["finance options","financing options"],["finance application","financing application"],["finance calculator","financing calculator"],["finance available","financing available"],["finance department","financing department"],["car finance","car financing"],["apply for finance","apply for financing"],["deposit amount","down payment amount"],["initial deposit","down payment"],["no deposit","no down payment"]],"upperWords":{"MOT":"inspection","MOTs":"inspections"},"labels":{"Estate":"Station Wagon","Estates":"Station Wagons","Finance":"Financing","Deposit":"Down payment","Boot":"Trunk"}});
var D=document,SKIP=/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|CODE|PRE|TEMPLATE|INPUT|SELECT|OPTGROUP)$/,ATTRS=['placeholder','title','alt','aria-label'];
function skip(el){for(var e=el;e&&e!==D.body&&e!==D.documentElement;e=e.parentElement){if(SKIP.test(e.tagName)||e.isContentEditable)return true}return false}
function text(n){var p=n.parentElement;if(!p||skip(p))return;var v=n.nodeValue,w=us(v);if(w!==v)n.nodeValue=w}
function attrs(el){if(el.nodeType!==1||(el.parentElement&&skip(el.parentElement)))return;
 for(var i=0;i<ATTRS.length;i++){var a=ATTRS[i],v=el.getAttribute(a);if(v){var w=us(v);if(w!==v)el.setAttribute(a,w)}}
 if(el.tagName==='INPUT'&&/^(submit|button)$/i.test(el.type)&&el.value){var x=us(el.value);if(x!==el.value)el.value=x}}
function walk(root){if(!root)return;
 if(root.nodeType===3){text(root);return}
 if(root.nodeType!==1)return;
 if(SKIP.test(root.tagName)&&root.tagName!=='INPUT')return;
 attrs(root);
 var tw=D.createTreeWalker(root,5,null),n;while((n=tw.nextNode())){if(n.nodeType===3)text(n);else attrs(n)}}
function title(){var t=D.title,w=us(t);if(w!==t)D.title=w}
var q=[],T=0;function flush(){T=0;var l=q;q=[];for(var i=0;i<l.length;i++)try{walk(l[i])}catch(e){}title()}
function go(){try{walk(D.body);title()}catch(e){}
 if(window.MutationObserver)new MutationObserver(function(ms){for(var i=0;i<ms.length;i++){var m=ms[i];if(m.type==='childList'){for(var j=0;j<m.addedNodes.length;j++)q.push(m.addedNodes[j])}else q.push(m.target)}if(!T)T=setTimeout(flush,30)}).observe(D.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:ATTRS})}
if(D.body)go();else D.addEventListener('DOMContentLoaded',go);
})();`;
