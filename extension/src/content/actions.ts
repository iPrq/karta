import { clean } from '../core/matcher';
import type { Action, ActionResult, Profile, ProfileKey } from '../core/types';
import { accessibleName, inViewport, isEditable, isField, isSearch, text, valueOf } from './dom';
import { fillForm, pickOption, setValue } from './formFill';
import { mediaElement, preview, resolve, sensitive } from './snapshot';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (outcome: string): ActionResult => ({ ok: false, outcome });
const STALE: ActionResult = { ok: false, stale: true, outcome: 'The page changed before the action ran.' };

/** Outline the control Karta is about to use, so the user can follow along. */
function flash(el: Element): void {
  const r = el.getBoundingClientRect();
  const box = document.createElement('div');
  box.setAttribute('data-karta', '');
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;left:${r.left - 5}px;top:${r.top - 5}px;width:${r.width + 10}px;height:${r.height + 10}px;box-sizing:border-box;border:3px solid #ffc800;outline:2px solid #15171c;border-radius:8px;`;
  document.documentElement.append(box);
  setTimeout(() => box.remove(), 700);
}

async function reveal(el: Element) {
  if (!inViewport(el)) { el.scrollIntoView({ block: 'center', behavior: 'instant' }); await wait(80); }
  flash(el);
}

/** Run something and report whether the page visibly reacted. */
async function observe(run: () => void): Promise<boolean> {
  const url = location.href;
  let changed = false;
  const on = () => { changed = true; };
  const mo = new MutationObserver((list) => {
    if (list.some((m) => !(m.target as Element).closest?.('[data-karta]') && ![...m.addedNodes, ...m.removedNodes].every((n) => n instanceof Element && n.hasAttribute('data-karta')) || m.type !== 'childList')) changed = true;
  });
  mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener('pagehide', on, { once: true });
  addEventListener('beforeunload', on, { once: true });
  document.addEventListener('change', on, { once: true, capture: true });
  run();
  for (let i = 0; i < 12 && !changed && location.href === url; i++) await wait(100);
  mo.disconnect();
  removeEventListener('pagehide', on); removeEventListener('beforeunload', on); document.removeEventListener('change', on, true);
  return changed || location.href !== url;
}

function press(el: HTMLElement) {
  const opts = { bubbles: true, cancelable: true, composed: true, view: window };
  el.dispatchEvent(new PointerEvent('pointerdown', opts)); el.dispatchEvent(new MouseEvent('mousedown', opts));
  if (el.tabIndex >= 0) el.focus();
  el.dispatchEvent(new PointerEvent('pointerup', opts)); el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.click();
}

/** A box that takes typing, as opposed to a dropdown or a read-only field. */
const takesText = (el: Element) => isEditable(el) && !(el instanceof HTMLSelectElement) && !(el as HTMLInputElement).readOnly && !(el as HTMLInputElement).disabled;

/** The focused control, looking inside open shadow roots. */
function focused(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function pressEnter(el: HTMLElement) {
  const form = isField(el) ? el.form : null;
  const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
  const carryOn = el.dispatchEvent(new KeyboardEvent('keydown', opts));
  el.dispatchEvent(new KeyboardEvent('keyup', opts));
  if (carryOn && form && !(el instanceof HTMLTextAreaElement)) form.requestSubmit();
}

/** Wait for the page to catch up. Rich editors apply typing, and clear a sent message, a moment later. */
async function until(done: () => boolean, ms = 1000): Promise<boolean> {
  for (const end = Date.now() + ms; !done(); await wait(25)) if (Date.now() > end) return false;
  return true;
}

export interface ExecuteRequest { action: Action; version: string; approvedHash?: string; profile?: Profile }

export async function execute({ action, version, approvedHash, profile = {} }: ExecuteRequest): Promise<ActionResult> {
  if (action.action === 'click' || action.action === 'type' || action.action === 'select') {
    const el = resolve(action.element, version) as HTMLElement | null;
    if (!el) return STALE;
    const name = accessibleName(el);
    if (sensitive(el) && action.action !== 'click') return fail('That is a private field. Please fill it in yourself.');
    await reveal(el);
    // Last check, in the same tick as the action: is this still what was approved?
    if (resolve(action.element, version) !== el) return STALE;
    if (approvedHash !== undefined && preview(action.element, version)?.hash !== approvedHash) return STALE;

    if (action.action === 'click') {
      if (takesText(el) && !sensitive(el)) {
        press(el);
        if (focused() !== el) el.focus();
        // Clicking a text box only moves the cursor, which most pages do not react to. The cursor being there is the proof.
        await wait(100);
        if (focused() === el) return { ok: true, verified: true, outcome: `The cursor is in “${name}”. Nothing is typed yet. To enter text, use type on it.` };
        // Some sites swap the box for another, or open a search panel. The next reading shows it.
        const now = focused();
        if (!el.isConnected || (now && takesText(now))) return { ok: true, verified: true, outcome: `Clicked “${name}”, and the page moved the cursor to another box.` };
        return { ok: true, verified: false, outcome: `Clicked “${name}”, but the cursor did not go into it.` };
      }
      const verified = await observe(() => press(el));
      return { ok: true, verified, outcome: verified ? `Clicked “${name}”.` : `Clicked “${name}”, but the page showed no change.` };
    }
    if (action.action === 'select') {
      if (!(el instanceof HTMLSelectElement)) return fail(`“${name}” is not a standard dropdown. Click it instead.`);
      return pickOption(el, action.option) ? { ok: true, verified: true, outcome: `Chose “${action.option}” in “${name}”.` } : fail(`“${name}” has no option “${action.option}”.`);
    }
    const value = action.profile_key ? profile[action.profile_key as ProfileKey] : action.text;
    if (!value) return fail(`Your saved details have no ${action.profile_key ?? 'text'} yet.`);
    if (el instanceof HTMLSelectElement) return pickOption(el, value) ? { ok: true, verified: true, outcome: `Filled “${name}”.` } : fail(`“${name}” has no matching option.`);
    if (isField(el)) {
      if ((el as HTMLInputElement).readOnly || el.disabled) return fail(`“${name}” cannot be edited.`);
      setValue(el, value);
    } else {
      const url = location.href;
      el.focus();
      getSelection()?.selectAllChildren(el);
      // Editors such as Lexical, used by Instagram, learn of the selection from an event and drop text typed before it.
      await wait(50);
      if (resolve(action.element, version) !== el || location.href !== url) return STALE;
      document.execCommand('insertText', false, value);
    }
    if (!(await until(() => clean(valueOf(el)) === clean(value)))) return fail(`“${name}” did not keep the text.`);
    if (!action.submit) return { ok: true, verified: true, outcome: `Filled “${name}”.` };
    // The wait above may have let the page swap this control for another.
    if (resolve(action.element, version) !== el) return STALE;
    const verified = await observe(() => pressEnter(el));
    // Say so plainly, or the planner takes the empty box for a failure and sends the message again.
    if (verified && !isSearch(el) && (await until(() => el.isConnected && !valueOf(el)))) return { ok: true, verified, outcome: `Filled “${name}” and pressed Enter. The box is empty again, so the message was sent.` };
    return { ok: true, verified, outcome: verified ? `Filled “${name}” and pressed Enter.` : `Pressed Enter in “${name}”, but the page showed no change.` };
  }

  if (action.action === 'scroll') {
    const root = document.scrollingElement!;
    const pane = root.scrollHeight > innerHeight + 4 ? root
      : [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] ?? root;
    const before = pane.scrollTop;
    const page = pane.clientHeight * 0.8;
    pane.scrollTo({ top: { up: before - page, down: before + page, top: 0, bottom: pane.scrollHeight }[action.direction], behavior: 'instant' });
    await wait(60);
    const end = action.direction === 'up' || action.direction === 'top' ? 'top' : 'bottom';
    return { ok: true, verified: true, outcome: pane.scrollTop === before ? `Already at the ${end} of the page.` : `Scrolled ${action.direction === 'top' || action.direction === 'bottom' ? `to the ${end}` : action.direction}.` };
  }

  if (action.action === 'media') return media(action.command, action.value ?? 0);

  if (action.action === 'fill_form') {
    if (!Object.values(profile).some(Boolean)) return fail('Your saved details are empty. Add them under My details first.');
    const { filled, left, failed } = fillForm(profile);
    const list = (a: string[]) => a.slice(0, 6).map((n) => text(n, 40)).join(', ') + (a.length > 6 ? ` and ${a.length - 6} more` : '');
    if (!filled.length) return fail(left.length ? `Nothing matched your saved details. Still empty: ${list(left)}.` : 'No empty form fields were found here.');
    return {
      ok: true, verified: !failed.length,
      outcome: `Filled ${filled.length} ${filled.length === 1 ? 'field' : 'fields'}: ${list(filled)}.` + (left.length ? ` Left for you: ${list(left)}.` : '') + (failed.length ? ` Did not take: ${list(failed)}.` : ''),
    };
  }
  return fail('That action does not run on a page.');
}

async function media(command: string, value: number): Promise<ActionResult> {
  const m = mediaElement();
  if (!m) return fail('No video or audio player was found on this page.');
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const good = (outcome: string, verified = true): ActionResult => ({ ok: true, verified, outcome });
  switch (command) {
    case 'play':
      try { await m.play(); } catch { return fail('Chrome blocked playback until you click the page once.'); }
      return good('Playing.', !m.paused);
    case 'pause': m.pause(); return good('Paused.', m.paused);
    case 'mute': m.muted = true; return good('Muted.', m.muted);
    case 'unmute': m.muted = false; return good('Sound on.', !m.muted);
    case 'speed': {
      const rate = Math.min(4, Math.max(0.25, value));
      m.playbackRate = rate; return good(`Speed set to ${rate}x.`, m.playbackRate === rate);
    }
    case 'volume': case 'volume_by': {
      const v = Math.min(1, Math.max(0, (command === 'volume' ? 0 : m.volume) + value / 100));
      m.volume = v; if (v > 0) m.muted = false;
      return good(`Volume at ${Math.round(v * 100)}%.`, Math.abs(m.volume - v) < 0.01);
    }
    default: {
      if (!Number.isFinite(m.duration) || !m.seekable.length) return fail('This player does not allow skipping.');
      const to = Math.min(m.duration, Math.max(0, command === 'seek_to' ? value : m.currentTime + value));
      m.currentTime = to; await wait(150);
      return good(`Moved to ${clock(m.currentTime)}.`, Math.abs(m.currentTime - to) < 2);
    }
  }
}
