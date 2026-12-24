import { useCallback, useEffect, useRef, useState } from 'react';
import { BACKEND } from '../core/config';
import type { Settings } from '../core/types';

export type SpeechStatus = 'idle' | 'listening' | 'transcribing';
const MAX_MS = 30_000;

interface Recognition { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void; onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null }

async function backendHasSpeech(): Promise<boolean> {
  try {
    const r = await fetch(`${BACKEND}/health`, { signal: AbortSignal.timeout(900) });
    return r.ok && (await r.json()).speech === true;
  } catch { return false; }
}

/** Push-to-talk. Uses the backend's Whisper when it is running, otherwise Chrome's own recognition. */
export function useSpeech(settings: Settings, hush: () => void, onText: (text: string, final: boolean) => void) {
  const [status, setStatus] = useState<SpeechStatus>('idle');
  const [error, setError] = useState('');
  const stopRef = useRef<(() => void) | null>(null);
  const starting = useRef(false);
  const latest = useRef({ settings, onText });
  latest.current = { settings, onText };

  const start = useCallback(async () => {
    if (starting.current || stopRef.current) return;
    starting.current = true;
    setError('');
    hush(); // Or the microphone hears Karta.
    try {
      const mic = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (mic.state !== 'granted') {
        await chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
        setError('Allow the microphone in the tab that opened, then press the mic again.');
        return;
      }
      if (await backendHasSpeech()) await record(); else recognise();
    } catch (e) {
      setStatus('idle');
      setError((e as Error).name === 'NotFoundError' ? 'No microphone was found. Connect one, or type your command.' : 'The microphone could not start. Check that no other app is using it, or type your command.');
    } finally { starting.current = false; }
  }, [hush]);

  async function record() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const timer = setTimeout(() => stopRef.current?.(), MAX_MS);
    rec.onstop = async () => {
      clearTimeout(timer);
      stream.getTracks().forEach((t) => t.stop());
      setStatus('transcribing');
      try {
        const form = new FormData();
        form.append('file', new Blob(parts, { type: 'audio/webm' }), 'command.webm');
        form.append('language', latest.current.settings.language);
        const r = await fetch(`${BACKEND}/transcribe`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error();
        const text = String((await r.json()).text ?? '').trim();
        if (text) latest.current.onText(text, true); else setError('Nothing was heard. Press the mic and try again.');
      } catch { setError('Speech could not be turned into text. Try again, or type your command.'); }
      setStatus('idle');
    };
    stopRef.current = () => { stopRef.current = null; if (rec.state !== 'inactive') rec.stop(); };
    rec.start();
    setStatus('listening');
  }

  function recognise() {
    const Ctor = (globalThis as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
    if (!Ctor) { setError('Speech recognition is not available here. Type your command instead.'); return; }
    const r = new Ctor();
    r.lang = latest.current.settings.language === 'hi' ? 'hi-IN' : 'en-IN';
    r.interimResults = true;
    r.continuous = false;
    let heard = '', failed = false;
    const timer = setTimeout(() => r.stop(), MAX_MS);
    r.onresult = (e) => {
      heard = Array.from(e.results as ArrayLike<ArrayLike<{ transcript: string }>>).map((x) => x[0]!.transcript).join(' ').trim();
      latest.current.onText(heard, false);
    };
    r.onerror = (e) => {
      failed = true;
      if (e.error !== 'aborted') setError(e.error === 'no-speech' ? 'Nothing was heard. Press the mic and try again.' : e.error === 'network' ? 'Chrome speech recognition needs internet. Type your command instead.' : 'Speech recognition stopped. Try again, or type your command.');
    };
    r.onend = () => { clearTimeout(timer); stopRef.current = null; setStatus('idle'); if (heard && !failed) latest.current.onText(heard, true); };
    stopRef.current = () => r.stop();
    r.start();
    setStatus('listening');
  }

  const stop = useCallback(() => stopRef.current?.(), []);
  useEffect(() => () => stopRef.current?.(), []);
  return { status, error, start, stop, clearError: () => setError('') };
}
