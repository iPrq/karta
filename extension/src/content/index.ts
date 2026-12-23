import { execute, type ExecuteRequest } from './actions';
import { preview, readPage } from './snapshot';

export type ContentRequest =
  | { karta: 'read' }
  | { karta: 'preview'; id: number; version: string }
  | ({ karta: 'execute' } & ExecuteRequest);

declare global { interface Window { __karta?: boolean } }

// The script is injected on demand and may be injected twice.
if (!window.__karta) {
  window.__karta = true;
  chrome.runtime.onMessage.addListener((msg: ContentRequest, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !msg?.karta) return;
    if (msg.karta === 'read') reply(readPage());
    else if (msg.karta === 'preview') reply(preview(msg.id, msg.version));
    else if (msg.karta === 'execute') { execute(msg).then(reply, (e) => reply({ ok: false, outcome: `The page reported an error: ${String(e?.message ?? e).slice(0, 120)}` })); return true; }
  });
}
