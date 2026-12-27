import { LOCAL_WAKE } from '../core/config';

/** Chrome's built-in speech recognition, including the kind that runs on this computer (about Chrome 139 and later). */

export interface RecognitionResults { length: number; [i: number]: { isFinal: boolean; [j: number]: { transcript: string } } }

export interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; processLocally?: boolean;
  /** Chrome before about version 135 ignores the track and opens the microphone itself. */
  start(track: MediaStreamTrack): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: RecognitionResults }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
interface LocalOptions { langs: string[]; processLocally: true }
interface RecognitionClass {
  new (): Recognition;
  available?(o: LocalOptions): Promise<Availability>;
  install?(o: LocalOptions): Promise<boolean>;
}

const scope = globalThis as unknown as {
  SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass;
};
export const recognitionClass = () => scope.SpeechRecognition ?? scope.webkitSpeechRecognition;

/** Only "Hey Karta" is listened for this way, so English is enough whatever the user speaks. */
export const LOCAL_LANG = 'en-US';
const LOCAL: LocalOptions = { langs: [LOCAL_LANG], processLocally: true };

export async function localAvailability(): Promise<Availability> {
  if (!LOCAL_WAKE) return 'unavailable';
  const C = recognitionClass();
  if (!C?.available || !C.install || !('processLocally' in C.prototype)) return 'unavailable';
  return C.available(LOCAL).catch(() => 'unavailable' as const);
}

/** Downloads Chrome's English speech pack, about 60 MB, once. */
export async function installLocal(): Promise<boolean> {
  const install = recognitionClass()?.install?.(LOCAL).catch(() => false) ?? Promise.resolve(false);
  return Promise.race([install, new Promise<boolean>((r) => setTimeout(() => r(false), 10 * 60_000))]);
}
