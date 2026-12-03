/**
 * What the server's Facebook Chrome may load. The dealer drives this browser remotely (live view), so it must never
 * become a way to reach other websites, the server itself or the private network behind it.
 *
 *  - Pages (main frame and frames): Facebook only — facebook.com, fbcdn.net, fbsbx.com, messenger.com and their
 *    sub-domains. The only other frame allowed is Google reCAPTCHA (www.google.com/recaptcha/…, www.recaptcha.net),
 *    which Facebook itself embeds in its security checks — without it a dealer could not answer a captcha.
 *  - Everything a Facebook page loads (scripts, pictures, uploads…): the hosts above, facebook.net (Facebook's own
 *    script CDN) and gstatic.com (reCAPTCHA's files).
 *  - Always blocked: file://, chrome:// and other local schemes, localhost / *.localhost / *.local / *.internal,
 *    single-label host names, and every IP address written as a number (127.0.0.1, 169.254.169.254, 10.x, 172.16–31.x,
 *    192.168.x, IPv6 …): Facebook is never reached by a bare IP.
 *  - data:, blob: and about:blank stay allowed (Facebook builds uploads and previews with them; they stay inside Chrome).
 */
export const FB_HOSTS = ['facebook.com', 'fbcdn.net', 'fbsbx.com', 'messenger.com'] as const;
const RESOURCE_HOSTS = [...FB_HOSTS, 'facebook.net', 'gstatic.com'];
const CAPTCHA_FRAMES: { host: string; path: RegExp }[] = [
  { host: 'google.com', path: /^\/recaptcha\// },
  { host: 'recaptcha.net', path: /^\/recaptcha\// },
];

export type NetVerdict = { ok: true } | { ok: false; reason: string };

const under = (host: string, base: string) => host === base || host.endsWith(`.${base}`);

/** a host name that points at the machine itself or a private network, or is an IP address */
export function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  if (h.includes(':')) return true; // IPv6 literal (::1, fe80::, fc00:: …): never Facebook
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true; // 2130706433, 0x7f000001 …
  if (/^[\d.]+$/.test(h) || /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){1,3}$/i.test(h)) return true; // any dotted IP literal
  if (!h.includes('.')) return true; // single-label names resolve inside the network
  return false;
}

/** RFC 1918 / loopback / link-local / CGNAT IPv4 ranges — used for reporting why an address was refused */
export function isPrivateIPv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** is this a Facebook address (https, Facebook host)? — for links the dealer types / pastes */
export function isFacebookUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(String(raw || ''));
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return !isPrivateOrLocalHost(h) && FB_HOSTS.some((b) => under(h, b));
}

/**
 * The decision for one request of the Facebook browser.
 * document = a page or frame load (navigation); otherwise a resource the page loads.
 */
export function checkBrowserUrl(raw: string, document: boolean): NetVerdict {
  const url = String(raw || '');
  if (url === 'about:blank' || url.startsWith('about:srcdoc')) return { ok: true };
  if (url.startsWith('data:') || url.startsWith('blob:')) return { ok: true };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, reason: 'not a web address' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'wss:' && u.protocol !== 'ws:') return { ok: false, reason: `${u.protocol} addresses are not allowed` };
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isPrivateOrLocalHost(h)) {
    return { ok: false, reason: isPrivateIPv4(h) ? 'private network address' : 'local or numeric address' };
  }
  if (FB_HOSTS.some((b) => under(h, b))) return { ok: true };
  if (document) {
    if (CAPTCHA_FRAMES.some((c) => (h === c.host || h === `www.${c.host}`) && c.path.test(u.pathname))) return { ok: true };
    return { ok: false, reason: `${h} is not Facebook` };
  }
  if (RESOURCE_HOSTS.some((b) => under(h, b))) return { ok: true };
  if (CAPTCHA_FRAMES.some((c) => (h === c.host || h === `www.${c.host}`) && c.path.test(u.pathname))) return { ok: true };
  return { ok: false, reason: `${h} is not Facebook` };
}
