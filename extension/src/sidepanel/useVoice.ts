import { useCallback, useEffect, useRef, useState } from 'react';
import { BACKEND } from '../core/config';

/** Reads replies aloud in the backend's voice. Hindi and Hinglish stay as text, because that voice is English only. */
export function useVoice(enabled: boolean) {
  const [note, setNote] = useState('');
  const current = useRef<AbortController | null>(null);

  /** Stops the reply being spoken, and any still on its way. */
  const hush = useCallback(() => { current.current?.abort(); current.current = null; setNote(''); }, []);

  /** Resolves when the reply is over: true if it ran its course, false if it was cut short. */
  const say = useCallback(async (text: string): Promise<boolean> => {
    hush();
    const mine = new AbortController();
    current.current = mine;
    const problem = await play(text, mine.signal);
    if (mine.signal.aborted) return false;
    if (problem) setNote(problem);
    return true;
  }, [hush]);

  useEffect(() => { if (!enabled) hush(); }, [enabled, hush]);
  useEffect(() => hush, [hush]);
  return { say, hush, note };
}

/** Resolves once playback ends or is stopped, with a message for the user if it could not start. */
async function play(text: string, signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${BACKEND}/speak`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 2000) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  } catch { return 'This reply was not read aloud, because the Karta backend did not answer.'; }
  if (res.status === 204) return '';
  if (!res.ok) {
    const detail = await res.json().then((j) => (typeof j?.detail === 'string' ? j.detail : ''), () => '');
    return `This reply was not read aloud. ${detail}`.trim();
  }

  let url = '';
  try {
    url = URL.createObjectURL(await res.blob());
    const free = () => URL.revokeObjectURL(url);
    if (signal.aborted) { free(); return ''; }
    const audio = new Audio(url);
    const over = new Promise<void>((done) => {
      audio.onended = audio.onerror = () => { free(); done(); };
      signal.addEventListener('abort', () => { audio.pause(); free(); done(); }, { once: true });
    });
    await audio.play();
    await over;
    return '';
  } catch (e) {
    if (url) URL.revokeObjectURL(url);
    return (e as Error).name === 'NotAllowedError' ? 'Chrome blocked the sound. Click anywhere in this panel, and later replies will be read aloud.' : 'This reply could not be played.';
  }
}
