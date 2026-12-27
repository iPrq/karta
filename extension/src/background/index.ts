import { clean, dice } from '../core/matcher';
import { isRestrictedUrl } from '../core/policy';
import { PROFILE_KEYS } from '../core/tools';
import { IDLE, type ActionResult, type Contact, type PanelMessage, type Profile, type Snapshot } from '../core/types';
import type { ContentRequest } from '../content';
import { Agent, NeedsAccess } from './agent';
import { plan } from './planner';

const panels = new Set<chrome.runtime.Port>();
let tabId: number | null = null;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const stored = async <T>(key: string, fallback: T): Promise<T> => ((await chrome.storage.local.get(key))[key] as T | undefined) ?? fallback;

/** An action just ran, so the page may be about to change. */
let acted = false;
/** This page has already been given time to load, so later steps need not wait again. */
let waited = false;

/** The tab in front when the box opened or a task began. */
let front: number | undefined;
/** When Karta last did something that can bring another tab to the front. */
let movedAt = 0;
/** The box is being opened again, so the task and its result must be kept. */
let reopening = false;

const activeTab = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];

/** Chrome refuses while the last box is still closing, so this tries for a short while. */
async function openBox(): Promise<void> {
  for (let i = 0; i < 20 && !panels.size; i++) {
    const opened = await chrome.action.openPopup().then(() => true, () => false);
    for (let j = 0; opened && j < 20 && !panels.size; j++) await sleep(50);
    if (!panels.size) await sleep(100);
  }
}

/**
 * Chrome closes the box when another tab comes to the front. If Karta brought it there, the box comes back and the task goes on.
 * If the user closed it there is no visible Stop button, so nothing may keep running.
 */
async function boxClosed(): Promise<void> {
  const recent = Date.now() - movedAt < 1500;
  if (recent) await sleep(100);
  if (panels.size) return;
  if (recent && (await activeTab())?.id !== front) {
    reopening = true;
    try { await openBox(); } finally { reopening = false; }
  }
  if (!panels.size) agent.stop();
}

/** Waits for the tab to load, but for at most `patience` once the new page has started to arrive. */
async function settled(id: number, pause = 150, patience = 15_000): Promise<chrome.tabs.Tab> {
  const start = Date.now(), end = start + 15_000;
  if (pause) await sleep(pause);
  for (;;) {
    const tab = await chrome.tabs.get(id);
    if ((!tab.pendingUrl && (tab.status === 'complete' || Date.now() > start + patience)) || Date.now() > end) return tab;
    await sleep(150);
  }
}

async function send<T>(msg: ContentRequest): Promise<T> {
  if (tabId === null) throw new Error('No tab is open.');
  // Ads and trackers can keep a usable page loading for many seconds.
  const tab = await settled(tabId, acted ? 150 : 0, waited ? 0 : 1500);
  acted = msg.karta === 'execute';
  waited = !acted;
  const url = tab.url ?? '';
  if (isRestrictedUrl(url)) {
    throw new Error(/^https?:/.test(url) ? 'Karta stays off banking, payment and government-ID sites. Please continue there yourself.' : 'Chrome does not let extensions work on this page. Open a normal website first.');
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  } catch { throw new NeedsAccess(url); }
  return chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
}

const agent = new Agent({
  read: () => send<Snapshot>({ karta: 'read' }),
  preview: (id, version) => send({ karta: 'preview', id, version }),
  async runOnPage(action, version, approvedHash) {
    const profile = action.action === 'fill_form' || (action.action === 'type' && action.profile_key) ? await stored<Profile>('profile', {}) : undefined;
    const before = (await chrome.tabs.get(tabId!)).url;
    movedAt = Date.now();
    try {
      const result = await send<ActionResult | undefined>({ karta: 'execute', action, version, approvedHash, profile });
      if (result) return result;
      throw new Error('no reply');
    } catch (e) {
      if (e instanceof NeedsAccess) throw e;
      // A click that loads a new page closes the message channel before it can answer.
      const tab = await settled(tabId!);
      return tab.url !== before
        ? { ok: true, verified: true, outcome: `The page moved on to ${tab.title || 'a new page'}.` }
        : { ok: true, verified: false, outcome: 'The page reloaded. Check whether it did what you wanted.' };
    }
  },
  async navigate(url, newTab) {
    movedAt = Date.now();
    const tab = newTab ? await chrome.tabs.create({ url }) : await chrome.tabs.update(tabId!, { url });
    tabId = tab!.id!;
    const done = await settled(tabId);
    const failed = !done.url || done.url.startsWith('chrome-error:');
    return failed ? { ok: false, outcome: 'The page did not open.' } : { ok: true, verified: done.status === 'complete', outcome: `Opened ${done.title || new URL(url).hostname}.` };
  },
  async switchTab(name) {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const want = clean(name).toLowerCase();
    const scored = tabs.map((t) => {
      const hay = clean(`${t.title ?? ''} ${URL.canParse(t.url ?? '') ? new URL(t.url!).hostname : ''}`).toLowerCase();
      return { t, s: hay.includes(want) ? 1 : dice(want, hay) };
    }).filter((x) => x.s >= 0.4).sort((a, b) => b.s - a.s);
    const hit = scored[0]?.t;
    if (!hit?.id) return { ok: false, outcome: `No open tab matches “${name}”.` };
    if (scored[1] && scored[1].s === scored[0]!.s) return { ok: false, outcome: `More than one open tab matches “${name}”. Say more of its title.` };
    movedAt = Date.now();
    await chrome.tabs.update(hit.id, { active: true });
    tabId = hit.id;
    return { ok: true, verified: true, outcome: `Switched to ${hit.title}.` };
  },
  plan,
  contacts: () => stored<Contact[]>('contacts', []),
  async profileKeys() { const p = await stored<Profile>('profile', {}); return PROFILE_KEYS.filter((k) => p[k]); },
  emit: (state) => { for (const p of panels) p.postMessage(state); },
  sleep,
});

chrome.runtime.onConnect.addListener((port) => {
  // Only Karta's own panel page may give commands or approvals, never a script in a web page.
  if (port.name !== 'panel' || port.sender?.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('sidepanel.html')) return;
  // Closing the box ends any task, so opening it again starts fresh.
  if (!panels.size && !agent.busy && !reopening) agent.state = IDLE;
  panels.add(port);
  void activeTab().then((tab) => { front = tab?.id; });
  port.postMessage(agent.state);
  port.onMessage.addListener(async (m: PanelMessage) => {
    if (m.type === 'run') {
      const tab = await activeTab();
      // Keep the running task on its tab; a new task uses the one in front.
      if (tab?.id !== undefined) tabId = front = tab.id;
      waited = false;
      void agent.run(m.goal);
    } else if (m.type === 'stop') agent.stop();
    else if (m.type === 'decide') agent.decide(m.id, m.approved);
    else if (m.type === 'answer') agent.answer(m.id, m.text);
  });
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    if (panels.size) return;
    if (port.sender?.tab) agent.stop();
    // Chrome's permission dialog can close the box. Nothing runs while Karta waits for the answer.
    else if (agent.state.pending?.kind !== 'access') void boxClosed();
  });
});

// The box may be gone by the time the user allows a site, so the answer is taken from Chrome.
chrome.permissions.onAdded.addListener((added) => {
  const p = agent.state.pending;
  if (p?.kind !== 'access' || !added.origins?.includes(p.origin)) return;
  agent.decide(p.id, true);
  if (!panels.size) void openBox().then(() => { if (!panels.size) agent.stop(); });
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'talk') return;
  if (panels.size) void chrome.runtime.sendMessage({ karta: 'talk' }).catch(() => {});
  else void openBox();
});
