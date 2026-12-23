/** Sørensen–Dice label matching. Mirrors Listing 1 of the report. */

export function words(text: string): string[] {
  return text.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean);
}

export function dice(query: string, label: string): number {
  const q = new Set(words(query));
  const e = new Set(words(label));
  if (!q.size || !e.size) return 0;
  let shared = 0;
  for (const w of q) if (e.has(w)) shared++;
  return (2 * shared) / (q.size + e.size);
}

/** Index of a clear winner, or null when the match is weak or tied. Never authorizes a click. */
export function choose(query: string, labels: string[], threshold = 0.7, gap = 0.15): number | null {
  if (!(threshold >= 0 && threshold <= 1 && gap >= 0 && gap <= 1)) {
    throw new RangeError('Threshold and gap must be in [0, 1]');
  }
  const ranked = labels.map((l, i) => ({ i, s: dice(query, l) })).sort((a, b) => b.s - a.s);
  if (!ranked.length) return null;
  const best = ranked[0]!;
  const second = ranked[1]?.s ?? 0;
  // The epsilon keeps 1.00 - 0.85 from failing on floating-point noise.
  if (best.s < threshold || best.s <= second || best.s - second < gap - 1e-9) return null;
  return best.i;
}

/** Plausible labels to offer when `choose` declines, best first. */
export function candidates(query: string, labels: string[], limit = 4): number[] {
  return labels
    .map((l, i) => ({ i, s: dice(query, l) }))
    .filter((c) => c.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((c) => c.i);
}

/** Drop punctuation that speech recognition adds and labels carry. */
export function clean(text: string): string {
  return text.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
