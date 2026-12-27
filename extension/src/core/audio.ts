/** Sound as plain numbers: resampling, WAV files, and telling when someone has finished speaking. */

export const RATE = 16_000;

export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

/** Brings microphone audio down to 16 kHz by averaging, keeping its place between chunks. */
export class Resampler {
  private sum = 0;
  private count = 0;
  private at = 0;

  push(input: Float32Array, rate: number): Float32Array<ArrayBuffer> {
    if (rate <= RATE) return new Float32Array(input);
    const out: number[] = [];
    for (const s of input) {
      this.sum += s; this.count++; this.at += RATE;
      if (this.at < rate) continue;
      this.at -= rate;
      out.push(this.sum / this.count);
      this.sum = this.count = 0;
    }
    return new Float32Array(out);
  }
}

/** A 16-bit mono WAV file. */
export function encodeWav(chunks: Float32Array[], rate = RATE): ArrayBuffer {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2), v = new DataView(buffer);
  const word = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  word(0, 'RIFF'); v.setUint32(4, 36 + length * 2, true); word(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); word(36, 'data'); v.setUint32(40, length * 2, true);
  let at = 44;
  for (const c of chunks) for (const s of c) { v.setInt16(at, Math.max(-1, Math.min(1, s)) * 0x7fff, true); at += 2; }
  return buffer;
}

/** One short stretch of sound. */
export interface Block { samples: Float32Array; loud: boolean; level: number }

const PAD_MS = 400;
const MOST_GAIN = 8;

/** Cuts the silence around speech and raises a quiet voice. Whisper makes up or repeats words when given silence. */
export function tidy(blocks: Block[], blockMs: number): Float32Array[] {
  const first = blocks.findIndex((b) => b.loud), last = blocks.findLastIndex((b) => b.loud);
  const pad = Math.ceil(PAD_MS / blockMs);
  const kept = (first < 0 ? blocks : blocks.slice(Math.max(0, first - pad), last + 1 + pad)).map((b) => b.samples);
  let peak = 0;
  for (const c of kept) for (const s of c) peak = Math.max(peak, Math.abs(s));
  const gain = first < 0 || !peak ? 1 : Math.min(MOST_GAIN, Math.max(1, 0.9 / peak));
  return gain === 1 ? kept : kept.map((c) => c.map((s) => s * gain));
}

const QUIETEST = 0.008;
const FLOOR_MS = 4000;
/** The most that can pass for background. Without a limit, someone who speaks the moment the microphone opens is taken for noise. */
const HIGHEST_FLOOR = 0.03;
const HIGHEST_FLOOR_AT_FIRST = 0.01;

/** Follows the background noise, so a fan or a video does not count as speech. */
export class NoiseFloor {
  private recent: { level: number; ms: number }[] = [];
  private total = 0;

  /** Takes one reading and says whether it is clearly louder than the background. */
  loud(level: number, ms: number): boolean {
    this.recent.push({ level, ms }); this.total += ms;
    while (this.total - this.recent[0]!.ms >= FLOOR_MS) this.total -= this.recent.shift()!.ms;
    const floor = this.recent.reduce((low, r) => Math.min(low, r.level), this.total < 1000 ? HIGHEST_FLOOR_AT_FIRST : HIGHEST_FLOOR);
    return level > Math.max(QUIETEST, floor * 2.5);
  }
}

/** `silenceMs`: people pause between a name and the message, so a shorter wait cuts commands in half. */
export const LIMITS = { startMs: 6000, silenceMs: 1200, maxMs: 30_000, speechMs: 200 };

/** Sound this short is a click or a bump, not someone carrying on. */
const BLIP_MS = 100;
/** Once someone has spoken, sound far quieter than their voice is the room. */
const ROOM = 0.12;

/** Decides when a spoken command is over. */
export class Endpointer {
  private total = 0;
  private quiet = 0;
  private speech = 0;
  private streak = 0;
  private peak = 0;
  private last = 0;

  /** `begun`: the command had already started when recording did. */
  constructor(public begun = false) {}

  push(loud: boolean, ms: number, level = 1): 'more' | 'end' | 'empty' {
    this.total += ms;
    // Two readings in a row, so one bang does not set the level of the voice.
    if (loud) this.peak = Math.max(this.peak, Math.min(level, this.last));
    this.last = level;
    const voice = loud && level >= this.peak * ROOM;
    this.streak = voice ? this.streak + ms : 0;
    if (voice) this.speech += ms;
    this.quiet = this.streak >= BLIP_MS ? 0 : this.quiet + ms;
    if (this.speech >= LIMITS.speechMs) this.begun = true;
    if (this.begun) return this.quiet >= LIMITS.silenceMs || this.total >= LIMITS.maxMs ? 'end' : 'more';
    return this.total >= LIMITS.startMs ? 'empty' : 'more';
  }
}
