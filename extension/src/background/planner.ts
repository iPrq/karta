import { PlannerUnavailable, type PlanRequest } from './agent';

import { BACKEND } from '../core/config';

/** Roughly 6,000 tokens of page description. */
const BUDGET_CHARS = 18_000;

/** What leaves the device: labels and states, never field values, contacts or profile values. */
export function planPayload({ goal, snapshot, profileKeys, history }: PlanRequest) {
  const elements = [...snapshot.elements];
  const page = { url: stripUrl(snapshot.url), title: snapshot.title, text: snapshot.text, has_media: snapshot.hasMedia, private_fields_hidden: snapshot.hiddenSensitive, elements };
  while (elements.length && JSON.stringify(page).length > BUDGET_CHARS) {
    const i = elements.findLastIndex((e) => !e.inView);
    elements.splice(i >= 0 ? i : elements.length - 1, 1);
  }
  return { goal, page, profile_keys: profileKeys, history: history.slice(-8) };
}

/** Query strings often carry session or personal data. */
function stripUrl(url: string): string { const u = new URL(url); return u.origin + u.pathname; }

export async function plan(req: PlanRequest, signal: AbortSignal): Promise<{ action: unknown; model?: string }> {
  let res: Response;
  try {
    res = await fetch(`${BACKEND}/plan`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(planPayload(req)),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new PlannerUnavailable('That needs the AI planner, which is not running. Simple commands such as “scroll down”, “click Apply” or “fill this form” still work.');
  }
  if (!res.ok) {
    const detail = await res.json().then((j) => (typeof j?.detail === 'string' ? j.detail : ''), () => '');
    throw new PlannerUnavailable(detail || `The planner returned an error (${res.status}). Your draft is still on the page.`);
  }
  return res.json();
}
