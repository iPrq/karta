import { Approvals } from '../core/approvals';
import { APP_NAMES, draftUrl, findContact } from '../core/contacts';
import { parseDecision } from '../core/wake';
import { parseLocal, type LocalCommand } from '../core/localCommands';
import { candidates, choose, clean, dice } from '../core/matcher';
import { evaluate } from '../core/policy';
import { InvalidAction, parseAction } from '../core/tools';
import { IDLE, type Action, type ActionResult, type Contact, type PageElement, type Pending, type Preview, type ProfileKey, type Snapshot, type Step, type TaskState } from '../core/types';

export const MAX_ACTIONS = 25;
export const MAX_FAILURES = 3;
/** Clicks on one control while the page keeps coming back to the same state. */
export const MAX_REPEATS = 2;

/** The planner saying it did not find something, in English, Hinglish or Hindi. */
const NOT_FOUND = /\b(?:could ?n[o’']?t|could not|can ?not|can[’']?t|did ?n[’']?t|did not|unable to|was ?n[’']?t able to|not able to)\s+(?:find|locate|see)\b|\b(?:not|n[’']t|no\b.*) found\b|\bnah(?:i|in|ee) mil|नहीं मिल/iu;
const LISTEN_AGAIN = 'Not finished yet. The name in the command was probably misheard. Look for a name on the page that sounds nearly the same and use it. If several are equally close, ask the user which one. If none is close, search again with a different spelling, the likely real one, never the same words. Call done only if that has already been tried.';

export class NeedsAccess extends Error { constructor(public url: string) { super('Karta needs access to this site.'); } }
/** The planner could not be reached or refused. */
export class PlannerUnavailable extends Error {}
class Cancelled extends Error {}
/** Ends the task with a message for the user. */
class Halt extends Error {}

export interface HistoryItem { action: string; outcome: string }
export interface PlanRequest { goal: string; snapshot: Snapshot; profileKeys: ProfileKey[]; history: HistoryItem[] }

export interface AgentDeps {
  read(): Promise<Snapshot>;
  preview(id: number, version: string): Promise<Preview | null>;
  runOnPage(action: Action, version: string, approvedHash?: string): Promise<ActionResult>;
  navigate(url: string, newTab: boolean): Promise<ActionResult>;
  switchTab(name: string): Promise<ActionResult>;
  plan(req: PlanRequest, signal: AbortSignal): Promise<{ action: unknown; model?: string }>;
  contacts(): Promise<Contact[]>;
  profileKeys(): Promise<ProfileKey[]>;
  emit(state: TaskState): void;
  sleep(ms: number): Promise<void>;
}

type NewPending = Pending extends infer P ? P extends Pending ? Omit<P, 'id'> : never : never;
const SEND_LABELS = ['send', 'send message', 'send now', 'submit', 'submit form', 'submit application', 'भेजें', 'भेजो', 'जमा करें', 'सबमिट करें'];
const EDITABLE = new Set(['textbox', 'searchbox', 'combobox']);
const PAGE_ACTIONS = new Set(['click', 'type', 'select']);
/** A site's own voice search. The planner mistakes it for a way to listen to the user, and it takes the microphone. */
const VOICE_SEARCH = /search.*\bvoice\b|\bvoice\b.*search|बोलकर.*(खोज|सर्च)|(वॉइस|आवाज\u093c?).*(खोज|सर्च)/iu;
const WANTS_VOICE_SEARCH = /\b(voice|mic|microphone)\b|बोलकर|वॉइस|आवाज|माइक/iu;

export class Agent {
  state: TaskState = IDLE;
  private abort: AbortController | null = null;
  private approvals = new Approvals();
  private settle: ((value: string | boolean) => void) | null = null;
  private stepId = 0;

  constructor(private deps: AgentDeps) {}

  get busy(): boolean { return this.abort !== null; }

  async run(goal: string): Promise<void> {
    const local = parseLocal(goal);
    if (local?.kind === 'stop') return this.stop();
    if (this.busy) this.stop();
    const abort = new AbortController();
    this.abort = abort;
    this.state = { ...IDLE, status: 'running', goal, steps: [] };
    this.emit();
    try {
      const summary = (local && (await this.runLocal(local, goal))) ?? (await this.runPlanned(goal));
      this.finish(abort, 'done', summary);
    } catch (e) {
      if (e instanceof Cancelled || abort.signal.aborted) return;
      this.finish(abort, 'failed', e instanceof Halt || e instanceof PlannerUnavailable ? e.message : `Something went wrong: ${(e as Error).message}`);
    }
  }

  /** Cancels pending requests and voids every outstanding approval, immediately. */
  stop(): void {
    this.approvals.revoke();
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
    const steps = this.state.steps.map((s): Step => (s.status === 'running' ? { ...s, status: 'cancelled', outcome: s.outcome ?? 'Stopped.' } : s));
    this.state = { ...this.state, status: 'stopped', steps, pending: null, summary: 'Stopped. Nothing else will run, and anything already filled in is still there.' };
    const settle = this.settle; this.settle = null;
    settle?.(false);
    this.emit();
  }

  decide(id: string, approved: boolean): void {
    const p = this.state.pending;
    if (!p || p.id !== id || p.kind === 'question') return;
    if (p.kind === 'approval' && approved && !this.approvals.grant(id)) return;
    this.settle?.(approved);
  }

  answer(id: string, text: string): void {
    const p = this.state.pending;
    if (p?.kind === 'question' && p.id === id && text.trim()) this.settle?.(text.trim());
  }

  // ---- Local commands -------------------------------------------------

  /** Returns a summary, or null to hand the goal to the planner. */
  private async runLocal(cmd: LocalCommand, goal: string): Promise<string | null> {
    if (cmd.kind === 'stop') return null;
    if (cmd.kind === 'action') {
      const a = cmd.action;
      const needsPage = a.action === 'scroll' || a.action === 'media' || a.action === 'fill_form';
      return this.must(await this.perform(a, needsPage ? await this.read() : null, goal, true));
    }
    const snap = await this.read();
    if (cmd.kind === 'search') {
      const box = snap.elements.find((e) => e.search && EDITABLE.has(e.role) && !e.disabled);
      const action: Action = box
        ? { action: 'type', element: box.id, text: cmd.query, submit: true }
        : { action: 'navigate', url: `https://www.google.com/search?q=${encodeURIComponent(cmd.query)}` };
      return this.must(await this.perform(action, snap, goal, true));
    }
    if (cmd.kind === 'send') {
      const buttons = snap.elements.filter((e) => e.role === 'button' && SEND_LABELS.includes(clean(e.name).toLowerCase()));
      if (!buttons.length) throw new Halt('No Send or Submit button was found on this page.');
      const el = buttons.length === 1 ? buttons[0]! : await this.pick('Which one should be used?', buttons);
      return this.must(await this.perform({ action: 'click', element: el.id }, snap, goal, true));
    }
    const pool = snap.elements.filter((e) => (cmd.kind === 'click' ? true : EDITABLE.has(e.role)));
    const el = await this.locate(cmd.label, pool);
    if (!el) return null;
    const action: Action = cmd.kind === 'click' ? { action: 'click', element: el.id }
      : cmd.kind === 'type' ? { action: 'type', element: el.id, text: cmd.text }
      : { action: 'select', element: el.id, option: cmd.option };
    return this.must(await this.perform(action, snap, goal, true));
  }

  /** Clear winner by Dice score, otherwise ask. Null when nothing is close. */
  private async locate(label: string, pool: PageElement[]): Promise<PageElement | null> {
    const labels = pool.map((e) => clean(e.name));
    const index = choose(clean(label), labels);
    if (index !== null) return pool[index]!;
    const close = candidates(clean(label), labels).filter((i) => dice(clean(label), labels[i]!) >= 0.5);
    return close.length ? this.pick(`Which “${label}” do you mean?`, close.map((i) => pool[i]!)) : null;
  }

  private async pick(question: string, from: PageElement[]): Promise<PageElement> {
    const names = from.map((e) => e.name + (e.context ? ` (${e.context})` : ''));
    const options = names.map((n, i) => (names.indexOf(n) !== i || names.lastIndexOf(n) !== i ? `${n}, ${ordinal(names.slice(0, i + 1).filter((x) => x === n).length)} on the page` : n));
    for (;;) {
      const reply = await this.ask(question, options);
      const exact = options.indexOf(reply);
      const index = exact >= 0 ? exact : choose(clean(reply), options.map(clean), 0.5);
      if (index !== null) return from[index]!;
    }
  }

  // ---- Planned tasks --------------------------------------------------

  private async runPlanned(goal: string): Promise<string> {
    const history: HistoryItem[] = [];
    const profileKeys = await this.wait(this.deps.profileKeys());
    const clicks = new Map<string, number>();
    const typed = new Map<string, string>();
    let failures = 0;
    let listenedAgain = false;
    for (let n = 0; n < MAX_ACTIONS; n++) {
      const snapshot = withoutVoiceSearch(await this.read(), goal);
      let action: Action;
      try {
        const reply = await this.wait(this.deps.plan({ goal, snapshot, profileKeys, history }, this.abort!.signal));
        if (reply.model && this.state.planner !== reply.model) { this.state = { ...this.state, planner: reply.model }; this.emit(); }
        action = parseAction(reply.action);
        this.checkTarget(action, snapshot);
        checkRepeat(action, snapshot, clicks);
        checkRetype(action, snapshot, typed);
      } catch (e) {
        if (e instanceof PlannerUnavailable) {
          // Without a planner, a phrase that clearly names one control still works.
          const i = n === 0 ? choose(clean(goal), snapshot.elements.map((x) => clean(x.name))) : null;
          if (i === null) throw e;
          return this.must(await this.perform({ action: 'click', element: snapshot.elements[i]!.id }, snapshot, goal, true));
        }
        if (!(e instanceof InvalidAction)) throw e;
        history.push({ action: 'rejected', outcome: e.message });
        if (++failures >= MAX_FAILURES) throw new Halt('Stopped after three attempts in a row did not work.');
        continue;
      }
      if (action.action === 'done') {
        // Repeating the command back means the planner made nothing of it, usually because it was misheard.
        if (!history.length && clean(action.summary).toLowerCase() === clean(goal).toLowerCase()) throw new Halt('I didn’t catch that. Please say it again.');
        // One wrong letter from speech recognition should not end the task, so the first "not found" is questioned.
        if (!listenedAgain && NOT_FOUND.test(action.summary.normalize('NFC'))) {
          listenedAgain = true;
          history.push({ action: 'rejected', outcome: LISTEN_AGAIN });
          continue;
        }
        return action.summary;
      }
      if (action.action === 'ask_user') {
        history.push({ action: `asked: ${action.question}`, outcome: `user said: ${await this.ask(action.question, [])}` });
        continue;
      }
      const result = await this.perform(action, snapshot, goal, false);
      history.push({ action: describe(action, snapshot), outcome: result.outcome });
      if (result.ok) noteTyping(action, snapshot, typed);
      failures = result.ok && result.verified !== false ? 0 : failures + 1;
      if (failures >= MAX_FAILURES) throw new Halt(`Stopped after three attempts in a row did not work. Last problem: ${result.outcome}`);
    }
    throw new Halt(`Stopped at the limit of ${MAX_ACTIONS} actions. Check the page, then tell Karta how to continue.`);
  }

  /** The planner must name the control it means; a mismatch suggests a wrong or stale id. */
  private checkTarget(action: Action, snap: Snapshot): void {
    if (!('element' in action) || !action.target) return;
    const el = snap.elements.find((e) => e.id === action.element);
    if (!el) throw new InvalidAction('That element is not in the current page reading.');
    const a = clean(action.target).toLowerCase(), b = clean(el.name).toLowerCase();
    if (a && b && !a.includes(b) && !b.includes(a) && dice(a, b) < 0.5) throw new InvalidAction(`Element ${el.id} is “${el.name}”, not “${action.target}”.`);
  }

  // ---- One action through the gate ------------------------------------

  private async perform(action: Action, snap: Snapshot | null, goal: string, fromUser: boolean): Promise<ActionResult> {
    const decision = evaluate(action, { snapshot: snap, goal, fromUser });
    const step = this.addStep(describe(action, snap), decision.effect);
    if (decision.handling === 'block') return this.endStep(step, { ok: false, outcome: decision.reason });
    // A draft's headline waits until the contact is known, because the name may have been misheard.
    if (action.action !== 'draft_message') this.announce(headline(action, snap));

    try {
      if (action.action === 'draft_message') return this.endStep(step, await this.draft(action, step));
      let approvedHash: string | undefined;
      if (decision.handling === 'confirm') {
        const approved = await this.approve(action, snap, decision.reason);
        if (typeof approved !== 'string') return this.endStep(step, approved);
        approvedHash = approved;
      }
      this.check();
      const run = action.action === 'navigate' ? this.deps.navigate(action.url, false)
        : action.action === 'switch_tab' ? this.deps.switchTab(action.tab)
        : this.deps.runOnPage(action, snap!.version, PAGE_ACTIONS.has(action.action) ? approvedHash : undefined);
      let result = await this.wait(run);
      if (result.stale && approvedHash) result = { ...result, outcome: 'The page changed, so your approval was cancelled and nothing was done.' };
      return this.endStep(step, result);
    } catch (e) {
      if (!(e instanceof Cancelled)) this.endStep(step, { ok: false, outcome: (e as Error).message });
      throw e;
    }
  }

  /** Resolves to the approved page hash, or a failed result. Re-asks if the draft changes meanwhile. */
  private async approve(action: Action, snap: Snapshot | null, reason: string): Promise<string | ActionResult> {
    const look = async (): Promise<Preview | null> => {
      if (action.action === 'navigate') return { hash: action.url, target: 'Open this address', url: action.url, title: '', fields: [{ label: 'Address', value: action.url }] };
      return 'element' in action ? this.wait(this.deps.preview(action.element, snap!.version)) : null;
    };
    const gone: ActionResult = { ok: false, stale: true, outcome: 'The page changed, so nothing was done.' };
    let seen = await look();
    for (let changed = false; ; changed = true) {
      if (!seen) return gone;
      const id = this.approvals.request({ action, previewHash: seen.hash });
      const answer = this.pend({
        kind: 'approval', verb: action.action === 'navigate' ? 'Open' : action.action === 'type' ? 'Press Enter' : seen.target || 'Click', reason, changed,
        site: hostOf(seen.url), preview: seen,
      }, id);
      let decided: boolean | null = null;
      void answer.then((v) => { decided = v === true; }, () => { decided = false; });
      let latest: Preview | null = seen;
      while (decided === null && latest?.hash === seen.hash) {
        await Promise.race([answer.catch(() => false), this.deps.sleep(700)]);
        this.check();
        if (decided === null) latest = await look();
      }
      if (decided === false) { this.clearPending(); this.approvals.revoke(); throw new Halt('Not done, as you asked. The draft is still on the page.'); }
      const now = await look();
      this.clearPending();
      if (decided && now && this.approvals.consume(id, { action, previewHash: now.hash })) return now.hash;
      this.approvals.revoke();
      seen = now;
    }
  }

  private async draft(action: Extract<Action, { action: 'draft_message' }>, step: number): Promise<ActionResult> {
    const contacts = await this.wait(this.deps.contacts());
    const match = findContact(action.to, contacts);
    const appName = APP_NAMES[action.app];
    if (match.kind === 'none') return { ok: false, outcome: `No saved contact is called “${action.to}”. Add them under My details.` };
    let contact = match.kind === 'one' ? match.contact : null;
    while (!contact) {
      const options = (match as { contacts: Contact[] }).contacts;
      const names = options.map((c) => (options.filter((o) => o.name === c.name).length > 1 ? `${c.name} (${c.phone ?? c.email ?? c.telegram ?? 'no details'})` : c.name));
      const similar = match.kind === 'similar';
      const reply = await this.ask(similar ? `No contact is called “${action.to}”. ${names.length === 1 ? `Do you mean ${names[0]}?` : 'Who do you mean?'}` : `Which ${action.to} do you mean?`, names);
      const decision = similar ? parseDecision(reply) : null;
      if (decision === 'no') return { ok: false, outcome: `No saved contact is called “${action.to}”. Add them under My details.` };
      if (decision === 'yes' && options.length === 1) { contact = options[0]!; break; }
      const again = findContact(reply, options);
      contact = options[names.indexOf(reply)] ?? (again.kind === 'one' ? again.contact : null);
    }
    const url = draftUrl(action.app, contact, action.text);
    const missing = { whatsapp: 'phone number', gmail: 'email address', telegram: 'Telegram username' }[action.app];
    if (!url) return { ok: false, outcome: `${contact.name} has no saved ${missing}.` };
    const found = { ...action, to: contact.name };
    this.state = { ...this.state, steps: this.state.steps.map((s) => (s.id === step ? { ...s, label: describe(found, null) } : s)) };
    this.announce(headline(found, null));
    const opened = await this.wait(this.deps.navigate(url, true));
    return opened.ok ? { ...opened, outcome: `Opened a ${appName} draft to ${contact.name}. It has not been sent. Check it, then say “send it”.` } : opened;
  }

  // ---- Waiting on the user --------------------------------------------

  private async read(): Promise<Snapshot> {
    for (;;) {
      try { return await this.wait(this.deps.read()); } catch (e) {
        if (!(e instanceof NeedsAccess)) throw e;
        const u = new URL(e.url);
        const granted = await this.pend({ kind: 'access', origin: `${u.protocol}//${u.hostname}/*`, site: u.hostname });
        this.clearPending();
        if (granted !== true) throw new Halt(`Karta cannot read ${u.hostname} without your permission.`);
      }
    }
  }

  private async ask(question: string, options: string[]): Promise<string> {
    const reply = await this.pend({ kind: 'question', question, options });
    this.clearPending();
    return String(reply);
  }

  private pend(p: NewPending, id: string = crypto.randomUUID()): Promise<string | boolean> {
    this.check();
    const result = new Promise<string | boolean>((r) => { this.settle = r; });
    this.state = { ...this.state, status: 'waiting', pending: { ...p, id } as Pending };
    this.emit();
    return this.wait(result);
  }

  private clearPending(): void {
    this.settle = null;
    this.state = { ...this.state, status: 'running', pending: null };
    this.emit();
  }

  // ---- Bookkeeping ----------------------------------------------------

  /** Await something, but give up the moment the user stops. */
  private async wait<T>(p: Promise<T>): Promise<T> {
    const signal = this.abort?.signal;
    if (!signal || signal.aborted) { p.catch(() => {}); throw new Cancelled(); }
    let onAbort!: () => void;
    const stopped = new Promise<never>((_, reject) => { onAbort = () => reject(new Cancelled()); signal.addEventListener('abort', onAbort); });
    try { return await Promise.race([p, stopped]); } finally { signal.removeEventListener('abort', onAbort); }
  }

  private check(): void { if (!this.abort) throw new Cancelled(); }

  private must(r: ActionResult): string { if (!r.ok) throw new Halt(r.outcome); return r.outcome; }

  private announce(doing: string): void { this.check(); this.state = { ...this.state, doing }; this.emit(); }

  private addStep(label: string, effect: Step['effect']): number {
    this.check();
    const id = ++this.stepId;
    this.state = { ...this.state, steps: [...this.state.steps, { id, label, effect, status: 'running' }] };
    this.emit();
    return id;
  }

  private endStep(id: number, r: ActionResult): ActionResult {
    this.check();
    const status: Step['status'] = !r.ok ? 'failed' : r.verified === false ? 'unverified' : 'done';
    this.state = { ...this.state, steps: this.state.steps.map((s) => (s.id === id ? { ...s, status, outcome: r.outcome } : s)) };
    this.emit();
    return r;
  }

  private finish(abort: AbortController, status: 'done' | 'failed', summary: string): void {
    if (this.abort !== abort) return;
    this.abort = null; this.settle = null; this.approvals.revoke();
    const steps = this.state.steps.map((s): Step => (s.status === 'running' ? { ...s, status: 'cancelled' } : s));
    this.state = { ...this.state, status, steps, summary, pending: null };
    this.emit();
  }

  private emit(): void { this.deps.emit(this.state); }
}

function withoutVoiceSearch(snap: Snapshot, goal: string): Snapshot {
  return WANTS_VOICE_SEARCH.test(goal.normalize('NFC')) ? snap : { ...snap, elements: snap.elements.filter((e) => !VOICE_SEARCH.test(e.name)) };
}

/** Refuse a click that has already been made from this same page state and led back to it. */
function checkRepeat(action: Action, snap: Snapshot, clicks: Map<string, number>): void {
  if (action.action !== 'click') return;
  // Ids change with every reading, so controls are compared by position and content.
  const key = JSON.stringify([snap.elements.findIndex((e) => e.id === action.element), snap.url, snap.text, snap.elements.map(({ id: _, ...rest }) => rest)]);
  const times = clicks.get(key) ?? 0;
  if (times >= MAX_REPEATS) throw new InvalidAction(`${describe(action, snap)} was already done ${times} times and the page is back where it was. Do something else, or call done.`);
  clicks.set(key, times + 1);
}

/** One field across readings: ids change, and controls around it come and go. */
function fieldKey(id: number, snap: Snapshot): string {
  const el = snap.elements.find((e) => e.id === id);
  const twins = snap.elements.filter((e) => e.role === el?.role && e.name === el?.name);
  return JSON.stringify([snap.url, el?.role, el?.name, twins.findIndex((e) => e.id === id)]);
}
const typedValue = (a: Extract<Action, { action: 'type' }>) => (a.profile_key ? `profile:${a.profile_key}` : `text:${clean(a.text ?? '')}`);

/** Refuse to type the same thing into the same field again. Pressing Enter this time is a new step, so that is allowed. */
function checkRetype(action: Action, snap: Snapshot, typed: Map<string, string>): void {
  if (action.action !== 'type' || action.submit || typed.get(fieldKey(action.element, snap)) !== typedValue(action)) return;
  throw new InvalidAction(`${describe(action, snap)} is already done and the text is in the field. Do not type it again. If the command asks to send it, click the Send button, or type it with submit. Otherwise call done.`);
}

/** Clicking or pressing Enter may send or clear what was typed, so the same text may be needed again after that. */
function noteTyping(action: Action, snap: Snapshot, typed: Map<string, string>): void {
  if (action.action === 'click' || (action.action === 'type' && action.submit)) typed.clear();
  else if (action.action === 'type') typed.set(fieldKey(action.element, snap), typedValue(action));
}

const ordinal = (n: number) => ['1st', '2nd', '3rd'][n - 1] ?? `${n}th`;
const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };

/** Plain description of an action. Shown in the panel and sent back as history, so no private values. */
export function describe(a: Action, snap: Snapshot | null): string {
  const name = 'element' in a ? `“${snap?.elements.find((e) => e.id === a.element)?.name || 'unlabelled control'}”` : '';
  switch (a.action) {
    case 'navigate': return `Open ${hostOf(a.url)}`;
    case 'click': return `Click ${name}`;
    case 'type': return `Type in ${name}${a.submit ? ' and press Enter' : ''}`;
    case 'select': return `Choose “${a.option}” in ${name}`;
    case 'scroll': return a.direction === 'top' || a.direction === 'bottom' ? `Scroll to the ${a.direction}` : `Scroll ${a.direction}`;
    case 'switch_tab': return `Switch to the ${a.tab} tab`;
    case 'media': return ({ play: 'Play', pause: 'Pause', mute: 'Mute', unmute: 'Unmute', seek_by: (a.value ?? 0) < 0 ? `Go back ${-(a.value ?? 0)} seconds` : `Skip ${a.value} seconds`, seek_to: 'Jump to a time', speed: `Play at ${a.value}x`, volume: `Set volume to ${a.value}%`, volume_by: (a.value ?? 0) < 0 ? 'Turn volume down' : 'Turn volume up' } as const)[a.command];
    case 'fill_form': return 'Fill the form from your details';
    case 'draft_message': return `Draft a ${APP_NAMES[a.app]} message to ${a.to}`;
    case 'ask_user': return 'Ask you a question';
    case 'done': return 'Finish';
  }
}

const short = (s: string) => { const c = Array.from(s.trim()); return c.length > 120 ? `${c.slice(0, 119).join('')}…` : c.join(''); };

/** What Karta is doing, in the user's terms. Only for the panel: unlike `describe`, it includes the words being typed. */
export function headline(a: Action, snap: Snapshot | null): string {
  const el = 'element' in a ? snap?.elements.find((e) => e.id === a.element) : undefined;
  const name = `“${el?.name || 'unlabelled control'}”`;
  switch (a.action) {
    case 'navigate': {
      const url = new URL(a.url), query = /(^|\.)google\.com$/.test(url.hostname) && url.pathname === '/search' && url.searchParams.get('q');
      return query ? `Searching Google for “${short(query)}”` : `Opening ${url.hostname.replace(/^www\./, '')}`;
    }
    case 'click': return `Clicking ${name}`;
    case 'type': return a.profile_key || !a.text ? `Filling in ${name}` : el?.search ? `Searching for “${short(a.text)}”` : `Typing “${short(a.text)}” in ${name}`;
    case 'select': return `Choosing “${a.option}” in ${name}`;
    case 'scroll': return a.direction === 'top' || a.direction === 'bottom' ? `Scrolling to the ${a.direction}` : `Scrolling ${a.direction}`;
    case 'switch_tab': return `Switching to the ${a.tab} tab`;
    case 'fill_form': return 'Filling the form from your details';
    case 'draft_message': return `${a.app === 'gmail' ? 'Emailing' : 'Texting'} ${a.to} “${short(a.text)}” on ${APP_NAMES[a.app]}`;
    default: return describe(a, snap);
  }
}
