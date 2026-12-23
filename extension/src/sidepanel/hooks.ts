import { useCallback, useEffect, useRef, useState } from 'react';
import { IDLE, type PanelMessage, type Settings, type TaskState } from '../core/types';

/** Live task state from the service worker. */
export function useAgent() {
  const [state, setState] = useState<TaskState>(IDLE);
  const port = useRef<chrome.runtime.Port | null>(null);
  useEffect(() => {
    let closed = false;
    const connect = () => {
      const p = chrome.runtime.connect({ name: 'panel' });
      port.current = p;
      let first = true;
      p.onMessage.addListener((next: TaskState) => {
        // A restarted worker reports idle; keep showing how the last task ended.
        const restarted = first && next.status === 'idle';
        first = false;
        setState((old) => (!restarted || old.status === 'idle' ? next
          : old.status === 'running' || old.status === 'waiting' ? { ...old, status: 'failed', pending: null, summary: 'Chrome interrupted Karta. Nothing else will run. Please try again.' } : old));
      });
      p.onDisconnect.addListener(() => { if (!closed) setTimeout(connect, 300); });
    };
    connect();
    const beat = setInterval(() => { try { port.current?.postMessage({ type: 'ping' }); } catch { /* reconnecting */ } }, 20_000);
    return () => { closed = true; clearInterval(beat); port.current?.disconnect(); };
  }, []);
  const send = useCallback((m: PanelMessage) => { try { port.current?.postMessage(m); } catch { /* reconnecting */ } }, []);
  return { state, send };
}

/** A value kept in chrome.storage.local on this computer. */
export function useStored<T>(key: string, fallback: T): [T, (v: T) => void, boolean] {
  const [value, setValue] = useState(fallback);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void chrome.storage.local.get(key).then((r) => { if (r[key] !== undefined) setValue(r[key] as T); setReady(true); });
  }, [key]);
  const save = useCallback((v: T) => { setValue(v); void chrome.storage.local.set({ [key]: v }); }, [key]);
  return [value, save, ready];
}

export function speak(text: string, settings: Settings): void {
  if (!settings.speakReplies || !('speechSynthesis' in globalThis)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const hindi = /\p{Script=Devanagari}/u.test(text);
  u.lang = hindi ? 'hi-IN' : 'en-IN';
  const voices = speechSynthesis.getVoices();
  u.voice = voices.find((v) => v.lang === u.lang) ?? voices.find((v) => v.lang.startsWith(hindi ? 'hi' : 'en')) ?? null;
  speechSynthesis.speak(u);
}
