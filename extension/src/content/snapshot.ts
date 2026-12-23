import { isSensitiveField } from '../core/policy';
import type { PageElement, Preview, PreviewField, Snapshot } from '../core/types';
import { accessibleName, contextOf, hash, inViewport, isEditable, isField, isSearch, isVisible, roleOf, submitsForm, text, valueOf, walk } from './dom';

const SELECTOR = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'summary', '[contenteditable="true"]', '[contenteditable=""]', '[onclick]',
  ...['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'tab', 'menuitem', 'option', 'switch'].map((r) => `[role="${r}"]`),
].join(',');
const MAX_ELEMENTS = 120;

/** Controls from the latest reading, so an id can only mean what the planner saw. */
let known = new Map<number, { el: Element; signature: string }>();
let version = '';
let counter = 0;

export function sensitive(el: Element): boolean {
  return isSensitiveField({
    type: el instanceof HTMLInputElement ? el.type : undefined,
    autocomplete: el.getAttribute('autocomplete') ?? undefined,
    name: `${el.getAttribute('name') ?? ''} ${el.id}`,
    label: accessibleName(el),
  });
}

const signatureOf = (el: Element) => `${roleOf(el)}|${accessibleName(el)}`;

function redact(s: string): string {
  return s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').replace(/\d(?:[ -]?\d){7,}/g, '[number]');
}

/** Page text without drafts: rich editors keep what the user typed in ordinary text. */
function publicText(root: HTMLElement | null): string {
  let out = root?.innerText ?? '';
  for (const el of walk(document, '[contenteditable="true"],[contenteditable=""],[role="textbox"]')) {
    const draft = (el as HTMLElement).innerText?.trim();
    if (draft) out = out.split(draft).join(' ');
  }
  return out;
}

export function readPage(): Snapshot {
  known = new Map();
  let hiddenSensitive = 0;
  const found: Element[] = [];
  for (const el of walk(document, SELECTOR)) {
    if (el.closest('[data-karta]') || !roleOf(el)) continue;
    // Styled checkboxes are often invisible inputs under a visible label.
    const shown = isVisible(el) || (el instanceof HTMLInputElement && /checkbox|radio/.test(el.type) && [...(el.labels ?? [])].some(isVisible));
    if (!shown) continue;
    if ((isEditable(el)) && sensitive(el)) { hiddenSensitive++; continue; }
    found.push(el);
  }
  // Keep what the user can see first, then fields, then the rest in page order.
  const rank = (el: Element) => (inViewport(el) ? 0 : isEditable(el) ? 1 : 2);
  const kept = found.map((el, i) => ({ el, i, r: rank(el) })).sort((a, b) => a.r - b.r || a.i - b.i).slice(0, MAX_ELEMENTS).sort((a, b) => a.i - b.i);

  const elements: PageElement[] = kept.map(({ el }) => {
    const id = ++counter;
    const name = redact(accessibleName(el));
    known.set(id, { el, signature: signatureOf(el) });
    const item: PageElement = { id, role: roleOf(el)!, name };
    const context = contextOf(el, name);
    if (context) item.context = redact(context);
    if (isSearch(el)) item.search = true;
    else if (submitsForm(el)) item.submits = true;
    if (el instanceof HTMLInputElement && /checkbox|radio/.test(el.type)) item.checked = el.checked;
    else if (el.hasAttribute('aria-checked')) item.checked = el.getAttribute('aria-checked') === 'true';
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
    if (isEditable(el)) item.filled = !!(el instanceof HTMLSelectElement ? el.value : valueOf(el));
    if (el instanceof HTMLSelectElement) item.options = [...el.options].slice(0, 40).map((o) => text(o.textContent, 40));
    if (inViewport(el)) item.inView = true;
    return item;
  });

  version = hash(location.href + '\n' + elements.map((e) => `${e.role}|${e.name}`).join('\n')) + '-' + counter;
  const main = document.querySelector('main,[role="main"],article') as HTMLElement | null;
  return {
    version, url: location.href, title: text(document.title, 120), elements,
    text: redact(text(publicText(main ?? document.body), 1200)),
    hasMedia: !!mediaElement(), hiddenSensitive,
  };
}

/** The control behind an id, or null when the page no longer matches the reading. */
export function resolve(id: number, seen: string): Element | null {
  const k = known.get(id);
  if (!k || seen !== version || !k.el.isConnected || signatureOf(k.el) !== k.signature) return null;
  return k.el;
}

/** Read the live draft around a control, for the approval card. Stays on this device. */
export function preview(id: number, seen: string): Preview | null {
  const el = resolve(id, seen);
  if (!el) return null;
  let scope: ParentNode = el.closest('form,[role="dialog"],dialog') ?? document;
  let editable = [...walk(scope, 'input,select,textarea,[contenteditable="true"],[contenteditable=""]')];
  if (!editable.length) { scope = document; editable = [...walk(document, 'input,select,textarea,[contenteditable="true"],[contenteditable=""]')]; }
  const fields: PreviewField[] = [];
  const raw: string[] = [];
  const add = (label: string, value: string) => { fields.push({ label, value: value.slice(0, 600) }); };
  for (const f of editable) {
    if (f.closest('[data-karta]')) continue;
    const label = accessibleName(f) || 'Unlabelled field';
    if (f instanceof HTMLInputElement && (f.type === 'checkbox' || f.type === 'radio')) {
      raw.push(`${label}=${f.checked}`);
      if (f.checked) add(contextOf(f, label) ?? label, label);
    } else if (isEditable(f) && isVisible(f)) {
      const v = valueOf(f);
      raw.push(`${label}=${v}`);
      if (sensitive(f)) add(label, v ? '(hidden)' : '(empty)');
      else if (v) add(label, v);
    }
  }
  const people = recipientHints(scope);
  if (people) { fields.unshift({ label: 'To', value: people }); raw.push(`to=${people}`); }
  return { hash: hash([location.href, signatureOf(el), ...raw].join('\u0001')), target: accessibleName(el), url: location.href, title: text(document.title, 120), fields };
}

/** Chat and mail apps show the recipient outside any input. */
function recipientHints(scope: ParentNode): string {
  if (location.hostname === 'web.whatsapp.com') return text(document.querySelector('#main header [title], #main header span[dir="auto"]')?.textContent);
  if (location.hostname === 'mail.google.com') return text([...scope.querySelectorAll('[email]')].map((e) => e.getAttribute('email')).join(', '), 300);
  return text(document.querySelector('[data-recipient]')?.textContent);
}

export function mediaElement(): HTMLMediaElement | null {
  const all = [...walk(document, 'video,audio')] as HTMLMediaElement[];
  const area = (m: Element) => { const r = m.getBoundingClientRect(); return r.width * r.height; };
  return all.find((m) => !m.paused && !m.muted) ?? all.filter((m) => m instanceof HTMLVideoElement).sort((a, b) => area(b) - area(a))[0] ?? all[0] ?? null;
}

export { isField };
