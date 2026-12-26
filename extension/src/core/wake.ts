/** Hearing "Hey Karta" and simple yes or no answers in text. Nothing in this file touches Chrome or the page. */

const CALL = 'hey|hay|hi|hello|ok|okay|हे|हेय|हाय|अरे|ओके';
/** Karta, and what speech recognition tends to write instead. */
const NAME = 'karta|kartha|kaarta|kartaa|carta|cartha|carter|karter|garta|quarta|karda|carda|kerta|korta|corta|kaata|charta|कर्ता|करता|कर्त्ता|कार्ता|कर्था';
const EDGE = '(?![\\p{L}\\p{M}\\p{N}])';
/** English words that "Karta" can come out as. Only trusted right after "hey", and only to start listening. */
const LOOSE_CALL = 'hey|hay|hei|heya|hi|हे|हेय';
const LOOSE_NAME = 'car ta|car tar|car to|car the|kar ta|cart a|cart ah|cart her|card a|card ah|card her|cut a|cut her|court a|cart|card|kart|kata|cata|kada|cutter|cutta|gata|gutta|garter|garda|quarter|curta|cortana|carton|काटा|कार्टा|कारटा|कार्डा|कटा';
const START = '(?<![\\p{L}\\p{M}\\p{N}])';
const EXACT = `${START}(?:${CALL})[\\s,.!]+(?:${NAME})${EDGE}`;
const LOOSE = `(?:${EXACT}|${START}(?:${LOOSE_CALL})[\\s,.!]+(?:${LOOSE_NAME})${EDGE})`;
const patterns = (phrase: string) => ({ anywhere: new RegExp(phrase, 'iu'), atStart: new RegExp(`^[\\s\\p{P}]*${phrase}`, 'iu') });
const STRICT_MATCH = patterns(EXACT), LOOSE_MATCH = patterns(LOOSE);
/** Recognition can get stuck and write the name over and over. */
const STUCK = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${NAME})(?:[\\s\\p{P}]+\\1)+${EDGE}`, 'giu');
const ECHO = new RegExp(`^(?:karta|कर्ता)${EDGE}[\\s\\p{P}]*`, 'iu');

/**
 * The words after "Hey Karta": empty if nothing followed it, null if it was not said. The name alone does not count.
 * `loose` also takes words that only sound like it, for a first guess that something stricter checks afterwards.
 */
export function findWake(text: string, startOnly = false, loose = false): string | null {
  const { anywhere, atStart } = loose ? LOOSE_MATCH : STRICT_MATCH;
  let rest: string | null = null;
  let left = text.normalize('NFC').replace(STUCK, '$1');
  for (let m = left.match(startOnly ? atStart : anywhere); m; m = left.match(atStart)) {
    left = rest = left.slice(m.index! + m[0].length).replace(/^[\s\p{P}]+/u, '').trim();
  }
  return rest && rest.replace(ECHO, '');
}

const YES = /^(yes|yeah|yep|yes please|ok|okay|sure|approve|approved|confirm|do it|go ahead|allow|haan|han|haa|ha|haan ji|ji haan|theek hai|thik hai|kar do|हाँ|हां|हा|जी हाँ|जी हां|हाँ जी|हां जी|ठीक है|कर दो)$/iu;
const NO = /^(no|nope|no thanks|not now|don['’]?t|do not|don['’]?t do it|don['’]?t send( it)?|reject|deny|nahi|nahin|nahi nahi|mat karo|mat bhejo|rehne do|नहीं|नही|मत करो|मत भेजो|रहने दो)$/iu;

/** A plain yes or no, or null for anything else. */
export function parseDecision(text: string): 'yes' | 'no' | null {
  const t = text.normalize('NFC').replace(/[.,!?।]/gu, ' ').replace(/\s+/g, ' ').trim();
  return YES.test(t) ? 'yes' : NO.test(t) ? 'no' : null;
}
