import { describe, expect, it, vi } from 'vitest';
import { Agent, NeedsAccess, PlannerUnavailable, type AgentDeps, type PlanRequest } from '../../src/background/agent';
import type { Preview, Snapshot, TaskState } from '../../src/core/types';

const page: Snapshot = {
  version: 'v1', url: 'https://chat.test/', title: 'Chat', text: '', hasMedia: false, hiddenSensitive: 0,
  elements: [{ id: 1, role: 'button', name: 'Send', submits: true }, { id: 2, role: 'button', name: 'Open notes', context: 'Unit 1' }, { id: 3, role: 'button', name: 'Open notes', context: 'Unit 2' }],
};
function setup(over: Partial<AgentDeps> = {}) {
  let state!: TaskState; const world = { hash: 'a' };
  const deps = {
    read: vi.fn(async () => page),
    preview: vi.fn(async (): Promise<Preview | null> => ({ hash: world.hash, target: 'Send', url: page.url, title: '', fields: [{ label: 'Message', value: world.hash }] })),
    runOnPage: vi.fn(async () => ({ ok: true, verified: true, outcome: 'ok' })),
    navigate: vi.fn(async () => ({ ok: true, outcome: 'opened' })), switchTab: vi.fn(async () => ({ ok: true, outcome: 'switched' })),
    plan: vi.fn(async (): Promise<{ action: unknown }> => { throw new PlannerUnavailable('offline'); }),
    contacts: vi.fn(async () => [{ id: '1', name: 'Rahul Das', phone: '9876543210' }, { id: '2', name: 'Rahul Rao', phone: '9876500000' }]),
    profileKeys: vi.fn(async () => []), emit: (s: TaskState) => { state = s; }, sleep: () => new Promise<void>((r) => setTimeout(r, 5)), ...over,
  } satisfies AgentDeps;
  const agent = new Agent(deps);
  const until = (f: (s: TaskState) => unknown) => vi.waitFor(() => { if (!f(state)) throw new Error(`waiting: ${JSON.stringify(state)}`); return state; });
  return { agent, deps, world, until, get state() { return state; } };
}

describe('agent', () => {
  it('sends nothing until approved, then sends once', async () => {
    const t = setup(); const run = t.agent.run('bhejo');
    const s = await t.until((x) => x.pending?.kind === 'approval');
    expect(t.deps.runOnPage).not.toHaveBeenCalled();
    t.agent.decide('wrong-id', true); expect(t.deps.runOnPage).not.toHaveBeenCalled();
    t.agent.decide(s.pending!.id, true); await run;
    expect(t.deps.runOnPage).toHaveBeenCalledExactlyOnceWith({ action: 'click', element: 1 }, 'v1', 'a');
    expect(t.state.status).toBe('done');
  });
  it('voids the approval card when the draft changes', async () => {
    const t = setup(); const run = t.agent.run('send it');
    const old = (await t.until((x) => x.pending)).pending!.id;
    t.world.hash = 'b';
    const s = await t.until((x) => x.pending?.kind === 'approval' && x.pending.changed);
    t.agent.decide(old, true); await new Promise((r) => setTimeout(r, 30));
    expect(t.deps.runOnPage).not.toHaveBeenCalled();
    t.agent.decide(s.pending!.id, false); await run;
    expect(t.deps.runOnPage).not.toHaveBeenCalled(); expect(t.state.status).toBe('failed');
  });
  it('re-asks when the draft changes in the instant after approval', async () => {
    const t = setup({ sleep: () => new Promise(() => {}) }); void t.agent.run('send it');
    const s = await t.until((x) => x.pending);
    t.world.hash = 'b'; t.agent.decide(s.pending!.id, true);
    await t.until((x) => x.pending?.kind === 'approval' && x.pending.changed && x.pending.preview.hash === 'b');
    expect(t.deps.runOnPage).not.toHaveBeenCalled(); t.agent.stop();
  });
  it('"ruko" cancels a pending approval for good', async () => {
    const t = setup(); const run = t.agent.run('send it'); const s = await t.until((x) => x.pending);
    await t.agent.run('ruko'); t.agent.decide(s.pending!.id, true); await run;
    expect(t.deps.runOnPage).not.toHaveBeenCalled(); expect(t.state).toMatchObject({ status: 'stopped', pending: null });
  });
  it('stop aborts a planner request and ignores its late reply', async () => {
    let reply!: (v: { action: unknown }) => void; let signal!: AbortSignal;
    const t = setup({ plan: vi.fn((_r, s) => { signal = s; return new Promise<{ action: unknown }>((r) => { reply = r; }); }) });
    const run = t.agent.run('do something clever'); await vi.waitFor(() => expect(signal).toBeDefined());
    t.agent.stop(); expect(signal.aborted).toBe(true); reply({ action: { action: 'click', element: 2 } }); await run;
    expect(t.deps.runOnPage).not.toHaveBeenCalled();
  });
  it('still asks when the planner claims approval was given', async () => {
    const t = setup({ plan: vi.fn(async () => ({ action: { action: 'click', element: 1, target: 'Send', approved: true } })) });
    void t.agent.run('read the timetable'); await t.until((x) => x.pending?.kind === 'approval');
    expect(t.deps.runOnPage).not.toHaveBeenCalled(); t.agent.stop();
  });
  it.each([['yes', 1], ['no', 0]])('asks before using a name that only sounds right: %s', async (reply, opened) => {
    const t = setup({ contacts: vi.fn(async () => [{ id: '1', name: 'Pahal', phone: '9876543210' }]) }); const run = t.agent.run('text Pahul I will be late');
    const s = await t.until((x) => x.pending);
    expect(s.pending).toMatchObject({ kind: 'question', question: 'No contact is called “Pahul”. Do you mean Pahal?' }); expect(t.deps.navigate).not.toHaveBeenCalled();
    t.agent.answer(s.pending!.id, reply); await run; expect(t.deps.navigate).toHaveBeenCalledTimes(opened);
  });
  it('says what it is doing with the contact’s real name, not the misheard one', async () => {
    const t = setup({ contacts: vi.fn(async () => [{ id: '1', name: 'Pahal', phone: '9876543210' }]) }); const run = t.agent.run('text Pahul Hi');
    const s = await t.until((x) => x.pending); expect(s.doing).toBe('');
    t.agent.answer(s.pending!.id, 'yes'); await run;
    expect(t.state.doing).toBe('Texting Pahal “Hi” on WhatsApp'); expect(t.state.steps[0]!.label).toContain('Pahal');
  });
  it('does not repeat a misheard command back', async () => {
    const t = setup({ plan: vi.fn(async () => ({ action: { action: 'done', summary: 'Obrigado.' } })) }); await t.agent.run('Obrigado');
    expect(t.state).toMatchObject({ status: 'failed', doing: '', summary: 'I didn’t catch that. Please say it again.' });
  });
  it.each(['I couldn’t find a video titled Okamori Faithful.', "I couldn't find Okamori Faithful.", 'Okamori Faithful was not found.', 'Okamori Faithful nahi mila.', 'Okamori Faithful नहीं मिला।'])('looks again for a misheard name before giving up: %s', async (summary) => {
    const video = { ...page, elements: [{ id: 7, role: 'link' as const, name: 'Omamori Faithful' }] };
    const replies = [{ action: 'done', summary }, { action: 'click', element: 7, target: 'Omamori Faithful' }, { action: 'done', summary: 'Playing Omamori Faithful.' }];
    const plan = vi.fn(async (_: PlanRequest) => ({ action: replies.shift() }));
    const t = setup({ plan, read: vi.fn(async () => video) }); await t.agent.run('play Okamori Faithful on YouTube');
    expect(plan.mock.calls[1]![0].history[0]).toMatchObject({ action: 'rejected', outcome: expect.stringContaining('misheard') });
    expect(t.deps.runOnPage).toHaveBeenCalledTimes(1); expect(t.state).toMatchObject({ status: 'done', summary: 'Playing Omamori Faithful.' });
  });
  it('accepts “not found” the second time, and other endings at once', async () => {
    const missing = setup({ plan: vi.fn(async () => ({ action: { action: 'done', summary: 'I could not find it.' } })) }); await missing.agent.run('play Okamori Faithful');
    expect(missing.deps.plan).toHaveBeenCalledTimes(2); expect(missing.state.summary).toBe('I could not find it.');
    const found = setup({ plan: vi.fn(async () => ({ action: { action: 'done', summary: 'Found it. The video is playing.' } })) }); await found.agent.run('play Omamori Faithful');
    expect(found.deps.plan).toHaveBeenCalledTimes(1);
  });
  it('asks which Rahul, then opens a draft', async () => {
    const t = setup(); const run = t.agent.run('Rahul ko bolo main late hoon');
    const s = await t.until((x) => x.pending?.kind === 'question');
    expect(s.pending).toMatchObject({ options: ['Rahul Das', 'Rahul Rao'] }); expect(t.deps.navigate).not.toHaveBeenCalled();
    t.agent.answer(s.pending!.id, 'Rahul Rao'); await run;
    expect(t.deps.navigate).toHaveBeenCalledWith(expect.stringContaining('phone=919876500000'), true);
  });
  it('asks between identical labels', async () => {
    const t = setup(); const run = t.agent.run('click open notes'); const s = await t.until((x) => x.pending);
    expect(s.pending).toMatchObject({ options: ['Open notes (Unit 1)', 'Open notes (Unit 2)'] });
    t.agent.answer(s.pending!.id, 'Open notes (Unit 2)'); await run;
    expect(t.deps.runOnPage).toHaveBeenCalledWith({ action: 'click', element: 3 }, 'v1', undefined);
  });
  it('stops after three failures and after 25 actions', async () => {
    const plan = vi.fn(async () => ({ action: { action: 'scroll', direction: 'down' } }));
    const bad = setup({ plan, runOnPage: vi.fn(async () => ({ ok: false, outcome: 'no' })) }); await bad.agent.run('keep going');
    expect(bad.deps.runOnPage).toHaveBeenCalledTimes(3);
    const long = setup({ plan }); await long.agent.run('keep going'); expect(long.deps.runOnPage).toHaveBeenCalledTimes(25); expect(long.state.status).toBe('failed');
  });
  it('stops clicking a control that keeps leading back to the same page', async () => {
    let id = 10; // Real readings give new ids every time.
    const read = vi.fn(async () => ({ ...page, version: `v${id}`, elements: [{ id: ++id, role: 'button' as const, name: 'Guide' }] }));
    const t = setup({ read, plan: vi.fn(async () => ({ action: { action: 'click', element: id, target: 'Guide' } })) });
    await t.agent.run('do something clever');
    expect(t.deps.runOnPage).toHaveBeenCalledTimes(2); expect(t.state.status).toBe('failed');
  });
  describe('typing the same text again', () => {
    let id = 10; // Real readings give new ids every time.
    const read = vi.fn(async () => ({ ...page, version: `v${id}`, elements: [{ id: ++id, role: 'textbox' as const, name: 'Type a message' }, { id: ++id, role: 'button' as const, name: 'Send' }] }));
    const type = (more = {}) => ({ action: { action: 'type', element: id - 1, target: 'Type a message', text: 'Hi', ...more } });
    const send = () => ({ action: { action: 'click', element: id, target: 'Send' } });
    const done = () => ({ action: { action: 'done', summary: 'Sent.' } });
    const follow = (...steps: (() => { action: unknown })[]) => vi.fn(async (_: PlanRequest) => (steps.shift() ?? done)());
    const approve = async (t: ReturnType<typeof setup>) => { const s = await t.until((x) => x.pending?.kind === 'approval'); t.agent.decide(s.pending!.id, true); await t.until((x) => x.pending?.id !== s.pending!.id); };

    it('is refused, and a planner that insists is stopped', async () => {
      const t = setup({ read, plan: vi.fn(async () => type()) }); await t.agent.run('greet them');
      expect(t.deps.runOnPage).toHaveBeenCalledTimes(1); expect(t.state.status).toBe('failed');
    });
    it.each([['clicking Send', send], ['pressing Enter', () => type({ submit: true })]])('is refused, and the planner can go on by %s', async (_, next) => {
      const plan = follow(type, type, next); const t = setup({ read, plan }); const run = t.agent.run('greet them');
      await approve(t); await run;
      expect(plan.mock.calls[2]![0].history[1]).toMatchObject({ action: 'rejected', outcome: expect.stringContaining('Do not type it again') });
      expect(t.deps.runOnPage).toHaveBeenCalledTimes(2); expect(t.state).toMatchObject({ status: 'done', summary: 'Sent.' });
    });
    it('is allowed once the first one was sent, and with other text', async () => {
      const t = setup({ read, plan: follow(type, send, type, () => type({ text: 'Hello' })) }); const run = t.agent.run('greet them twice');
      await approve(t); await run;
      expect(t.deps.runOnPage).toHaveBeenCalledTimes(4); expect(t.state.status).toBe('done');
    });
  });
  it('keeps clicking while the page moves on', async () => {
    let n = 0;
    const read = vi.fn(async () => ({ ...page, text: `Page ${++n}`, elements: [{ id: n, role: 'button' as const, name: 'Next' }] }));
    const t = setup({ read, plan: vi.fn(async () => ({ action: n > 5 ? { action: 'done', summary: 'ok' } : { action: 'click', element: n } })) });
    await t.agent.run('keep going'); expect(t.deps.runOnPage).toHaveBeenCalledTimes(5); expect(t.state.status).toBe('done');
  });
  it.each([['can you listen to me', false], ['use voice search', true]])('“%s” shows the planner the site’s voice search: %s', async (goal, shown) => {
    const plan = vi.fn(async (_: PlanRequest) => ({ action: { action: 'done', summary: 'Yes.' } }));
    const t = setup({ plan, read: vi.fn(async () => ({ ...page, elements: [{ id: 1, role: 'button' as const, name: 'Search with your voice' }] })) });
    await t.agent.run(goal);
    expect(plan.mock.calls[0]![0].snapshot.elements).toHaveLength(shown ? 1 : 0); expect(t.state.summary).toBe('Yes.');
  });
  it('waits for site access and stops if refused', async () => {
    const t = setup({ read: vi.fn(async () => { throw new NeedsAccess('https://a.test/x'); }) }); const run = t.agent.run('scroll down');
    const s = await t.until((x) => x.pending); expect(s.pending).toMatchObject({ kind: 'access', origin: 'https://a.test/*' });
    t.agent.decide(s.pending!.id, false); await run; expect(t.state.status).toBe('failed');
  });
});
