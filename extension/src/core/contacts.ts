import type { Contact, MessageApp } from './types';
import { clean, words } from './matcher';

export type ContactMatch =
  | { kind: 'one'; contact: Contact }
  | { kind: 'many'; contacts: Contact[] }
  /** Nobody has this name, but these sound like it. Always ask. */
  | { kind: 'similar'; contacts: Contact[] }
  | { kind: 'none' };

const DEVANAGARI: Record<string, string> = {
  क: 'k', ख: 'k', ग: 'g', घ: 'g', च: 'c', छ: 'c', ज: 'j', झ: 'j', ट: 't', ठ: 't', ड: 'd', ढ: 'd', त: 't', थ: 't', द: 'd', ध: 'd', न: 'n', ण: 'n',
  प: 'p', फ: 'f', ब: 'b', भ: 'b', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 's', ष: 's', स: 's', ह: 'h', '\u0902': 'n', '\u0901': 'n',
};

/** The consonants of a name, in either script. Speech recognition mostly gets the vowels wrong: Pahal, Pahul, Pehel, पहल. */
function sound(word: string): string {
  const latin = /[\u0900-\u097f]/.test(word)
    ? [...word.normalize('NFD')].map((c) => DEVANAGARI[c] ?? (/[अ-औ]/.test(c) ? 'a' : '')).join('')
    : word.replace(/c(?!h)/g, 'k').replace(/ch/g, 'c').replace(/sh/g, 's').replace(/ph/g, 'f').replace(/([kgtdbj])h/g, '$1').replace(/q/g, 'k').replace(/w/g, 'v').replace(/z/g, 'j');
  return (/^[aeiou]/.test(latin) ? 'a' : '') + latin.replace(/[aeiou]/g, '').replace(/(.)\1+/g, '$1');
}

/** A shared first name always returns "many": a high text score cannot settle who was meant. */
export function findContact(spoken: string, contacts: Contact[]): ContactMatch {
  const q = words(clean(spoken));
  if (!q.length) return { kind: 'none' };
  const exact = contacts.filter((c) => words(clean(c.name)).join(' ') === q.join(' '));
  if (exact.length === 1) return { kind: 'one', contact: exact[0]! };
  const hits = contacts.filter((c) => { const n = words(clean(c.name)); return q.every((w) => n.includes(w)); });
  if (hits.length === 1) return { kind: 'one', contact: hits[0]! };
  if (hits.length) return { kind: 'many', contacts: hits };
  const heard = q.map(sound);
  const similar = heard.some((s) => s.length < 2) ? [] : contacts.filter((c) => { const n = words(clean(c.name)).map(sound); return heard.every((s) => n.includes(s)); });
  return similar.length ? { kind: 'similar', contacts: similar } : { kind: 'none' };
}

export const APP_NAMES: Record<MessageApp, string> = { whatsapp: 'WhatsApp', gmail: 'Gmail', telegram: 'Telegram' };

/** Address that opens a draft, or null when the contact has no detail for that app. */
export function draftUrl(app: MessageApp, c: Contact, text: string): string | null {
  const body = encodeURIComponent(text);
  if (app === 'whatsapp') {
    const digits = (c.phone ?? '').replace(/\D/g, '');
    if (digits.length < 10) return null;
    const phone = digits.length === 10 ? `91${digits}` : digits;
    return `https://web.whatsapp.com/send?phone=${phone}&text=${body}`;
  }
  if (app === 'gmail') return c.email ? `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(c.email)}&body=${body}` : null;
  const handle = (c.telegram ?? '').replace(/^@/, '');
  return /^\w{4,32}$/.test(handle) ? `https://t.me/${handle}?text=${body}` : null;
}
