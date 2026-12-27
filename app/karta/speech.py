"""Listening (Groq Whisper) and speaking (Groq Orpheus, English only)."""

import re

import httpx2

from .config import Settings
from .planner import estimate_tokens
from .providers import GROQ, ProviderError, with_retry

PROMPT_TOKENS = 224  # Whisper's limit for its prompt.
# Whisper leans towards words in its prompt. Without these it writes "neeche scroll karo" as "Nicha Scroll Kuro".
VOCABULARY = "Message Rahul on WhatsApp, scroll down, neeche scroll karo, open Gmail, YouTube kholo, open NPTEL, Rahul ko bolo main late hoon, form bharo."
# For people who chose English, so nothing leans towards Hindi.
ENGLISH_VOCABULARY = "Message Rahul on WhatsApp, scroll down, open Gmail, click Submit, search for DBMS notes, open NPTEL, pause the video, fill this form."
MAX_SPOKEN = 200  # Orpheus's limit, in characters.
CACHE_SIZE = 50

# Letters that are neither Latin nor Devanagari.
_OTHER_SCRIPT = re.compile(r"[\u0370-\u08ff\u0980-\u1cff\u3040-\ud7ff]")
# Whisper's average confidence. For plain noise it wrote "Rahul", from the prompt, at -0.8. Clear commands scored above -0.5.
UNSURE = -0.75
# Common Hindi words that are not also English words, so "to", "main", "the" and "is" are left out.
_HINGLISH = frozenset(
    "aap aapka aapke aapki apna apne apni aur bata batao bhej bheja bhejo bhejna chahiye diya dijiye gaya gayi gaye "
    "hai hain hoon hoga hogi hua hui ka kar karo karna karta karke ke ki kiya kijiye kahan kaise kaun kholo kis kisko ko kya "
    "liya likho lekin mein mera mere meri mujhe nahi nahin raha rahe rahi se tha thi tum tumhe wala wale wali yeh"
    .split()
)

# What Whisper writes for silence. None of these is a command.
_SILENCE = {"thank you", "thanks", "thank you very much", "thank you so much", "thanks for watching", "thank you for watching", "you", "bye", "obrigado", "obrigada", "धन्यवाद", "शुक्रिया"}


def _auth(s: Settings) -> dict[str, str]:
    return {"Authorization": f"Bearer {s.groq_key}"}


# ---- Listening ----------------------------------------------------------


def _clean_transcript(text: str) -> str:
    """Nothing, when Whisper heard only silence. Groq reports no usable silence score, so this goes by the words."""
    words = " ".join(re.sub(r"[.,!?…।]", " ", text.lower()).split())
    return text.strip() if any(c.isalnum() for c in words) and words not in _SILENCE else ""


def _hint_prompt(hints: str, language: str = "auto") -> str:
    """The usual command words, and as many comma-separated names as still fit in Whisper's prompt."""
    vocabulary = ENGLISH_VOCABULARY if language == "en" else VOCABULARY
    room = PROMPT_TOKENS - estimate_tokens(vocabulary) - 1
    kept: list[str] = []
    for name in (h.strip() for h in hints.split(",")):
        if name and estimate_tokens(", ".join([*kept, name])) <= room:
            kept.append(name)
    return " ".join(filter(None, [", ".join(kept), vocabulary]))


async def transcribe(client: httpx2.AsyncClient, s: Settings, audio: bytes, filename: str, language: str, hints: str) -> str:
    """What was said, or nothing when it was silence, a guess, or not English or Hindi."""
    # Left to choose, Whisper takes a short command for any language at all. Told "Hindi", it still writes
    # English and Hinglish as they were said. Told "English", it turns Hinglish into made-up English.
    data = {"response_format": "verbose_json", "temperature": "0", "prompt": _hint_prompt(hints, language), "language": "en" if language == "en" else "hi"}

    async def ask(model: str) -> str:
        async def send() -> str:
            r = await client.post(f"{GROQ}/audio/transcriptions", headers=_auth(s), data={"model": model, **data}, files={"file": (filename, audio)}, timeout=13)
            reply = r.raise_for_status().json()
            scores = [float(x["avg_logprob"]) for x in reply.get("segments") or [] if "avg_logprob" in x]
            if (scores and max(scores) < UNSURE) or _OTHER_SCRIPT.search(reply["text"]):
                return ""
            return _clean_transcript(reply["text"])

        return await with_retry("listen", "Groq", model, 13, send)

    try:
        return await ask(s.listen_model)
    except ProviderError as e:
        if e.kind not in {"limit", "gone"} or s.listen_model == s.backup_listen_model:
            raise
        return await ask(s.backup_listen_model)


# ---- Speaking -----------------------------------------------------------


def is_english(text: str) -> bool:
    """False for Hindi script and for Hinglish, which an English voice would mispronounce."""
    if any(c.isalpha() and ord(c) > 0x24F for c in text):
        return False
    return not _HINGLISH.intersection(re.findall(r"[a-z]+", text.lower()))


def spoken_form(text: str) -> str:
    """Up to 200 characters, ending at a sentence or a word."""
    # Orpheus performs [bracketed] words as directions, so none may come from the text.
    text = " ".join(re.sub(r"[\[\]<>*_`#]", " ", text).split())
    if len(text) <= MAX_SPOKEN:
        return text
    cut = text[: MAX_SPOKEN + 1]
    ends = [m.end() for m in re.finditer(r"[.!?](?=\s)", cut)]
    if ends:
        return cut[: ends[-1]]
    return cut[:MAX_SPOKEN].rsplit(" ", 1)[0]


class Voice:
    """The spoken-reply service. To change provider, replace this class."""

    media_type = "audio/wav"

    def __init__(self) -> None:
        # Groq allows about 3,600 characters a day, and short replies such as "Scrolled down." repeat.
        self._cache: dict[str, bytes] = {}

    async def speak(self, client: httpx2.AsyncClient, s: Settings, text: str) -> bytes | None:
        """Audio, or None when the reply should stay as text."""
        text = spoken_form(text)
        if not re.search(r"[A-Za-z0-9]", text) or not is_english(text):
            return None
        if text in self._cache:
            return self._cache[text]
        body = {"model": s.voice_model, "voice": s.voice, "input": text, "response_format": "wav"}

        async def send() -> bytes:
            r = await client.post(f"{GROQ}/audio/speech", headers=_auth(s), json=body, timeout=12)
            if not r.raise_for_status().content.startswith(b"RIFF"):
                raise ValueError("not a wav file")
            return r.content

        audio = await with_retry("speak", "Groq", s.voice_model, 12, send)
        if len(self._cache) >= CACHE_SIZE:
            self._cache.pop(next(iter(self._cache)))
        self._cache[text] = audio
        return audio
