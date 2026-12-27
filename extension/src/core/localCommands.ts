import type { Action, MessageApp } from './types';

/**
 * Everyday commands Karta understands without an AI model. Cheaper, faster,
 * and they keep working when the planner is offline.
 */
export type LocalCommand =
  | { kind: 'stop' }
  | { kind: 'action'; action: Action }
  | { kind: 'click'; label: string }
  | { kind: 'type'; text: string; label: string }
  | { kind: 'select'; option: string; label: string }
  | { kind: 'search'; query: string }
  | { kind: 'send' };

const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com/', gmail: 'https://mail.google.com/', google: 'https://www.google.com/',
  whatsapp: 'https://web.whatsapp.com/', 'whatsapp web': 'https://web.whatsapp.com/', telegram: 'https://web.telegram.org/',
  wikipedia: 'https://www.wikipedia.org/', github: 'https://github.com/', nptel: 'https://nptel.ac.in/',
  vtu: 'https://vtu.ac.in/', 'vtu results': 'https://results.vtu.ac.in/', 'vtu results page': 'https://results.vtu.ac.in/',
};

const act = (action: Action): LocalCommand => ({ kind: 'action', action });

function site(name: string): string | null {
  const n = name.trim().toLowerCase().replace(/^(the|my)\s+/, '').replace(/\s+(website|site|page)$/, '');
  if (SITES[n]) return SITES[n];
  if (SITES[name.trim().toLowerCase()]) return SITES[name.trim().toLowerCase()]!;
  if (/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(n)) {
    const url = /^https?:/i.test(n) ? n : `https://${n}`;
    return URL.canParse(url) ? new URL(url).href : null;
  }
  return null;
}

const app = (s?: string): MessageApp => {
  const a = (s ?? '').toLowerCase();
  return /mail|मेल/.test(a) ? 'gmail' : /telegram|टेलीग्राम/.test(a) ? 'telegram' : 'whatsapp';
};

export function parseLocal(input: string): LocalCommand | null {
  const t = input.normalize('NFC').trim()
    .replace(/[.!?।]+$/u, '').replace(/^(?:(?:hey|ok|okay)\s+)?(?:karta|कर्ता)[\s,]+/iu, '').replace(/^please\s+/i, '')
    // A pause after the first word is written as a full stop or comma.
    .replace(/^(whatsapp|email|mail|telegram|message|text|tell|open|click|search|type|select|scroll)[.,]\s+/i, '$1 ')
    .replace(/\s+/g, ' ').trim();
  let m: RegExpMatchArray | null;

  if (/^(stop|cancel|stop it|abort|ruko|ruk jao|roko|रुको|रुक जाओ|रोको|रद्द करो)$/iu.test(t)) return { kind: 'stop' };

  // Scrolling
  if (/^(scroll|go|page)( to( the)?)? (top|start)$|^sabse upar$|^सबसे ऊपर$/iu.test(t)) return act({ action: 'scroll', direction: 'top' });
  if (/^(scroll|go|page)( to( the)?)? (bottom|end)$|^sabse neeche$|^सबसे नीचे$/iu.test(t)) return act({ action: 'scroll', direction: 'bottom' });
  if (/^(scroll|page|go) down$|^(neeche|niche)( scroll)?( karo| jao)?$|^scroll (neeche|niche)( karo)?$|^नीचे( स्क्रॉल)?( करो| जाओ)?$/iu.test(t)) return act({ action: 'scroll', direction: 'down' });
  if (/^(scroll|page|go) up$|^(upar|oopar)( scroll)?( karo| jao)?$|^scroll upar( karo)?$|^ऊपर( स्क्रॉल)?( करो| जाओ)?$/iu.test(t)) return act({ action: 'scroll', direction: 'up' });

  // Media
  const video = '(?: (?:the )?(?:video|lecture|song|music|it|वीडियो))?';
  if (new RegExp(`^(pause|stop)${video}$|^video (roko|pause karo|band karo)$|^pause karo$|^वीडियो (रोको|बंद करो)$`, 'iu').test(t)) return act({ action: 'media', command: 'pause' });
  if (/^(play|resume)( (the )?(video|it))?$|^(video )?(chalao|play karo)$|^(वीडियो )?चलाओ$/iu.test(t)) return act({ action: 'media', command: 'play' });
  if (/^mute( (the )?video| it| karo)?$|^म्यूट( करो)?$/iu.test(t)) return act({ action: 'media', command: 'mute' });
  if (/^unmute( (the )?video| it| karo)?$/iu.test(t)) return act({ action: 'media', command: 'unmute' });
  if ((m = t.match(/^(?:skip|forward|go forward|fast forward|jump)(?: ahead| forward)?(?: by)? (\d+)\s*(seconds?|secs?|minutes?|mins?|s)?$/i)) ||
      (m = t.match(/^(\d+)\s*(second|sec|minute|min|सेकंड|मिनट)s? (?:aage|आगे)(?: karo| करो)?$/iu))) {
    return act({ action: 'media', command: 'seek_by', value: +m[1]! * (/^m|^मि/i.test(m[2] ?? '') ? 60 : 1) });
  }
  if ((m = t.match(/^(?:go back|back|rewind|skip back)(?: by)? (\d+)\s*(seconds?|secs?|minutes?|mins?|s)?$/i)) ||
      (m = t.match(/^(\d+)\s*(second|sec|minute|min|सेकंड|मिनट)s? (?:peeche|piche|पीछे)(?: karo| करो)?$/iu))) {
    return act({ action: 'media', command: 'seek_by', value: -m[1]! * (/^m|^मि/i.test(m[2] ?? '') ? 60 : 1) });
  }
  if ((m = t.match(/^(?:go|skip|seek|jump) to (?:(\d+):)?(\d{1,2}):(\d{2})$/i))) {
    return act({ action: 'media', command: 'seek_to', value: +(m[1] ?? 0) * 3600 + +m[2]! * 60 + +m[3]! });
  }
  if ((m = t.match(/^(?:play at|set speed to|speed) (\d+(?:\.\d+)?)\s*(?:x|times)?(?: speed)?$/i))) return act({ action: 'media', command: 'speed', value: +m[1]! });
  if ((m = t.match(/^(?:set )?volume(?: to)? (\d{1,3})\s*(?:%|percent)?$/i))) return act({ action: 'media', command: 'volume', value: Math.min(100, +m[1]!) });
  if (/^(volume up|increase (the )?volume|louder|(volume|awaz|awaaz) (badhao|badha do)|आवाज\u093c? बढ़ाओ)$/iu.test(t)) return act({ action: 'media', command: 'volume_by', value: 15 });
  if (/^(volume down|(decrease|lower|reduce) (the )?volume|quieter|(volume|awaz|awaaz) (kam karo|ghatao)|आवाज\u093c? कम करो)$/iu.test(t)) return act({ action: 'media', command: 'volume_by', value: -15 });

  // Forms
  if (/^(fill|complete)( in| out)? (this|the|my)?\s*(\w+ )?form( with my (details|profile|information))?$|^(ye |yeh |is )?form (bharo|bhar do|fill karo)$|^(यह |ये )?फ\u093c?ॉर्म (भरो|भर दो)$/iu.test(t)) return act({ action: 'fill_form' });

  // Sending the open draft. This only finds the button; the safety gate still asks.
  if (/^(send|send it|send (the|this) (message|mail|email)|bhejo|bhej do|isse bhejo|भेजो|भेज दो|इसे भेजो)$/iu.test(t)) return { kind: 'send' };

  // Messages
  if ((m = t.match(/^(.{1,40}?) (?:ko|को) (?:(whatsapp|gmail|email|mail|telegram|व्हाट्सएप|ईमेल|टेलीग्राम) (?:par|pe|पर) )?(?:bolo|bol do|batao|bata do|kaho|likho|message karo|बोलो|बोल दो|बताओ|बता दो|कहो|लिखो)(?: ki| कि)?[,:]? (.+)$/iu))) {
    return act({ action: 'draft_message', to: m[1]!.trim(), text: m[3]!.trim(), app: app(m[2]) });
  }
  if ((m = t.match(/^(whatsapp|email|mail|telegram|message|text|tell) ([\p{L}\p{M}]+(?: (?!I\b)[A-Z][\p{L}\p{M}]*)?)(?:[,.:]| that| saying)? (.+)$/u)) ||
      (m = t.match(/^(whatsapp|email|mail|telegram|message|text|tell) ([\p{L}\p{M}]+)(?:[,.:]| that| saying)? (.+)$/iu))) {
    return act({ action: 'draft_message', to: m[2]!.trim(), text: m[3]!.replace(/^(that|saying) /i, '').trim(), app: app(m[1]) });
  }

  // Tabs before sites: "go to my Gmail tab"
  if ((m = t.match(/^(?:go|switch|change)(?: back)? to (?:the |my )?(.+?) tab$/i)) || (m = t.match(/^(.+?) (?:tab|टैब) (?:kholo|par jao|pe jao|खोलो|पर जाओ)$/iu))) {
    return act({ action: 'switch_tab', tab: m[1]!.trim() });
  }

  // Typing and choosing
  if ((m = t.match(/^(?:type|write|enter) (.+) (?:in|into|in the|into the) (.+?)(?: field| box)?$/i))) return { kind: 'type', text: m[1]!.trim(), label: m[2]!.replace(/^the /i, '').trim() };
  if ((m = t.match(/^(?:select|choose|pick) (.+) (?:as|for|in|from) (?:the )?(.+)$/i))) return { kind: 'select', option: m[1]!.trim(), label: m[2]!.trim() };

  // Clicking
  if ((m = t.match(/^(?:click|press|tap)(?: on)?(?: the)? (.+?)(?: button| link)?$/i)) ||
      (m = t.match(/^(.+?) (?:(?:par|pe|पर) (?:click|क्लिक) (?:karo|करो)|dabao|दबाओ)$/iu))) {
    return { kind: 'click', label: m[1]!.trim() };
  }

  // Search
  if ((m = t.match(/^(?:search|look up|look|find)(?: for)? (.+)$/i)) || (m = t.match(/^(.+?) (?:search karo|dhundo|dhoondo|khojo|सर्च करो|ढूंढो|ढूँढो|खोजो)$/iu))) {
    return { kind: 'search', query: m[1]!.trim() };
  }

  // Sites
  if ((m = t.match(/^(?:open|go to|visit|launch) (.+)$/i)) || (m = t.match(/^(.+?) (?:kholo|khol do|खोलो|खोल दो)$/iu))) {
    const url = site(m[1]!);
    if (url) return act({ action: 'navigate', url });
  }
  return null;
}
