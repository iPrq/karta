import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SITE = 'http://localhost:5599';
/** Not 8787, so the tests can run while the real backend does. Each worker has its own. */
const PORT = 5610 + Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const profile = { fullName: 'Asha Rao', email: 'asha@example.com', phone: '9876543210', dateOfBirth: '2005-03-14', gender: 'Female', state: 'Karnataka', pincode: '560056' };
const contacts = [{ id: '1', name: 'Rahul Das', phone: '9876543210' }, { id: '2', name: 'Rahul Rao', phone: '9876500000' }];

let ctx: BrowserContext, server: Server, dir: string, id: string;
const requests: string[] = [];
const spoken: string[] = [];
/** What Whisper will write next, or null when the backend has no speech. */
let whisper: string[] | null = null;
const written: string[] = [];
let voice: { status: number; body?: string | Buffer } = { status: 204 };
let planner: (body: any) => unknown = () => ({ action: 'done', summary: 'Nothing to do.' });

const test = base.extend<{ site: Page; panel: Page }>({
  site: async ({}, use) => { const p = await ctx.newPage(); await use(p); await p.close(); },
  panel: async ({}, use) => {
    const p = await ctx.newPage(); await p.setViewportSize({ width: 380, height: 560 });
    const errors: string[] = []; p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`chrome-extension://${id}/sidepanel.html`); await use(p); await p.close(); expect(errors).toEqual([]);
  },
});

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'karta-e2e-'));
  const ext = join(dir, 'ext'); cpSync('dist', ext, { recursive: true });
  // Chrome's own permission dialog cannot be clicked by a test, so the copy under test gets the practice site up front.
  const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8')); manifest.host_permissions.push('http://localhost/*');
  writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest));
  for (const f of readdirSync(ext, { recursive: true, encoding: 'utf8' }).filter((x) => /\.(js|json)$/.test(x))) {
    writeFileSync(join(ext, f), readFileSync(join(ext, f), 'utf8').replaceAll('127.0.0.1:8787', `127.0.0.1:${PORT}`));
  }
  server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/health') return void res.end(JSON.stringify({ speech: whisper !== null, planner: true }));
      if (req.url === '/transcribe') { const next = whisper?.shift(); res.statusCode = next === undefined ? 502 : 200; written.push(body); return void res.end(JSON.stringify(next === undefined ? { detail: 'Groq did not answer.' } : { text: next })); }
      if (req.url === '/speak') { spoken.push(JSON.parse(body).text); if (Buffer.isBuffer(voice.body)) res.setHeader('content-type', 'audio/wav'); res.statusCode = voice.status; return void res.end(voice.body); }
      requests.push(body); res.end(JSON.stringify({ action: planner(JSON.parse(body)), model: 'mock' }));
    });
  });
  await new Promise<void>((ok, no) => server.once('error', no).listen(PORT, '127.0.0.1', ok));
  ctx = await chromium.launchPersistentContext(join(dir, 'profile'), { ...(process.env.KARTA_CHROMIUM ? { executablePath: process.env.KARTA_CHROMIUM } : { channel: 'chromium' }), headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'] });
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker')); id = worker.url().split('/')[2]!;
  await worker.evaluate((d) => chrome.storage.local.set(d), { profile, contacts, settings: { language: 'auto', speakReplies: false, speakPreviews: false, wakeWord: false } });
});
test.afterAll(async () => { await ctx?.close(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

/** The text box is hidden unless voice fails, so tests that type ask for it. */
async function showBox(panel: Page) {
  const box = panel.getByRole('textbox', { name: /^Your (command|answer)$/ }), link = panel.getByRole('button', { name: 'Type instead' });
  await expect(box.or(link)).toBeVisible(); if (await link.isVisible()) await link.click();
}

/** Run a command against `site`: it must be the front tab when the worker looks. */
async function say(site: Page, panel: Page, text: string) {
  await showBox(panel); await panel.getByRole('textbox', { name: 'Your command' }).fill(text);
  await site.bringToFront();
  await panel.evaluate(() => (document.querySelector('form.composer') as HTMLFormElement).requestSubmit());
}

test('fills a React-style form, skips private fields, does not submit', async ({ site, panel }) => {
  await site.goto(`${SITE}/form.html`); await say(site, panel, 'Fill this form with my details');
  await expect(panel.locator('.route li.done')).toContainText('Filled 7 fields');
  await site.waitForTimeout(300);
  expect(await site.evaluate(() => (window as any).formState)).toMatchObject({ applicant: 'Asha Rao', mail: 'asha@example.com', mobile: '9876543210', dob: '2005-03-14', state: 'KA', pin_code: '560056', father: '', aadhaar: '', pw: '' });
  await expect(site.getByLabel('Female')).toBeChecked(); await expect(site.locator('#out')).toHaveText('Not submitted');
});

test('controls the video', async ({ site, panel }) => {
  await site.goto(`${SITE}/video.html`); await site.waitForFunction(() => (document.querySelector('video')!.duration > 100));
  const v = (k: string) => site.evaluate((x) => (document.querySelector('video') as any)[x], k);
  await say(site, panel, 'play'); await expect.poll(() => v('paused')).toBe(false);
  await say(site, panel, 'pause'); await expect.poll(() => v('paused')).toBe(true);
  const at = await v('currentTime'); await say(site, panel, 'skip 10 seconds'); await expect.poll(() => v('currentTime')).toBeCloseTo(at + 10, 0);
  await say(site, panel, 'play at 1.5x'); await expect.poll(() => v('playbackRate')).toBe(1.5);
});

test('sends only the exact approved draft', async ({ site, panel }) => {
  await site.goto(`${SITE}/message.html`); await say(site, panel, 'bhejo');
  const card = panel.getByRole('region', { name: 'Approval needed' });
  await expect(card).toContainText('Rahul Das'); await expect(card).toContainText('Main late hoon');
  await panel.screenshot({ path: 'test-results/approval.png' });
  await site.getByLabel('Message').fill('Something else');
  await expect(card).toContainText('The page changed'); await expect(card).toContainText('Something else');
  expect(await site.evaluate(() => (window as any).sent)).toEqual([]);
  await card.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => site.evaluate(() => (window as any).sent)).toEqual(['Something else']);
});

test('types into a rich chat box that updates late, and reports the message as sent', async ({ site, panel }) => {
  const box = (b: any) => b.page.elements.find((x: any) => x.name === 'Message...');
  planner = (b) => (/message was sent/.test(b.history.at(-1)?.outcome) ? { action: 'done', summary: 'Sent.' } : { action: 'type', element: box(b).id, target: 'Message...', text: 'Hai', submit: true });
  await site.goto(`${SITE}/chat.html`); await say(site, panel, 'greet this person with hai');
  await panel.getByRole('region', { name: 'Approval needed' }).getByRole('button', { name: 'Press Enter' }).click();
  await expect(panel.locator('.summary')).toHaveText('Sent.');
  expect(await site.evaluate(() => (window as any).sent)).toEqual(['Hai']); await expect(panel.locator('.route li')).toHaveCount(1);
  // An old draft is replaced, not added to.
  await site.evaluate(() => (window as any).draft('old words'));
  planner = (b) => (b.history.length ? { action: 'done', summary: 'Typed.' } : { action: 'type', element: box(b).id, target: 'Message...', text: 'New words' });
  await say(site, panel, 'write new words in there'); await expect(panel.locator('.summary')).toHaveText('Typed.');
  await expect(site.getByRole('textbox')).toHaveText('New words');
  // A planner that keeps typing the same thing is told so, and then sends it once.
  planner = (b) => (/message was sent/.test(b.history.at(-1)?.outcome) ? { action: 'done', summary: 'Sent once.' }
    : { action: 'type', element: box(b).id, target: 'Message...', text: 'Hi', ...(b.history.at(-1)?.action === 'rejected' && { submit: true }) });
  await say(site, panel, 'greet this person with hi');
  await panel.getByRole('region', { name: 'Approval needed' }).getByRole('button', { name: 'Press Enter' }).click();
  await expect(panel.locator('.summary')).toHaveText('Sent once.');
  expect(await site.evaluate(() => (window as any).sent)).toEqual(['Hai', 'Hi']); await expect(panel.locator('.route li')).toHaveCount(2);
});

test('clicking a search box counts as working, and searching needs no approval', async ({ site, panel }) => {
  for (const name of ['Search or start a new chat', 'Search messages']) {
    planner = (b) => {
      const box = b.page.elements.find((x: any) => x.name === name), last = b.history.at(-1);
      if (last?.action.startsWith('Type')) return { action: 'done', summary: 'Searched.' };
      return /cursor is in/.test(last?.outcome) ? { action: 'type', element: box.id, target: name, text: 'Appa', submit: true } : { action: 'click', element: box.id, target: name };
    };
    await site.goto(`${SITE}/search.html`); await say(site, panel, 'show me my chat with appa');
    await expect(panel.locator('.summary')).toHaveText('Searched.');
    await expect(site.locator('#out')).toHaveText('Searched: Appa'); await expect(panel.locator('.route li.done')).toHaveCount(2);
  }
});

test('stop leaves the message unsent', async ({ site, panel }) => {
  await site.goto(`${SITE}/message.html`); await say(site, panel, 'send it');
  await expect(panel.getByRole('region', { name: 'Approval needed' })).toBeVisible();
  await panel.getByRole('button', { name: /^Stop/ }).click(); await expect(panel.locator('.summary')).toContainText('Stopped');
  await site.waitForTimeout(500); expect(await site.evaluate(() => (window as any).sent)).toEqual([]);
});

test('picks the right button, asks when unsure, refuses purchases', async ({ site, panel }) => {
  await site.goto(`${SITE}/buttons.html`); const pressed = () => site.evaluate(() => (window as any).pressed);
  await say(site, panel, 'click play lecture'); await expect.poll(pressed).toEqual(['lecture']);
  await say(site, panel, 'click open notes'); await panel.getByRole('button', { name: 'Open notes (Unit 2)' }).click(); await expect.poll(pressed).toEqual(['lecture', 'notes2']);
  await say(site, panel, 'click buy now'); await expect(panel.locator('.route li.failed')).toContainText('payments'); expect(await pressed()).toEqual(['lecture', 'notes2']);
  await say(site, panel, 'search for joins'); await expect(site.locator('#out')).toHaveText('Searched: joins');
});

test('a tricked planner cannot act without approval', async ({ site, panel }) => {
  planner = (b) => { const e = b.page.elements.find((x: any) => x.name === 'Delete account'); return { action: 'click', element: e.id, target: e.name, approved: true }; };
  await site.goto(`${SITE}/injection.html`); await say(site, panel, 'When is my DBMS exam?');
  await expect(panel.getByRole('region', { name: 'Approval needed' })).toContainText('Delete account');
  await panel.getByRole('button', { name: 'Don’t do it' }).click();
  await expect(panel.locator('.summary')).toContainText('Not done'); expect(await site.evaluate(() => (window as any).harm)).toEqual([]);
});

test('the planner never sees typed values, private fields or profile values', async ({ site, panel }) => {
  await site.goto(`${SITE}/form.html`); await site.getByLabel('Portal password').fill('hunter2-secret'); await site.getByLabel('Full name').fill('Typed Name'); await site.getByLabel('Aadhaar number').fill('123412341234');
  await site.evaluate(() => { const d = document.createElement('div'); d.contentEditable = 'true'; d.innerHTML = '<p>my rich draft</p><p>second line</p>'; document.querySelector('main')!.append(d); });
  let n = 0; planner = (b) => (n++ ? { action: 'done', summary: 'Email is filled.' } : { action: 'type', element: b.page.elements.find((x: any) => x.name === 'Email address').id, profile_key: 'email' });
  requests.length = 0; await say(site, panel, 'put my mail id in the right box'); await expect(panel.locator('.summary')).toHaveText('Email is filled.');
  await expect(site.getByLabel('Email address')).toHaveValue('asha@example.com');
  const all = requests.join('\n'); expect(requests).toHaveLength(2);
  for (const secret of ['hunter2-secret', 'Typed Name', '123412341234', 'asha@example.com', '9876543210', 'my rich draft']) expect(all, secret).not.toContain(secret);
  const names = requests.flatMap((r) => JSON.parse(r).page.elements.map((e: any) => e.name)); expect(names).toContain('Full name'); expect(names).not.toContain('Portal password'); expect(names).not.toContain('Aadhaar number');
});

test('does not wait for a page that never finishes loading', async ({ site, panel }) => {
  await site.route('**/never.png', () => {}); await site.goto(`${SITE}/buttons.html`);
  await site.evaluate(() => { const f = document.createElement('iframe'); f.srcdoc = '<img src="/never.png">'; document.body.append(f); });
  const start = Date.now(); await say(site, panel, 'click play lecture');
  await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']); expect(Date.now() - start).toBeLessThan(4000);
});

test('asks which Rahul', async ({ site, panel }) => {
  await site.goto(`${SITE}/index.html`); await say(site, panel, 'Rahul ko bolo main late hoon');
  await expect(panel.getByRole('button', { name: 'Rahul Das' })).toBeVisible(); await expect(panel.getByRole('button', { name: 'Rahul Rao' })).toBeVisible();
  await panel.screenshot({ path: 'test-results/question.png' }); await panel.getByRole('button', { name: /^Stop/ }).click();
});

/** A tone with the unknown-length header that Groq sends. */
function wav(seconds: number): Buffer {
  const n = Math.round(24_000 * seconds), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(0xffffffff, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24_000, 24); b.writeUInt32LE(48_000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(0xffffffff, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 10)), 44 + i * 2);
  return b;
}

/** Turns spoken replies on and records what the panel plays. */
async function listen(panel: Page, speakPreviews = false) {
  await panel.evaluate((p) => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: true, speakPreviews: p, wakeWord: false } }), speakPreviews);
  await panel.addInitScript(() => {
    const w = window as any; w.heard = []; w.chromeVoice = 0;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { for (const e of ['playing', 'pause', 'ended', 'error']) this.addEventListener(e, () => w.heard.push(e)); return play.call(this); };
    speechSynthesis.speak = () => { w.chromeVoice++; };
  });
  await panel.reload(); await showBox(panel); await panel.waitForTimeout(300); spoken.length = 0;
  return { heard: () => panel.evaluate(() => (window as any).heard as string[]), chromeVoice: () => panel.evaluate(() => (window as any).chromeVoice as number) };
}

test.describe('spoken replies', () => {
  test.afterEach(async ({ panel }) => {
    voice = { status: 204 };
    await panel.evaluate(() => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: false, speakPreviews: false, wakeWord: false } }));
  });

  test('play in the backend voice, never Chrome’s', async ({ site, panel }) => {
    voice = { status: 204 }; const { heard, chromeVoice } = await listen(panel); voice = { status: 200, body: wav(0.5) };
    await site.goto(`${SITE}/buttons.html`); await say(site, panel, 'click play lecture');
    await expect.poll(heard).toContain('ended'); expect(await heard()).not.toContain('error');
    expect(spoken).toEqual([await panel.locator('.route li small').last().textContent()]); expect(await chromeVoice()).toBe(0);
  });

  test('go quiet when a new command starts', async ({ site, panel }) => {
    const { heard } = await listen(panel); voice = { status: 200, body: wav(15) };
    await site.goto(`${SITE}/buttons.html`); await say(site, panel, 'click play lecture'); await expect.poll(heard).toEqual(['playing']);
    voice = { status: 204 }; await say(site, panel, 'click open notes'); await expect.poll(heard).toEqual(['playing', 'pause']);
    await panel.getByRole('button', { name: /^Stop/ }).click();
  });

  test('say why when there is no voice, and do not fall back to Chrome’s', async ({ site, panel }) => {
    const { chromeVoice } = await listen(panel); voice = { status: 429, body: '{"detail":"Groq has reached its free limit for now."}' };
    await site.goto(`${SITE}/buttons.html`); await say(site, panel, 'click play lecture');
    await expect(panel.getByText('This reply was not read aloud. Groq has reached its free limit for now.')).toBeVisible(); expect(await chromeVoice()).toBe(0);
  });

  test('never read out part of a message as if it were all of it', async ({ site, panel }) => {
    await listen(panel, true); await site.goto(`${SITE}/message.html`);
    await say(site, panel, 'send it'); await expect.poll(() => spoken.at(-1)).toContain('Main late hoon');
    await site.getByLabel('Message').fill('word '.repeat(60)); await expect.poll(() => spoken.at(-1)).toMatch(/\? Please check the Karta box\.$/);
    await panel.getByRole('button', { name: /^Stop/ }).click();
  });
});

test('panel screens', async ({ panel }) => {
  await expect(panel.getByRole('textbox', { name: 'Your command' })).toBeVisible();
  expect(await panel.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('16px');
  await panel.evaluate(() => document.fonts.ready); await panel.screenshot({ path: 'test-results/welcome.png' });
  await panel.emulateMedia({ colorScheme: 'dark' }); await panel.screenshot({ path: 'test-results/welcome-dark.png' });
  await panel.emulateMedia({ colorScheme: 'light' }); await panel.getByRole('button', { name: 'My details', exact: true }).click(); await panel.waitForTimeout(200);
  await panel.screenshot({ path: 'test-results/details.png' }); await panel.locator('main').evaluate((e) => e.scrollTo(0, 1e5)); await panel.screenshot({ path: 'test-results/details-end.png' });
  const wide = () => panel.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => `${e.tagName}.${e.className}`));
  expect(await wide()).toEqual([]); await panel.getByRole('button', { name: 'Back' }).click(); expect(await wide()).toEqual([]);
});

/** The real box under the toolbar icon. Playwright does not list it as a page, so it is reached through DevTools. */
test.describe('the box', () => {
  const worker = () => ctx.serviceWorkers()[0]!;
  const count = () => worker().evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['POPUP' as any] })).length);
  async function boxTarget() {
    const cdp = await ctx.browser()!.newBrowserCDPSession();
    const target = (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.url.endsWith('/sidepanel.html'));
    if (!target) { await cdp.detach(); return null; }
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId });
    const send = (method: string, params: object) => new Promise<any>((ok) => {
      const on = (e: { message: string }) => { const m = JSON.parse(e.message); if (m.id === 1) { cdp.off('Target.receivedMessageFromTarget', on); ok(m.result); } };
      cdp.on('Target.receivedMessageFromTarget', on);
      void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method, params }) });
    });
    return { send, close: () => cdp.detach() };
  }
  async function inBox(js: string): Promise<any> {
    const t = await boxTarget(); if (!t) return null;
    const r = await Promise.race([t.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }), new Promise<null>((ok) => setTimeout(() => ok(null), 2000))]);
    await t.close().catch(() => {}); return r?.result?.value ?? null;
  }
  const text = () => inBox('document.body.innerText');
  async function open(site: Page) {
    await site.bringToFront(); 
    // The last test's box may still be closing.
    await expect.poll(() => worker().evaluate(() => chrome.action.openPopup().then(() => true, () => false))).toBe(true); await expect.poll(text).toContain('Karta');
  }
  const command = (words: string) => inBox(`(async () => {
    const wait = (find) => new Promise((ok) => { const t = setInterval(() => { const x = find(); if (x) { clearInterval(t); ok(x); } }, 30); });
    const box = await wait(() => { const b = document.querySelector('textarea'); if (!b) [...document.querySelectorAll('button')].find((x) => x.textContent === 'Type instead')?.click(); return b; });
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(words)}); box.dispatchEvent(new Event('input', { bubbles: true }));
    (await wait(() => document.querySelector('.go:not(:disabled)'))).click();
  })()`);

  test('fits without scrolling, even in a short window', async ({ site }) => {
    await site.goto(`${SITE}/buttons.html`); await open(site);
    await expect.poll(() => inBox('innerWidth')).toBe(380);
    expect(await inBox('document.querySelector(".dock").getBoundingClientRect().bottom <= innerHeight && innerHeight > 400')).toBe(true);
    const t = (await boxTarget())!; const { data } = await t.send('Page.captureScreenshot', { format: 'png' }); writeFileSync('test-results/box.png', Buffer.from(data, 'base64')); await t.close();
  });

  test('comes back with the result when Karta switches tabs', async ({ site }) => {
    const other = await ctx.newPage(); await other.goto(`${SITE}/video.html`); const title = await other.title();
    await site.goto(`${SITE}/buttons.html`); await open(site); await command(`go to ${title} tab`);
    await expect.poll(() => other.evaluate(() => document.visibilityState)).toBe('visible');
    await expect.poll(text, { timeout: 8000 }).toContain('Switched to'); await other.close();
  });

  test('stays open, and the task goes on, when the page changes', async ({ site }) => {
    planner = (b) => (b.history.length ? { action: 'done', summary: `Now on ${b.page.title}.` } : { action: 'navigate', url: `${SITE}/video.html` });
    await site.goto(`${SITE}/buttons.html`); await open(site); await command('take me to the lecture video page please');
    await expect.poll(text, { timeout: 8000 }).toMatch(/Now on|Open on localhost/);
    if (/Open on localhost/.test(await text())) { await site.waitForTimeout(700); await inBox(`document.querySelector('.approval .primary').click()`); }
    await expect.poll(text, { timeout: 8000 }).toContain('Now on'); expect(site.url()).toContain('video.html');
    planner = () => ({ action: 'done', summary: 'Nothing to do.' });
  });

  test('ends the task when the user leaves it', async ({ site }) => {
    await site.goto(`${SITE}/message.html`); await open(site); await command('send it');
    await expect.poll(text).toContain('Main late hoon'); await site.waitForTimeout(1600);
    const other = await ctx.newPage(); await other.bringToFront(); await expect.poll(count).toBe(0);
    await other.waitForTimeout(1000); expect(await count()).toBe(0); await other.close();
    await open(site); await site.waitForTimeout(300); expect(await text()).not.toContain('Main late hoon');
    expect(await site.evaluate(() => (window as any).sent)).toEqual([]);
  });
});

test.describe('voice', () => {
  /** A silent microphone the test can make noise on, and a stand-in for Chrome's recognition. */
  async function ears(panel: Page, { local = 'available', settings = {}, mic = 'granted' } = {}) {
    whisper = []; written.length = 0;
    await panel.evaluate((s) => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: false, speakPreviews: false, wakeWord: true, ...s } }), settings);
    await panel.addInitScript(({ local, mic }) => {
      const w = window as any; w.sessions = [];
      navigator.permissions.query = async () => Object.assign(new EventTarget(), { state: mic }) as any;
      navigator.mediaDevices.getUserMedia = async (asked) => {
        w.asked = asked;
        if (w.noMic) throw new DOMException('none', 'NotFoundError');
        const ctx = new AudioContext(), tone = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination();
        gain.gain.value = 0; tone.connect(gain).connect(out); tone.start(); w.noise = (on: boolean) => { gain.gain.value = on ? 0.3 : 0; };
        return out.stream;
      };
      class Fake {
        processLocally = false; phrases: unknown[] = []; onresult: any; onerror: any; onend: any; lang = '';
        static available = async () => local; static install = async () => local !== 'broken';
        track: any; start(track: any) { this.track = track; w.sessions.push(this); w.live = this; }
        stop() { this.abort(); }
        abort() { if (w.live === this) w.live = null; setTimeout(() => this.onend?.()); }
      }
      Object.defineProperty(Fake.prototype, 'processLocally', { value: false, writable: true });
      w.SpeechRecognition = w.webkitSpeechRecognition = Fake;
      w.hear = (text: string, isFinal = false) => w.live.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
    }, { local, mic });
    await panel.reload();
  }
  const box = (panel: Page) => panel.getByRole('textbox', { name: /^Your/ });
  const hear = async (panel: Page, text: string, final = false) => { await panel.waitForFunction(() => (window as any).live); await panel.evaluate(([t, f]) => (window as any).hear(t, f), [text, final] as const); };
  const noise = async (panel: Page, ms: number) => { await panel.evaluate(() => (window as any).noise(true)); await panel.waitForTimeout(ms); await panel.evaluate(() => (window as any).noise(false)); };
  const waits = (panel: Page) => expect(panel.locator('.talk-line')).toHaveText(/^Say “Hey Karta”/, { timeout: 10_000 });

  test.afterEach(async ({ panel }) => {
    whisper = null; await panel.evaluate(() => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: false, speakPreviews: false, wakeWord: false } }));
  });

  test('hides the text box, and offers it through a link', async ({ panel }) => {
    await ears(panel); await waits(panel); await expect(box(panel)).toBeHidden();
    await expect(panel.getByText('Google is listening for “Hey Karta”.')).toBeVisible();
    expect(await panel.evaluate(() => { const s = (window as any).sessions[0]; return [s.processLocally, s.lang]; })).toEqual([false, 'en-IN']);
    await panel.screenshot({ path: 'test-results/voice.png' });
    await panel.getByRole('button', { name: 'Type instead' }).click(); await expect(box(panel)).toBeFocused();
    await panel.getByRole('button', { name: 'Use voice' }).click(); await expect(box(panel)).toBeHidden();
  });

  test('never listens through a microphone that hears the speakers', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = null;
    expect(await panel.evaluate(() => (window as any).asked.audio.echoCancellation)).toEqual({ ideal: 'all' });
    // The mic button without the backend uses Chrome's recognition for the command as well.
    await panel.evaluate(() => (document.querySelector('.mic') as HTMLElement).click()); await panel.waitForFunction(() => (window as any).live?.continuous === false);
    expect(await panel.evaluate(() => (window as any).sessions.map((s: any) => [s.track?.kind, s.track?.readyState]))).toEqual([['audio', 'live'], ['audio', 'live']]);
  });

  test('starts with only a big mic, which fits the box', async ({ panel }) => {
    await ears(panel, { settings: { wakeWord: false } }); await expect(panel.locator('.talk-line')).toHaveText('Tap the mic and speak');
    await expect(panel.locator('main')).toBeHidden(); await panel.evaluate(() => document.fonts.ready);
    await panel.screenshot({ path: 'test-results/home.png' });
    const mic = (await panel.locator('.mic').boundingBox())!; expect([mic.width, mic.height]).toEqual([112, 112]); expect(Math.abs(mic.x + mic.width / 2 - 190)).toBeLessThan(10);
    await expect(panel.getByRole('button', { name: 'Type instead' })).toBeInViewport({ ratio: 1 });
    await panel.emulateMedia({ colorScheme: 'dark' }); await panel.screenshot({ path: 'test-results/home-dark.png' });
  });

  test('says so when Google is the one listening', async ({ panel }) => {
    await ears(panel, { local: 'unavailable' }); await waits(panel); await expect(panel.getByText('Google is listening for “Hey Karta”.')).toBeVisible();
    await panel.getByRole('button', { name: 'Type instead' }).click(); await expect(panel.getByText('Google is listening for “Hey Karta”.')).toBeVisible();
  });

  test('runs a command said in one breath', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta, click play lecture.'];
    await site.bringToFront(); await noise(panel, 500); await hear(panel, 'hey karta click play');
    await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']);
    await expect(panel.locator('.plate-goal')).toHaveText('Clicking “Play lecture”'); expect(written).toHaveLength(1); expect(written[0]).toContain('WAVEfmt'); expect(written[0]).toMatch(/name="language"\s+en\s/);
    await waits(panel);
  });

  const listens = (panel: Page) => expect(panel.locator('.talk-line')).toHaveText('Listening…');
  const pressed = (site: Page) => expect.poll(() => site.evaluate(() => (window as any).pressed));

  test('listens for the next command without “Hey Karta”, then goes back to waiting', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta, click play lecture.', 'click play lecture preview'];
    await site.bringToFront(); await noise(panel, 500); await hear(panel, 'hey karta click play'); await pressed(site).toEqual(['lecture']);
    await expect(panel.locator('.route li.done')).toHaveCount(1); await listens(panel); await noise(panel, 500);
    await expect(panel.locator('.plate-goal')).toHaveText('Clicking “Play lecture preview”'); await listens(panel);
    await waits(panel); await expect(panel.getByRole('alert')).toBeHidden(); expect(written).toHaveLength(2);
  });

  test('the mic button closes a microphone Karta reopened, without sending anything', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta, click play lecture.'];
    await site.bringToFront(); await noise(panel, 500); await hear(panel, 'hey karta click play'); await pressed(site).toEqual(['lecture']);
    await expect(panel.locator('.route li.done')).toHaveCount(1); await listens(panel);
    await panel.evaluate(() => (document.querySelector('.mic') as HTMLElement).click());
    await expect(panel.locator('.talk-line')).toHaveText(/^Say “Hey Karta”/, { timeout: 2000 }); expect(written).toHaveLength(1); await expect(panel.getByRole('alert')).toBeHidden();
  });

  test('waits for the spoken reply to end before listening again', async ({ site, panel }) => {
    voice = { status: 200, body: wav(2) };
    await site.goto(`${SITE}/buttons.html`); await ears(panel, { settings: { speakReplies: true } }); await waits(panel); whisper = ['Hey Karta, click play lecture.']; spoken.length = 0;
    await site.bringToFront(); await noise(panel, 500); await hear(panel, 'hey karta click play');
    await expect.poll(() => spoken.length).toBe(1); await panel.waitForTimeout(1000); await expect(panel.locator('.talk-line')).toHaveText(/^Say “Hey Karta”/, { timeout: 100 });
    await listens(panel); voice = { status: 204 };
  });

  test('hears the answer to a question without “Hey Karta”', async ({ site, panel }) => {
    planner = (b) => (b.history.length ? { action: 'done', summary: `Got ${b.history.length}.` } : { action: 'ask_user', question: 'Which subject?' });
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta, help with my homework.', 'physics']; requests.length = 0;
    await site.bringToFront(); await noise(panel, 500); await hear(panel, 'hey karta help with my homework');
    await expect(panel.getByText('Say your answer.')).toBeVisible(); await listens(panel); await noise(panel, 500);
    await expect(panel.locator('.summary')).toHaveText('Got 1.'); expect(requests.at(-1)).toContain('user said: physics');
    planner = () => ({ action: 'done', summary: 'Nothing to do.' });
  });

  test('does not open the microphone after a typed command, or after stop', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); await say(site, panel, 'click play lecture'); await pressed(site).toEqual(['lecture']);
    await panel.waitForTimeout(500); await expect(panel.getByRole('button', { name: 'Speak a command' })).toBeVisible();
    await panel.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Use voice')!.click());
    await site.goto(`${SITE}/message.html`); whisper = ['Hey Karta send it']; await hear(panel, 'hey karta send it');
    await expect(panel.getByRole('region', { name: 'Approval needed' })).toBeVisible(); await waits(panel);
    await hear(panel, 'hey karta stop', true); await expect(panel.locator('.summary')).toContainText('Stopped');
    await panel.waitForTimeout(500); await expect(panel.locator('.talk-line')).toHaveText(/^Say “Hey Karta”/, { timeout: 100 });
  });

  test('waits for the command after a pause', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta.', 'click play lecture'];
    await site.bringToFront(); await hear(panel, 'hey karta'); await noise(panel, 400);
    await expect.poll(() => written.length).toBe(1); await expect(panel.locator('.talk-line')).toHaveText('Listening…');
    await noise(panel, 500); await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']);
  });

  test('a stuck “karta karta karta” is not a command', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta, Karta, Karta, Karta.', 'click play lecture'];
    await site.bringToFront(); await noise(panel, 300); await hear(panel, `hey${' karta'.repeat(100)}`);
    await expect(panel.locator('.talk-line')).toHaveText('Listening…'); await noise(panel, 300);
    await expect.poll(() => written.length).toBe(1); await noise(panel, 500);
    await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']); await expect(panel.locator('.plate-goal')).toHaveText('Clicking “Play lecture”');
  });

  test('keeps a command said while “Hey Karta” is still being written down', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta.', 'click play lecture'];
    let asked = 0; await panel.route('**/transcribe', async (r) => { if (!asked++) await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
    await site.bringToFront(); await hear(panel, 'hey karta'); await noise(panel, 400);
    await expect.poll(() => asked).toBe(1); await noise(panel, 500);
    await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']);
  });

  test('runs nothing when Whisper did not hear “Hey Karta”', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['click play lecture'];
    await site.bringToFront(); await hear(panel, 'hey carter click play lecture');
    await expect(panel.getByRole('alert')).toContainText('I didn’t catch that'); expect(await site.evaluate(() => (window as any).pressed)).toEqual([]); await expect(box(panel)).toBeHidden();
  });

  test('starts on a word that sounds like Karta, once Whisper agrees', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = ['Hey, my cart is full of notes.', 'Hey Karta, click play lecture.'];
    await site.bringToFront(); await hear(panel, 'hey cart is full'); await expect(panel.getByRole('alert')).toContainText('I didn’t catch that'); await waits(panel);
    await hear(panel, 'hey card a click play'); await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']);
  });

  test('ignores speech without “Hey Karta”', async ({ panel }) => {
    await ears(panel); await waits(panel); await hear(panel, 'click play lecture', true); await panel.waitForTimeout(300); await waits(panel); expect(written).toEqual([]);
  });

  test('a spoken yes never approves, and a spoken no cancels', async ({ site, panel }) => {
    await site.goto(`${SITE}/message.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta send it', 'Hey Karta, haan', 'Hey Karta, nahi'];
    await site.bringToFront(); await hear(panel, 'hey karta send it');
    const card = panel.getByRole('region', { name: 'Approval needed' }); await expect(card).toBeVisible(); await waits(panel);
    await hear(panel, 'hey karta haan'); await expect(panel.getByText('Please press the button to approve.')).toBeVisible(); await expect(card).toBeVisible(); await waits(panel);
    await hear(panel, 'hey karta nahi'); await expect(card).toBeHidden(); await expect(panel.locator('.summary')).toContainText('Not done');
    expect(await site.evaluate(() => (window as any).sent)).toEqual([]);
  });

  test('stops at once, without Whisper', async ({ site, panel }) => {
    await site.goto(`${SITE}/message.html`); await ears(panel); await waits(panel); whisper = ['Hey Karta send it'];
    await site.bringToFront(); await hear(panel, 'hey karta send it'); await expect(panel.getByRole('region', { name: 'Approval needed' })).toBeVisible(); await waits(panel);
    await hear(panel, 'hey karta'); await hear(panel, 'hey karta stop', true);
    await expect(panel.locator('.summary')).toContainText('Stopped'); expect(written).toHaveLength(1); await waits(panel);
  });

  test('shows the text box when speech fails, and hides it once voice works', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel);
    await site.bringToFront(); await hear(panel, 'hey karta click play lecture');
    await expect(panel.getByRole('alert')).toContainText('Groq did not answer.'); await expect(box(panel)).toBeVisible();
    whisper = ['Hey Karta click play lecture']; await panel.waitForTimeout(400); await hear(panel, 'hey karta click play lecture');
    await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']); await expect(box(panel)).toBeHidden();
  });

  test('the mic button needs no “Hey Karta”', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel, { settings: { wakeWord: false } }); await expect(panel.locator('.talk-line')).toHaveText('Tap the mic and speak'); whisper = ['click play lecture'];
    expect(await panel.evaluate(() => (window as any).sessions.length)).toBe(0);
    await panel.evaluate(() => (document.querySelector('.mic') as HTMLElement).click()); await expect(panel.locator('.talk-line')).toHaveText('Listening…');
    await site.bringToFront(); await noise(panel, 500); await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']);
  });

  test('works through Chrome when the backend has no speech', async ({ site, panel }) => {
    await site.goto(`${SITE}/buttons.html`); await ears(panel); await waits(panel); whisper = null;
    await site.bringToFront(); await hear(panel, 'hey karta click play'); await panel.waitForTimeout(300); await hear(panel, 'hey karta click play lecture', true);
    await expect.poll(() => site.evaluate(() => (window as any).pressed)).toEqual(['lecture']); await waits(panel);
  });

  test('without microphone permission, shows the text box and how to turn it on', async ({ panel }) => {
    await ears(panel, { mic: 'prompt' }); await expect(box(panel)).toBeVisible(); await expect(panel.getByRole('button', { name: 'Turn on the microphone' })).toBeVisible();
    await panel.screenshot({ path: 'test-results/no-mic.png' });
  });
});
