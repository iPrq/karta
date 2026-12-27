import { useCallback, useEffect, useRef, useState } from 'react';
import { LIMITS } from '../core/audio';
import { BACKEND } from '../core/config';
import { parseLocal } from '../core/localCommands';
import type { Settings } from '../core/types';
import { findWake } from '../core/wake';
import { Capture, type Recording } from './capture';
import { recognitionClass } from './recognition';
import { WakeListener, type WakeMode } from './wakeListener';

export type SpeechStatus = 'idle' | 'listening' | 'transcribing';
export type MicAccess = 'unknown' | 'granted' | 'prompt' | 'denied';
/** `elsewhere`: another window's panel is the one listening. */
export type Waiting = WakeMode | 'elsewhere';
const MAX_MS = 30_000;
const AGAIN = 'I didn’t catch that. Say “Hey Karta” and your command again.';

/** Voice is not working, so the user needs the text box. */
class Broken extends Error {}

async function backendHasSpeech(): Promise<boolean> {
  try {
    const r = await fetch(`${BACKEND}/health`, { signal: AbortSignal.timeout(900) });
    return r.ok && (await r.json()).speech === true;
  } catch { return false; }
}

async function transcribe(audio: ArrayBuffer, language: string, woke: boolean): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([audio], { type: 'audio/wav' }), 'command.wav');
  form.append('language', language);
  if (woke) form.append('hints', 'Hey Karta');
  let detail = '';
  try {
    const r = await fetch(`${BACKEND}/transcribe`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
    const body = await r.json();
    if (r.ok) return String(body.text ?? '').trim();
    if (typeof body.detail === 'string') detail = body.detail;
  } catch { /* Explained below. */ }
  throw new Broken(`Speech could not be turned into text. ${detail || 'Try again, or type your command.'}`);
}

/**
 * Listens for "Hey Karta" while the panel is open, then for a command. The mic button skips the "Hey Karta",
 * and so does `follow`, which listens for what comes next once Karta has finished or asked something.
 * Commands are written down by the backend's Whisper when it is running, otherwise by Chrome's own recognition.
 */
export function useSpeech(settings: Settings, ready: boolean, hush: () => void, onCommand: (text: string) => void) {
  const [status, setStatus] = useState<SpeechStatus>('idle');
  const [waiting, setWaiting] = useState<Waiting>('off');
  const [mic, setMic] = useState<MicAccess>('unknown');
  const [error, setError] = useState('');
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const capture = useRef<Capture | null>(null);
  const wake = useRef<WakeListener | null>(null);
  const recording = useRef<Recording | null>(null);
  const finish = useRef<(() => void) | null>(null);
  const busy = useRef(false);
  const cancelled = useRef(false);
  const following = useRef(false);
  const alive = useRef(true);
  const onWakeWords = useRef<((rest: string, final: boolean) => void) | null>(null);
  const latest = useRef({ settings, onCommand, waiting });
  latest.current = { settings, onCommand, waiting };

  const fail = useCallback((e: unknown) => {
    const name = (e as Error)?.name;
    setBroken(true);
    setError(e instanceof Broken ? e.message
      : name === 'NotFoundError' ? 'No microphone was found. Connect one, or type your command.'
      : 'The microphone could not start. Check that no other app is using it, or type your command.');
  }, []);

  const run = useCallback((text: string) => { setBroken(false); setError(''); latest.current.onCommand(text); }, []);

  /** One command, from the first word to the last. */
  const listen = useCallback(async (woke: boolean, already = '', follow = false) => {
    if (busy.current) return;
    busy.current = true;
    following.current = follow;
    cancelled.current = false;
    setError(''); setStatus('listening');
    if (!follow) hush(); // Or the microphone hears Karta. Before a follow-up it has already finished.
    let own: Capture | null = null;
    try {
      if (!capture.current) own = await Capture.open(() => {});
      const source = capture.current ?? own!;
      const record = (how: Parameters<Capture['record']>[0]) => {
        const r = source.record(how);
        recording.current = r;
        // Turning off a microphone Karta opened, before saying anything, is not a command.
        finish.current = () => (follow && !r.begun() ? r.cancel() : r.finish());
        return r;
      };
      // Recording starts before the backend is checked, so no words are lost.
      let rec = record({ lookBack: woke, begun: !!already });
      let words = already;
      let settled: (text: string) => void = () => {};
      const wholeSentence = new Promise<string>((r) => { settled = r; });
      onWakeWords.current = (rest, final) => {
        words = rest;
        if (rest) recording.current?.begin();
        if (final) settled(rest);
      };

      if (!(await backendHasSpeech())) {
        if (cancelled.current) return;
        rec.cancel();
        // Local listening is English only, so it cannot be trusted with a Hindi command.
        const usable = woke && !(latest.current.waiting === 'local' && latest.current.settings.language === 'hi');
        let text = '';
        if (usable && words) {
          finish.current = () => settled(words);
          text = await Promise.race([wholeSentence, new Promise<string>((r) => setTimeout(() => r(words), 8000))]);
        }
        if (!text && !cancelled.current) {
          await wake.current?.pause();
          text = await recognise(source.track, latest.current.settings.language, (stop) => { finish.current = stop; }, follow);
        }
        if (cancelled.current) return;
        text = findWake(text, true) ?? text;
        if (text) run(text); else if (!follow) setError('Nothing was heard. Try again.');
        return;
      }

      for (let turn = 0; turn < 2; turn++) {
        const audio = await rec.done;
        finish.current = null;
        if (cancelled.current) return;
        if (!audio) { if (turn || !(woke || follow)) setError('Nothing was heard. Try again.'); return; }
        setStatus('transcribing');
        const written = await transcribe(audio, latest.current.settings.language, woke && !turn);
        if (cancelled.current) return;
        const rest = findWake(written, !woke || turn > 0);
        // Whisper has to agree that "Hey Karta" was said, or a stray sound could become a command.
        if (woke && !turn && rest === null) { setError(AGAIN); return; }
        const text = rest ?? written;
        if (text) { run(text); return; }
        if (rest === null || turn) { if (turn || !follow) setError('Nothing was heard. Try again.'); return; }
        // Only "Hey Karta" so far. The command comes next.
        setStatus('listening');
        rec = record({ catchUp: true });
      }
    } catch (e) { if (alive.current && !cancelled.current) fail(e); }
    finally {
      own?.close();
      recording.current = null; finish.current = null; onWakeWords.current = null;
      busy.current = following.current = false;
      wake.current?.resume();
      setStatus('idle');
    }
  }, [hush, fail, run]);

  const onWake = useRef<(rest: string, final: boolean) => void>(() => {});
  onWake.current = (rest, final) => {
    // "Stop" must not wait for Whisper, so Chrome's own reading of it is enough.
    if (final && parseLocal(rest)?.kind === 'stop') {
      cancelled.current = true;
      recording.current?.cancel(); finish.current?.();
      if (!busy.current) wake.current?.resume();
      run(rest);
    } else if (busy.current) onWakeWords.current?.(rest, final);
    else void listen(true, rest);
  };

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; cancelled.current = true; recording.current?.cancel(); finish.current?.(); };
  }, []);

  useEffect(() => {
    let status: PermissionStatus | null = null;
    const read = () => { if (status) setMic(status.state); };
    void navigator.permissions.query({ name: 'microphone' as PermissionName }).then((s) => { status = s; read(); s.addEventListener('change', read); }, () => setMic('prompt'));
    return () => status?.removeEventListener('change', read);
  }, []);

  // Another microphone may work where the last one did not.
  useEffect(() => {
    const changed = () => { if (!capture.current) setAttempt((n) => n + 1); };
    navigator.mediaDevices?.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', changed);
  }, []);

  const online = settings.language === 'hi' ? 'hi-IN' : 'en-IN';
  useEffect(() => {
    if (!ready || !settings.wakeWord || mic !== 'granted') return;
    const over = new AbortController();
    setWaiting('elsewhere');
    // Only one panel may listen, or two windows would both carry out a command.
    void navigator.locks.request('karta-mic', { signal: over.signal }, async () => {
      let ear: WakeListener | null = null, source: Capture | null = null;
      try {
        source = await Capture.open(() => { capture.current = null; over.abort(); setWaiting('off'); fail(new Broken('The microphone was disconnected. Connect one, or type your command.')); });
        if (!over.signal.aborted) {
          capture.current = source;
          ear = wake.current = new WakeListener(source.track, online, { mode: setWaiting, heard: (rest, final) => onWake.current(rest, final) });
          void ear.start();
          await new Promise<void>((done) => over.signal.addEventListener('abort', () => done(), { once: true }));
        }
      } catch (e) { if (!over.signal.aborted) { setWaiting('off'); fail(e); } }
      ear?.stop(); source?.close();
      if (wake.current === ear) wake.current = null;
      if (capture.current === source) capture.current = null;
    }).catch(() => { /* Closed while waiting its turn. */ });
    return () => { over.abort(); setWaiting('off'); };
  }, [ready, settings.wakeWord, mic, online, attempt, fail]);

  /** Opens the microphone for what comes next. Only where it is already on, so never with "Hey Karta" turned off. */
  const follow = useCallback(() => { if (capture.current) void listen(false, '', true); }, [listen]);
  /** Drops a follow-up nobody needs any more. */
  const unfollow = useCallback(() => {
    if (!following.current) return;
    cancelled.current = true;
    recording.current?.cancel(); finish.current?.();
  }, []);

  /** The mic button and its shortcut. */
  const toggle = useCallback(async () => {
    if (busy.current) { finish.current?.(); return; }
    if (mic !== 'granted') { await chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }); return; }
    if (latest.current.waiting === 'google') void wake.current?.tryLocal();
    await listen(false);
  }, [mic, listen]);

  return { status, waiting, mic, error, toggle, follow, unfollow, clearError: () => setError(''), broken: broken || waiting === 'failed' || mic === 'prompt' || mic === 'denied' };
}

/** One sentence through Chrome's recognition, which usually sends it to Google. `brief` gives up early if nobody speaks. */
function recognise(track: MediaStreamTrack, language: Settings['language'], onStop: (stop: () => void) => void, brief: boolean): Promise<string> {
  const Class = recognitionClass();
  if (!Class) throw new Broken('Speech recognition is not available here. Type your command instead.');
  return new Promise((resolve, reject) => {
    const r = new Class();
    r.lang = language === 'hi' ? 'hi-IN' : 'en-IN';
    r.interimResults = true;
    r.continuous = false;
    let text = '', problem = '';
    const timer = setTimeout(() => r.stop(), MAX_MS);
    const silent = brief ? setTimeout(() => { if (!text) r.stop(); }, LIMITS.startMs) : undefined;
    r.onresult = (e) => { text = Array.from(e.results, (x) => x[0]!.transcript).join(' ').trim(); };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      problem = e.error === 'network' ? 'Chrome speech recognition needs internet. Type your command instead.' : 'Speech recognition stopped. Try again, or type your command.';
    };
    r.onend = () => { clearTimeout(timer); clearTimeout(silent); if (problem) reject(new Broken(problem)); else resolve(text); };
    onStop(() => r.stop());
    r.start(track);
  });
}
