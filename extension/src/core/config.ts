/** The local FastAPI proxy. API keys live there, never in the extension. */
export const BACKEND = 'http://127.0.0.1:8787';

/** Hindi and Hinglish speech is off for now. While it is, everything said is taken as English, whatever language was saved. */
export const HINDI_SPEECH: boolean = false;

/**
 * Chrome's on-device recognition is off. In Chrome 159 it notices speech but never returns any words or an error,
 * and Google's recognition then goes silent too, so it must not even be tried first. While this is off, Google listens for "Hey Karta".
 */
export const LOCAL_WAKE: boolean = false;
