import type { Action, Effect, PageElement, Snapshot } from './types';
import { clean } from './matcher';

/**
 * The safety gate (section 4.3). It runs in the extension and never asks the
 * planner for an opinion. When an effect is unclear it asks the user.
 */

export interface Decision {
  effect: Effect;
  handling: 'allow' | 'confirm' | 'block';
  reason: string;
}

const RESTRICTED = [
  // Banking and payments
  /(^|\.)bank\.in$/, /netbanking/, /(^|[.-])[a-z]*bank\.(com|co\.in|in|net)$/, /(^|\.)onlinesbi\./, /(^|\.)sbi\.(co\.in|bank\.in)$/,
  /(^|\.)(paytm|phonepe|razorpay|billdesk|paypal|payu|ccavenue|cashfree|mobikwik|npci)\./,
  /(^|\.)pay\.google\.com$/, /(^|\.)checkout\.stripe\.com$/, /(^|\.)wise\.com$/,
  // Government identity
  /(^|\.)uidai\.(gov\.in|net\.in)$/, /(^|\.)incometax\.gov\.in$/, /(^|\.)passportindia\.gov\.in$/,
  /(^|\.)digilocker\.gov\.in$/, /(^|\.)parivahan\.gov\.in$/,
];

export function isRestrictedUrl(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return true; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  if (u.hostname === 'chromewebstore.google.com') return true;
  return RESTRICTED.some((r) => r.test(u.hostname));
}

// \b does not work next to Devanagari, so boundaries are spelled out.
const word = (alternatives: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');

const PURCHASE = word('pay|pay now|payment|buy|buy now|purchase|checkout|check out|place order|order now|place your order|subscribe|donate|recharge|भुगतान|खरीदें|खरीदो');
const IRREVERSIBLE = word(
  'send|submit|delete|remove|discard|erase|post|publish|tweet|reply|confirm|finish|unsubscribe|deactivate|withdraw|transfer|approve|accept|agree|sign|book|enroll|enrol|register|reset|clear all|log ?out|sign ?out|leave|block|unfriend|share|bhejo|bhejein|भेजें|भेजो|जमा|सबमिट|हटाएं|हटाएँ|मिटाएं|पुष्टि|स्वीकार',
);

const SENSITIVE = word(
  'password|passcode|passphrase|passwd|pwd|pin(?! ?code)|mpin|upi pin|otp|one time (?:password|code|passcode)|verification code|security code|2fa|cvv|cvc|card (?:number|no)|credit card|debit card|expiry|account (?:number|no)|ifsc|aadhaar|aadhar|uid number|pan|pan (?:card|number|no)|permanent account number|ssn|passport (?:number|no)|पासवर्ड|ओटीपी|आधार|पैन',
);

/** True for fields that must stay out of the planner's input and Karta's reach. */
export function isSensitiveField(f: { type?: string; autocomplete?: string; name?: string; label?: string }): boolean {
  if (f.type === 'password') return true;
  if (/(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i.test(f.autocomplete ?? '')) return true;
  const spaced = (s = '') => clean(s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '));
  return SENSITIVE.test(spaced(f.name)) || SENSITIVE.test(spaced(f.label));
}

const allow = (effect: Effect, reason: string): Decision => ({ effect, handling: 'allow', reason });
const confirm = (reason: string): Decision => ({ effect: 'irreversible', handling: 'confirm', reason });
const block = (reason: string): Decision => ({ effect: 'irreversible', handling: 'block', reason });

function judgeActivation(el: PageElement): Decision {
  if (!el.name) return confirm('This control has no label, so its effect is unclear.');
  const name = clean(el.name);
  if (PURCHASE.test(name)) return block('Karta leaves payments and purchases to you.');
  if (el.search) return allow('reversible', 'Runs a search.');
  // Ticking a box is undoable; what it means only takes effect on submit.
  if (el.role === 'checkbox' || el.role === 'radio' || el.role === 'switch' || el.role === 'option') {
    return allow('reversible', 'Changes a choice.');
  }
  if (el.submits) return confirm('This submits the form.');
  if (IRREVERSIBLE.test(name)) return confirm(`“${el.name}” may not be undoable.`);
  return allow('reversible', 'Opens or changes something on the page.');
}

export interface PolicyContext {
  snapshot: Snapshot | null;
  goal: string;
  /** True when Karta's own rules produced the action from the user's words. */
  fromUser: boolean;
}

export function evaluate(action: Action, ctx: PolicyContext): Decision {
  const onPage = !['navigate', 'switch_tab', 'draft_message', 'ask_user', 'done'].includes(action.action);
  if (onPage && (!ctx.snapshot || isRestrictedUrl(ctx.snapshot.url))) {
    return block('Karta does not act on banking, payment, government-ID or protected pages.');
  }
  const find = (id: number) => ctx.snapshot?.elements.find((e) => e.id === id);

  switch (action.action) {
    case 'ask_user':
    case 'done':
    case 'scroll':
      return allow('read', 'Only reads or moves the view.');
    case 'media':
      return allow('reversible', 'Changes playback.');
    case 'fill_form':
      return allow('reversible', 'Fills a draft. It is not submitted.');
    case 'switch_tab':
      return allow('reversible', 'Changes tab.');
    case 'draft_message':
      return allow('reversible', 'Opens a draft. It is not sent.');
    case 'navigate': {
      if (isRestrictedUrl(action.url)) return block('Karta does not open banking, payment, government-ID or protected pages.');
      if (ctx.fromUser) return allow('reversible', 'Opens a site you named.');
      // A page could talk the planner into carrying data away in a URL.
      const to = new URL(action.url);
      const sameSite = ctx.snapshot && new URL(ctx.snapshot.url).origin === to.origin;
      const site = to.hostname.replace(/^www\./, '').split('.')[0]!;
      const named = clean(ctx.goal).toLowerCase().includes(site.toLowerCase());
      return sameSite || (named && to.search.length < 120)
        ? allow('reversible', 'Opens a page.')
        : confirm('You did not name this site.');
    }
    case 'click':
    case 'type':
    case 'select': {
      const el = find(action.element);
      if (!el) return block('That control is no longer on the page.');
      if (el.disabled) return block(`“${el.name}” is switched off on this page.`);
      if (action.action === 'click') return judgeActivation(el);
      if (action.action === 'type' && action.submit) {
        return el.search ? allow('reversible', 'Runs a search.') : confirm('Pressing Enter here sends or submits.');
      }
      return allow('reversible', 'Changes a draft.');
    }
  }
}
