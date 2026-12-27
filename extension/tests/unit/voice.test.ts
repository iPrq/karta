import { describe, expect, it } from 'vitest';
import { encodeWav, Endpointer, loudness, NoiseFloor, Resampler, tidy } from '../../src/core/audio';
import { findWake, parseDecision } from '../../src/core/wake';

describe('findWake', () => {
  it.each([
    ['Hey Karta, scroll down.', 'scroll down.'], ['hey carta scroll down', 'scroll down'], ['Okay Kartha! ruko', 'ruko'], ['so yeah hey karta pause', 'pause'],
    ['हे कर्ता नीचे स्क्रॉल करो', 'नीचे स्क्रॉल करो'], ['हे करता, रुको', 'रुको'], ['hey karta hey karta play', 'play'], ['Hey Karta.', ''],
    ['hey karta karta karta karta karta', ''], ['Hey Karta, Karta, Karta, scroll down', 'scroll down'], ['karta karta hey karta karta play', 'play'], ['hey karta scroll down karta karta karta', 'scroll down karta'],
    ['हे कर्ता कर्ता कर्ता रुको', 'रुको'], ['hey karta Carter ko bolo main late hoon', 'Carter ko bolo main late hoon'],
  ])('%s', (said, rest) => expect(findWake(said)).toBe(rest));
  it.each(['karta scroll down', 'they carter', 'hey kartarpur is far', 'वह काम करता है', 'hey there', ''])('not in: %s', (said) => expect(findWake(said)).toBeNull());
  it.each([
    ['hey cart a scroll down', 'scroll down'], ['hey car to scroll down', 'scroll down'], ['Hey card', ''], ['hey cutter pause', 'pause'], ['hi quarter play', 'play'], ['hey kata', ''], ['hey karta pause', 'pause'], ['हे काटा रुको', 'रुको'],
  ])('sounds like it: %s', (said, rest) => expect(findWake(said, false, true)).toBe(rest));
  it.each(['hey car', 'hey Carlos come here', 'okay cut a slice', 'they card a lot', 'my cart is full', 'hey there'])('does not sound like it: %s', (said) => expect(findWake(said, false, true)).toBeNull());
  it('takes sound-alikes only as a first guess', () => expect(findWake('hey cart a scroll down')).toBeNull());
  it('can insist on the start', () => {
    expect(findWake('tell Rahul hey karta works', true)).toBeNull();
    expect(findWake('Hey Karta play', true)).toBe('play');
  });
});

it('parses a plain yes or no only', () => {
  for (const y of ['Yes.', 'haan', 'हाँ', 'Go ahead!']) expect(parseDecision(y), y).toBe('yes');
  for (const n of ['No', 'nahi', 'नहीं।', "don't send it"]) expect(parseDecision(n), n).toBe('no');
  for (const x of ['yes and delete it', 'scroll down', 'stop']) expect(parseDecision(x), x).toBeNull();
});

describe('Endpointer', () => {
  const run = (e: Endpointer, ...parts: [boolean, number][]) => {
    let t = 0;
    for (const [loud, ms] of parts) for (let i = 0; i < ms; i += 50) { t += 50; const r = e.push(loud, 50); if (r !== 'more') return [r, t]; }
    return ['more', t];
  };
  it('ends after the silence that follows speech', () => expect(run(new Endpointer(), [false, 1000], [true, 1000], [false, 3000])).toEqual(['end', 3200]));
  it('rides over short pauses', () => expect(run(new Endpointer(), [true, 500], [false, 1000], [true, 500], [false, 2000])).toEqual(['end', 3200]));
  it('gives up when nobody speaks', () => expect(run(new Endpointer(), [false, 9000])).toEqual(['empty', 6000]));
  it('ignores a click', () => expect(run(new Endpointer(), [true, 50], [false, 9000])).toEqual(['empty', 6000]));
  it('ends soon when the command was already said', () => expect(run(new Endpointer(true), [false, 9000])).toEqual(['end', 1200]));
  it('ends although a noisy room is never quite silent', () => {
    const e = new Endpointer(); let t = 0, r = 'more';
    for (; t < 1000; t += 50) e.push(true, 50, 0.1);
    for (; r === 'more' && t < 9000; t += 50) r = e.push(true, 50, 0.01);
    expect([r, t]).toEqual(['end', 2200]);
    const clicks = new Endpointer(); t = 0; r = 'more';
    for (; t < 1000; t += 50) clicks.push(true, 50);
    for (; r === 'more' && t < 9000; t += 50) r = clicks.push(t % 300 === 0, 50);
    expect([r, t]).toEqual(['end', 2200]);
  });
  it('has a limit', () => expect(run(new Endpointer(), [true, 60_000])).toEqual(['end', 30_000]));
});

it('NoiseFloor ignores a steady hum but not speech over it', () => {
  const f = new NoiseFloor();
  for (let i = 0; i < 40; i++) expect(f.loud(0.02, 50)).toBe(false);
  expect(f.loud(0.1, 50)).toBe(true);
});

it('NoiseFloor hears someone who speaks the moment the microphone opens', () => {
  const f = new NoiseFloor();
  for (let i = 0; i < 100; i++) expect(f.loud(0.1, 50)).toBe(true);
});

it('resamples 48 kHz to 16 kHz across uneven chunks', () => {
  const r = new Resampler(); let n = 0;
  for (let i = 0; i < 100; i++) { const out = r.push(new Float32Array(441).fill(0.5), 44_100); n += out.length; expect(out.every((s) => s === 0.5)).toBe(true); }
  expect(n).toBe(16_000);
  expect([...new Resampler().push(new Float32Array([0, 0.5, 1, 1, 1, 1]), 48_000)]).toEqual([0.5, 1]);
});

it('tidy trims silence, keeps pauses, and raises a quiet voice', () => {
  const b = (loud: boolean, n: number) => Array.from({ length: n }, () => ({ samples: new Float32Array(1).fill(loud ? 0.25 : 0), loud, level: loud ? 0.25 : 0 }));
  const out = tidy([...b(false, 40), ...b(true, 4), ...b(false, 15), ...b(true, 4), ...b(false, 24)], 50);
  expect(out.length).toBe(8 + 4 + 15 + 4 + 8);
  expect(out[8]![0]).toBeCloseTo(0.9);
  expect(tidy(b(false, 5), 50).length).toBe(5);
  expect(tidy([{ samples: new Float32Array([0.01]), loud: true, level: 0.01 }], 50)[0]![0]).toBeCloseTo(0.08);
});

it('writes a WAV header and clips', () => {
  const v = new DataView(encodeWav([new Float32Array([2]), new Float32Array([-2, 0])]));
  expect(v.byteLength).toBe(50); expect(v.getUint32(24, true)).toBe(16_000); expect(v.getUint32(40, true)).toBe(6);
  expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)]).toEqual([32767, -32767, 0]);
  expect(loudness(new Float32Array([0.5, -0.5]))).toBe(0.5);
});
