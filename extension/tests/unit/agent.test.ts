import { describe, expect, it, vi } from 'vitest';
import { Agent, NeedsAccess, PlannerUnavailable, type AgentDeps } from '../../src/background/agent';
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
  it('waits for site access and stops if refused', async () => {
    const t = setup({ read: vi.fn(async () => { throw new NeedsAccess('https://a.test/x'); }) }); const run = t.agent.run('scroll down');
    const s = await t.until((x) => x.pending); expect(s.pending).toMatchObject({ kind: 'access', origin: 'https://a.test/*' });
    t.agent.decide(s.pending!.id, false); await run; expect(t.state.status).toBe('failed');
  });
});
