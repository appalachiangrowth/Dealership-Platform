import { BadRequestException } from '@nestjs/common';
import { clean, cleanMl, isEmail } from '../common/util.js';

/**
 * The outside financing company of ONE dealership (Tenant.financingPartner, edited in Platform Admin › dealership ›
 * Settings). While it is set, the financing menu, buttons and popup of that dealership's website lead to this company
 * instead of the built-in financing form. null = the website keeps its own financing setup.
 */
export interface FinancingPartner {
  name: string;
  applyUrl: string;
  /** where customers send their documents (one e-mail to all of them) */
  documentEmails: string[];
  /** what to send, e.g. "paystubs and purchase orders" */
  documents: string;
  phone: string;
  /** note under the popup; an empty line starts a new paragraph */
  disclosure: string;
}

const httpsUrl = (v: unknown): string => {
  try {
    const u = new URL(String(v || '').trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u.href.slice(0, 500) : '';
  } catch {
    return '';
  }
};

/** what Platform Admin sent → the value to store (null = switched off) */
export function cleanFinancingPartner(v: unknown): FinancingPartner | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new BadRequestException('Financing company: unexpected value');
  const o = v as Record<string, unknown>;
  const name = clean(o.name, 60);
  const rawUrl = clean(o.applyUrl, 500);
  if (!name && !rawUrl) return null;
  if (!name) throw new BadRequestException('Financing company: enter its name.');
  const applyUrl = httpsUrl(rawUrl);
  if (!applyUrl) throw new BadRequestException('Financing company: the application link must be a full address starting with https://');
  const emails = (Array.isArray(o.documentEmails) ? o.documentEmails.map(String) : String(o.documentEmails || '').split(/[\s,;]+/)).map((e) => e.trim()).filter(Boolean);
  const wrong = emails.find((e) => !isEmail(e));
  if (wrong) throw new BadRequestException(`Financing company: "${wrong.slice(0, 80)}" is not an e-mail address.`);
  const documentEmails = [...new Map(emails.map((e) => [e.toLowerCase(), e])).values()].slice(0, 5);
  const phone = clean(o.phone, 40);
  const digits = phone.replace(/\D/g, '').length;
  if (phone && (digits < 7 || digits > 15)) throw new BadRequestException('Financing company: check the phone number.');
  return { name, applyUrl, documentEmails, documents: clean(o.documents, 120), phone, disclosure: cleanMl(o.disclosure, 1500).trim() };
}

/** the stored value for the website; anything unusable counts as "not set", so the built-in financing stays */
export function publicFinancingPartner(v: unknown): FinancingPartner | null {
  try {
    return cleanFinancingPartner(v);
  } catch {
    return null;
  }
}
