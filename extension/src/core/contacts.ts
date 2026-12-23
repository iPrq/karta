import type { Contact, MessageApp } from './types';
import { clean, words } from './matcher';

export type ContactMatch =
  | { kind: 'one'; contact: Contact }
  | { kind: 'many'; contacts: Contact[] }
  | { kind: 'none' };

/** A shared first name always returns "many": a high text score cannot settle who was meant. */
export function findContact(spoken: string, contacts: Contact[]): ContactMatch {
  const q = words(clean(spoken));
  if (!q.length) return { kind: 'none' };
  const exact = contacts.filter((c) => words(clean(c.name)).join(' ') === q.join(' '));
  if (exact.length === 1) return { kind: 'one', contact: exact[0]! };
  const hits = contacts.filter((c) => { const n = words(clean(c.name)); return q.every((w) => n.includes(w)); });
  if (hits.length === 1) return { kind: 'one', contact: hits[0]! };
  return hits.length ? { kind: 'many', contacts: hits } : { kind: 'none' };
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
