import { type Block, encodeWav, Endpointer, loudness, NoiseFloor, RATE, Resampler, tidy } from '../core/audio';

// Chrome has this outside workers too, but TypeScript does not list it. It needs no AudioContext, which Chrome can hold back until a click.
declare const MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<AudioData> };

/** How much of what was just said is kept, so a command that runs on from "Hey Karta" is not cut off. */
const KEEP_MS = 3000;
const BLOCK_MS = 50;

export interface Recording {
  /** A WAV file, or null if nobody spoke or it was cancelled. */
  done: Promise<ArrayBuffer | null>;
  /** The command has already started, so a pause now ends it. */
  begin(): void;
  begun(): boolean;
  finish(): void;
  cancel(): void;
}

interface Active { blocks: Block[]; end: Endpointer; settle(keep: boolean): void }

/** An open microphone. Sound stays in memory, and only the last few seconds unless a command is being recorded. */
export class Capture {
  private recent: Block[] = [];
  private active: Active | null = null;
  private floor = new NoiseFloor();
  private resampler = new Resampler();
  private reader: ReadableStreamDefaultReader<AudioData>;
  private closed = false;

  private constructor(private stream: MediaStream, private onLost: () => void) {
    this.reader = new MediaStreamTrackProcessor({ track: this.track }).readable.getReader();
    void this.pump();
  }

  static async open(onLost: () => void): Promise<Capture> {
    // "all" removes everything the speakers play, where Chrome can. Older versions read it as plain `true`.
    return new Capture(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: { ideal: 'all' }, noiseSuppression: true } }), onLost);
  }

  /** For Chrome's recognition. Left to open its own microphone, it hears the speakers too. */
  get track(): MediaStreamTrack { return this.stream.getAudioTracks()[0]!; }

  /** `lookBack` keeps what was just said. `catchUp` also listens to it, for a command that began before recording did. */
  record({ lookBack = false, catchUp = false, begun = false }): Recording {
    this.active?.settle(false);
    const active: Active = { blocks: lookBack ? this.recent : [], end: new Endpointer(begun), settle: () => {} };
    const missed = catchUp ? this.recent : [];
    this.recent = [];
    const done = new Promise<ArrayBuffer | null>((resolve) => {
      active.settle = (keep) => {
        if (this.active === active) this.active = null;
        resolve(keep && active.blocks.length ? encodeWav(tidy(active.blocks, BLOCK_MS)) : null);
      };
    });
    if (this.closed) active.settle(false); else this.active = active;
    for (const b of missed) this.add(b);
    return { done, begin: () => { active.end.begun = true; }, begun: () => active.end.begun, finish: () => active.settle(true), cancel: () => active.settle(false) };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.active?.settle(false);
    this.recent = [];
    void this.reader.cancel().catch(() => {});
    this.stream.getTracks().forEach((t) => t.stop());
  }

  private async pump(): Promise<void> {
    const size = (RATE * BLOCK_MS) / 1000;
    let block = new Float32Array(size), filled = 0;
    try {
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        const raw = new Float32Array(value.numberOfFrames);
        value.copyTo(raw, { planeIndex: 0, format: 'f32-planar' });
        const samples = this.resampler.push(raw, value.sampleRate);
        value.close();
        for (const s of samples) {
          block[filled++] = s;
          if (filled < size) continue;
          this.take(block);
          block = new Float32Array(size); filled = 0;
        }
      }
    } catch { /* The microphone went away. */ }
    if (!this.closed) { this.close(); this.onLost(); }
  }

  private take(block: Float32Array): void {
    const level = loudness(block);
    this.add({ samples: block, level, loud: this.floor.loud(level, BLOCK_MS) });
  }

  private add(block: Block): void {
    if (!this.active) {
      this.recent.push(block);
      if (this.recent.length > KEEP_MS / BLOCK_MS) this.recent.shift();
      return;
    }
    this.active.blocks.push(block);
    const next = this.active.end.push(block.loud, BLOCK_MS, block.level);
    if (next !== 'more') this.active.settle(next === 'end');
  }
}
