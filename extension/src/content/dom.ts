import type { Role } from '../core/types';

/** Tidied and cut to `max`. A cut through an emoji drops it, because half of one cannot be sent. */
export const text = (s: string | null | undefined, max = 80) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
export const isField = (el: Element): el is Field =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

/** Visible to a person: laid out, not hidden, not inside an aria-hidden or inert region. */
export function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  return !el.closest('[aria-hidden="true"],[inert]');
}

export const inViewport = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
};

/** Walk the page, including open shadow roots. */
export function* walk(root: ParentNode, selector: string): Generator<Element> {
  for (const el of root.querySelectorAll('*')) {
    if (el.matches(selector)) yield el;
    if (el.shadowRoot) yield* walk(el.shadowRoot, selector);
  }
}

const byIds = (el: Element, ids: string) => {
  const root = el.getRootNode() as Document | ShadowRoot;
  return text(ids.split(/\s+/).map((id) => root.getElementById(id)?.textContent ?? '').join(' '));
};

function labelText(label: Element): string {
  const copy = label.cloneNode(true) as Element;
  copy.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove());
  return text(copy.textContent);
}

/** A practical subset of the accessible-name rules. */
export function accessibleName(el: Element): string {
  const ref = el.getAttribute('aria-labelledby');
  if (ref) { const n = byIds(el, ref); if (n) return n; }
  const aria = text(el.getAttribute('aria-label'));
  if (aria) return aria;
  if (isField(el)) {
    const label = [...(el.labels ?? [])].map(labelText).filter(Boolean).join(' ');
    if (label) return text(label);
    if (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(el.type)) {
      return text(el.value) || (el.type === 'submit' ? 'Submit' : el.type === 'reset' ? 'Reset' : '');
    }
    if (el instanceof HTMLInputElement && el.type === 'image') return text(el.alt) || 'Submit';
    return text(el.getAttribute('placeholder')) || text(el.title) || text(el.name.replace(/[_-]+/g, ' '));
  }
  if ((el as HTMLElement).isContentEditable) return text(el.getAttribute('data-placeholder') ?? el.getAttribute('aria-placeholder') ?? el.getAttribute('title')) || 'Text box';
  const own = text((el as HTMLElement).innerText ?? el.textContent);
  if (own) return own;
  const img = el.querySelector('img[alt],svg title,[aria-label]');
  return text(img?.getAttribute('alt') ?? img?.getAttribute('aria-label') ?? img?.textContent) || text(el.getAttribute('title'));
}

export function roleOf(el: Element): Role | null {
  const r = el.getAttribute('role');
  const known: Role[] = ['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'tab', 'menuitem', 'option', 'switch'];
  if (r && known.includes(r as Role)) return r as Role;
  if (el instanceof HTMLSelectElement) return 'combobox';
  if (el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable) return 'textbox';
  if (el instanceof HTMLInputElement) {
    if (el.type === 'hidden' || el.type === 'file') return null;
    if (['submit', 'button', 'reset', 'image'].includes(el.type)) return 'button';
    if (el.type === 'checkbox' || el.type === 'radio') return el.type;
    return el.type === 'search' ? 'searchbox' : 'textbox';
  }
  if (el instanceof HTMLAnchorElement) return 'link';
  return 'button';
}

export const isEditable = (el: Element) =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable ||
  (el instanceof HTMLInputElement && !['submit', 'button', 'reset', 'image', 'hidden', 'file', 'checkbox', 'radio'].includes(el.type));

export function valueOf(el: Element): string {
  if (el instanceof HTMLSelectElement) return text(el.selectedOptions[0]?.textContent, 500);
  if (isField(el)) return el.value;
  return ((el as HTMLElement).innerText ?? '').trim();
}

/** True when the control's form (or the control) is a search. */
export function isSearch(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'search') return true;
  if (el.getAttribute('role') === 'searchbox' || el.closest('[role="search"],search')) return true;
  const form = el.closest('form');
  const boxes = (form ? [...form.elements] : [el]).filter((f) => isEditable(f));
  if (form && boxes.length !== 1) return false;
  const box = boxes[0];
  if (!box || (form && form.method === 'post')) return false;
  const hint = `${box.getAttribute('name')} ${box.getAttribute('aria-label')} ${box.getAttribute('placeholder')} ${box.id}`;
  // The visible label may come from another element, or from an editor's own placeholder.
  return /\bsearch|\bq\b|query|खोज/i.test(hint) || /^(search|find)\b|^खोज/i.test(accessibleName(box));
}

/** Whether activating this control submits a form. */
export function submitsForm(el: Element): boolean {
  const b = el.closest('button,input') as HTMLButtonElement | HTMLInputElement | null;
  return !!b?.form && (b.type === 'submit' || b.type === 'image');
}

/** Nearest group or heading label, to separate two controls with the same name. */
export function contextOf(el: Element, name: string): string | undefined {
  let node: Element | null = el.parentElement;
  for (let i = 0; node && i < 6; i++, node = node.parentElement) {
    const label = text(node.getAttribute('aria-label')) || text(node.querySelector(':scope > legend, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > header h2, :scope > header h3')?.textContent, 60);
    if (label && label !== name) return label;
  }
  return undefined;
}

export function hash(s: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
