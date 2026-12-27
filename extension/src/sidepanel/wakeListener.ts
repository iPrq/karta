import { findWake } from '../core/wake';
import { installLocal, LOCAL_LANG, localAvailability, recognitionClass, type Recognition } from './recognition';

/** `local` and `google` say who is listening for "Hey Karta". */
export type WakeMode = 'off' | 'preparing' | 'local' | 'google' | 'failed';

const HEALTHY_MS = 8000;
/** Chrome's recognition can go quiet without ending, so it is renewed now and then. */
const RENEW_MS = 4 * 60_000;
const GIVE_UP_AFTER = 5;

/** Waits for "Hey Karta" with Chrome's speech recognition: on this computer if Chrome can, otherwise through Google. */
export class WakeListener {
  private session: Recognition | null = null;
  private running = false;
  private paused = false;
  private local = false;
  private localBroken = false;
  private failures = 0;
  private restart = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  /** `heard` gets the words after "Hey Karta" so far, and whether Chrome has finished with them. */
  constructor(private track: MediaStreamTrack, private onlineLang: string, private on: { mode(m: WakeMode): void; heard(rest: string, final: boolean): void }) {}

  async start(): Promise<void> {
    this.running = true;
    if (!recognitionClass()) { this.on.mode('failed'); return; }
    this.on.mode('preparing');
    await this.tryLocal();
    this.listen();
  }

  /** Chrome may want a click before it downloads the speech pack, so this is tried again when the mic is pressed. */
  async tryLocal(): Promise<void> {
    if (this.local || this.localBroken) return;
    const state = await localAvailability();
    this.local = state === 'available' || (state !== 'unavailable' && (await installLocal()));
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.retry);
    this.session?.abort();
    this.on.mode('off');
  }

  /** Frees Chrome's recognition for something else. */
  async pause(): Promise<void> {
    this.paused = true;
    clearTimeout(this.retry);
    const s = this.session;
    if (!s) return;
    await new Promise<void>((done) => {
      const end = s.onend;
      s.onend = () => { end?.(); done(); };
      s.abort();
      setTimeout(done, 500);
    });
  }

  /** Listens afresh, so nothing said before now counts. */
  resume(): void {
    this.paused = false;
    if (this.session) { this.restart = true; this.session.abort(); } else this.listen();
  }

  private listen(): void {
    clearTimeout(this.retry);
    const Class = recognitionClass();
    if (!Class || !this.running || this.paused || this.session) return;
    const r = new Class();
    const local = this.local;
    r.lang = local ? LOCAL_LANG : this.onlineLang;
    r.continuous = true;
    r.interimResults = true;
    if (local) r.processLocally = true; // No phrase boosting: it can make Chrome write "karta" over and over.

    let failed = false;
    const began = Date.now();
    const healthy = () => { this.failures = 0; if (this.running) this.on.mode(local ? 'local' : 'google'); };
    const steady = setTimeout(healthy, HEALTHY_MS);
    const renew = setTimeout(() => r.abort(), RENEW_MS);
    r.onresult = (e) => {
      healthy();
      if (!this.running || this.paused || this.session !== r) return;
      // Chrome may split one sentence into several results, so the current one and the one before are read together.
      let text = '', final = true;
      for (let i = Math.max(0, e.resultIndex - 1); i < e.results.length; i++) {
        text += ` ${e.results[i]![0]!.transcript}`;
        final = e.results[i]!.isFinal;
      }
      const rest = findWake(text, false, true);
      if (rest !== null) this.on.heard(rest, final);
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      failed = true;
      if (!local) return;
      if (e.error === 'service-not-allowed' || e.error === 'language-not-supported') { this.local = false; this.localBroken = true; }
    };
    r.onend = () => {
      clearTimeout(steady); clearTimeout(renew);
      if (this.session !== r) return;
      this.session = null;
      if (!this.running || this.paused) return;
      // Ending at once, again and again, is a fault even when Chrome reports none.
      failed ||= !this.restart && Date.now() - began < 500;
      if (failed && ++this.failures >= GIVE_UP_AFTER) this.on.mode('failed');
      // After a command, nothing should be missed, so there is no pause.
      if (this.restart && !failed) { this.restart = false; this.listen(); return; }
      this.restart = false;
      this.retry = setTimeout(() => this.listen(), failed ? Math.min(30_000, 250 * 2 ** this.failures) : 150);
    };
    this.session = r;
    try { r.start(this.track); } catch { failed = true; r.onend(); return; }
    if (!this.failures) this.on.mode(local ? 'local' : 'google');
  }
}
