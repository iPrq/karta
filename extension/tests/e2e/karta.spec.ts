import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SITE = 'http://localhost:5599';
/** Not 8787, so the tests can run while the real backend does. */
const PORT = 5598;
const profile = { fullName: 'Asha Rao', email: 'asha@example.com', phone: '9876543210', dateOfBirth: '2005-03-14', gender: 'Female', state: 'Karnataka', pincode: '560056' };
const contacts = [{ id: '1', name: 'Rahul Das', phone: '9876543210' }, { id: '2', name: 'Rahul Rao', phone: '9876500000' }];

let ctx: BrowserContext, server: Server, dir: string, id: string;
const requests: string[] = [];
const spoken: string[] = [];
let voice: { status: number; body?: string | Buffer } = { status: 204 };
let planner: (body: any) => unknown = () => ({ action: 'done', summary: 'Nothing to do.' });

const test = base.extend<{ site: Page; panel: Page }>({
  site: async ({}, use) => { const p = await ctx.newPage(); await use(p); await p.close(); },
  panel: async ({}, use) => {
    const p = await ctx.newPage(); await p.setViewportSize({ width: 380, height: 780 });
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
      if (req.url === '/health') return void res.end('{"speech":false,"planner":true}');
      if (req.url === '/speak') { spoken.push(JSON.parse(body).text); if (Buffer.isBuffer(voice.body)) res.setHeader('content-type', 'audio/wav'); res.statusCode = voice.status; return void res.end(voice.body); }
      requests.push(body); res.end(JSON.stringify({ action: planner(JSON.parse(body)), model: 'mock' }));
    });
  });
  await new Promise<void>((ok, no) => server.once('error', no).listen(PORT, '127.0.0.1', ok));
  ctx = await chromium.launchPersistentContext(join(dir, 'profile'), { ...(process.env.KARTA_CHROMIUM ? { executablePath: process.env.KARTA_CHROMIUM } : { channel: 'chromium' }), headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'] });
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker')); id = worker.url().split('/')[2]!;
  await worker.evaluate((d) => chrome.storage.local.set(d), { profile, contacts, settings: { language: 'auto', speakReplies: false, speakPreviews: false, runAfterSpeech: false } });
});
test.afterAll(async () => { await ctx?.close(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

/** Run a command against `site`: it must be the front tab when the worker looks. */
async function say(site: Page, panel: Page, text: string) {
  await panel.getByRole('textbox', { name: 'Your command' }).fill(text);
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
  await panel.evaluate((p) => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: true, speakPreviews: p, runAfterSpeech: false } }), speakPreviews);
  await panel.addInitScript(() => {
    const w = window as any; w.heard = []; w.chromeVoice = 0;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { for (const e of ['playing', 'pause', 'ended', 'error']) this.addEventListener(e, () => w.heard.push(e)); return play.call(this); };
    speechSynthesis.speak = () => { w.chromeVoice++; };
  });
  await panel.reload(); await expect(panel.getByRole('textbox', { name: 'Your command' })).toBeVisible(); await panel.waitForTimeout(300); spoken.length = 0;
  return { heard: () => panel.evaluate(() => (window as any).heard as string[]), chromeVoice: () => panel.evaluate(() => (window as any).chromeVoice as number) };
}

test.describe('spoken replies', () => {
  test.afterEach(async ({ panel }) => {
    voice = { status: 204 };
    await panel.evaluate(() => chrome.storage.local.set({ settings: { language: 'auto', speakReplies: false, speakPreviews: false, runAfterSpeech: false } }));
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
    await site.getByLabel('Message').fill('word '.repeat(60)); await expect.poll(() => spoken.at(-1)).toMatch(/\? Please check the panel\.$/);
    await panel.getByRole('button', { name: /^Stop/ }).click();
  });
});

test('panel screens', async ({ panel }) => {
  await expect(panel.getByText('What should I do on this page?')).toBeVisible();
  expect(await panel.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('16px');
  await panel.evaluate(() => document.fonts.ready); await panel.screenshot({ path: 'test-results/welcome.png' });
  await panel.emulateMedia({ colorScheme: 'dark' }); await panel.screenshot({ path: 'test-results/welcome-dark.png' });
  await panel.emulateMedia({ colorScheme: 'light' }); await panel.getByRole('button', { name: 'My details', exact: true }).click(); await panel.waitForTimeout(200);
  await panel.screenshot({ path: 'test-results/details.png' }); await panel.locator('main').evaluate((e) => e.scrollTo(0, 1e5)); await panel.screenshot({ path: 'test-results/details-end.png' });
  await panel.setViewportSize({ width: 300, height: 600 }); await panel.waitForTimeout(100);
  const wide = () => panel.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => `${e.tagName}.${e.className}`));
  expect(await wide()).toEqual([]); await panel.getByRole('button', { name: 'Back' }).click(); expect(await wide()).toEqual([]); await panel.screenshot({ path: 'test-results/narrow.png' });
});
