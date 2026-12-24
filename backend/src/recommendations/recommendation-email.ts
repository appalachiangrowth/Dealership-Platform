/** "Peerless Auto Sales recommended a vehicle for you" — pure function, no database (same look as the lead e-mail). */

import { EMAIL_COLORS as C } from '../mail/email-colors.js';

export interface RecommendationEmailInput {
  fromName: string;
  fromPhone: string;
  fromEmail: string;
  /** the vehicle is the receiver's own (the sender found it in the search), not the sender's */
  own: boolean;
  title: string;
  /** without the trim, for the subject */
  shortTitle: string;
  price: string;
  mileage: string;
  stock: string;
  message: string;
  /** full https:// address, "" = none */
  photo: string;
  portalUrl: string;
  listingUrl: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildRecommendationEmail(i: RecommendationEmailInput): { subject: string; text: string; html: string } {
  const lead = i.own ? `${i.fromName} sent you a recommendation for one of your vehicles` : `${i.fromName} recommended this vehicle to you`;
  const subject = (i.own ? `${i.fromName} sent you a recommendation: your ${i.shortTitle}` : `${i.fromName} recommended a vehicle for you: ${i.shortTitle}`).slice(0, 250);
  const rows: [string, string][] = ([['Price', i.price], ['Mileage', i.mileage], ['Stock', i.stock]] as [string, string][]).filter(([, v]) => v);
  const contact = [i.fromPhone, i.fromEmail].filter(Boolean).join(' · ');

  const text = [
    `${lead}.`,
    '',
    i.title,
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(i.message ? ['', `Note from ${i.fromName}:`, i.message] : []),
    '',
    `View it in your portal: ${i.portalUrl}`,
    ...(i.listingUrl ? [`Vehicle page: ${i.listingUrl}`] : []),
    ...(contact ? ['', `Contact ${i.fromName}: ${contact}`] : []),
    '',
    'Sent by Appalachian Growth Solutions',
  ].join('\n');

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.background};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${C.body};border-radius:12px;overflow:hidden;border:1px solid ${C.border}">
<tr><td style="padding:22px 28px;border-bottom:1px solid ${C.border}">
<div style="font-size:20px;font-weight:800;color:${C.heading}">${esc(lead)}</div>
</td></tr>
${i.photo ? `<tr><td><a href="${esc(i.portalUrl)}"><img src="${esc(i.photo)}" alt="${esc(i.title)}" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>` : ''}
<tr><td style="padding:22px 28px 6px">
<div style="font-size:18px;font-weight:700;color:${C.heading}">${esc(i.title)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:8px">${rows.map(([k, v]) => `<tr><td style="padding:4px 24px 4px 0;color:${C.muted};font-size:13px">${esc(k)}</td><td style="padding:4px 0;color:${C.text};font-size:14px;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
${i.message ? `<div style="margin-top:16px;font-size:13px;color:${C.muted}">Note from ${esc(i.fromName)}</div><div style="margin-top:4px;padding:12px 14px;background:${C.body};border:1px solid ${C.border};border-radius:8px;font-size:14px;line-height:1.55;color:${C.text};white-space:pre-wrap">${esc(i.message)}</div>` : ''}
</td></tr>
<tr><td style="padding:18px 28px 6px">
<a href="${esc(i.portalUrl)}" style="display:inline-block;background:${C.heading};color:${C.body};text-decoration:none;font-size:14px;font-weight:700;padding:12px 20px;border-radius:8px">View in your portal</a>
${i.listingUrl ? `<a href="${esc(i.listingUrl)}" style="display:inline-block;margin-left:14px;color:${C.heading};text-decoration:underline;font-size:14px;font-weight:600;padding:12px 0">See the vehicle page</a>` : ''}
</td></tr>
<tr><td style="padding:14px 28px 24px;font-size:13px;color:${C.muted}">${contact ? `Contact ${esc(i.fromName)}: ${esc(contact)}<br>` : ''}<span style="color:${C.muted}">Sent by Appalachian Growth Solutions</span></td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}
