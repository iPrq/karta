import type { Action } from './types';

/** Everything an approval is tied to. A change in any part voids it. */
export interface Binding {
  action: Action;
  /** Hash of the page address, target control and draft contents. */
  previewHash: string;
}

const LIFETIME_MS = 2 * 60_000;
const key = (b: Binding) => JSON.stringify([b.action, b.previewHash]);

/** Single-use approvals. Asking again, stopping or time passing voids earlier ones. */
export class Approvals {
  private current: { id: string; key: string; granted: boolean; at: number } | null = null;
  constructor(private now: () => number = Date.now, private newId: () => string = () => crypto.randomUUID()) {}

  request(b: Binding): string {
    const id = this.newId();
    this.current = { id, key: key(b), granted: false, at: this.now() };
    return id;
  }

  grant(id: string): boolean {
    if (!this.current || this.current.id !== id || this.expired()) return false;
    this.current.granted = true;
    return true;
  }

  /** Spend the approval. True only for the exact action and page state the user saw. */
  consume(id: string, b: Binding): boolean {
    const c = this.current;
    const valid = !!c && c.id === id && c.granted && !this.expired() && c.key === key(b);
    this.current = null;
    return valid;
  }

  revoke(): void { this.current = null; }

  private expired(): boolean { return !this.current || this.now() - this.current.at > LIFETIME_MS; }
}
