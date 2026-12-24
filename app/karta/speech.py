"""Listening (Groq Whisper) and speaking (Groq Orpheus, English only)."""

import re

import httpx2

from .config import Settings
from .planner import estimate_tokens
from .providers import GROQ, with_retry

PROMPT_TOKENS = 224  # Whisper's limit for its prompt.
MAX_SPOKEN = 200  # Orpheus's limit, in characters.
CACHE_SIZE = 50

_ARABIC = re.compile(r"[\u0600-\u06ff]")
# Common Hindi words that are not also English words, so "to", "main", "the" and "is" are left out.
_HINGLISH = frozenset(
    "aap aapka aapke aapki apna apne apni aur bata batao bhej bheja bhejo bhejna chahiye diya dijiye gaya gayi gaye "
    "hai hain hoon hoga hogi hua hui ka kar karo karna karta karke ke ki kiya kijiye kahan kaise kaun kholo kis kisko ko kya "
    "liya likho lekin mein mera mere meri mujhe nahi nahin raha rahe rahi se tha thi tum tumhe wala wale wali yeh"
    .split()
)

# What Whisper writes for silence. None of these is a command.
_SILENCE = {"thank you", "thanks", "thank you very much", "thank you so much", "thanks for watching", "thank you for watching", "you", "bye", "धन्यवाद", "शुक्रिया"}


def _auth(s: Settings) -> dict[str, str]:
    return {"Authorization": f"Bearer {s.groq_key}"}


# ---- Listening ----------------------------------------------------------


def _clean_transcript(text: str) -> str:
    """Nothing, when Whisper heard only silence. Groq reports no usable silence score, so this goes by the words."""
    words = " ".join(re.sub(r"[.,!?…।]", " ", text.lower()).split())
    return text.strip() if any(c.isalnum() for c in words) and words not in _SILENCE else ""


def _hint_prompt(hints: str) -> str:
    """As many comma-separated names as fit in Whisper's prompt."""
    kept: list[str] = []
    for name in (h.strip() for h in hints.split(",")):
        if name and estimate_tokens(", ".join([*kept, name])) <= PROMPT_TOKENS:
            kept.append(name)
    return ", ".join(kept)


async def transcribe(client: httpx2.AsyncClient, s: Settings, audio: bytes, filename: str, language: str, hints: str) -> str:
    async def listen(lang: str) -> str:
        data = {"model": s.listen_model, "response_format": "json", "temperature": "0"}
        if lang != "auto":
            data["language"] = lang
        if prompt := _hint_prompt(hints):
            data["prompt"] = prompt

        async def send() -> str:
            r = await client.post(f"{GROQ}/audio/transcriptions", headers=_auth(s), data=data, files={"file": (filename, audio)}, timeout=13)
            return _clean_transcript(r.raise_for_status().json()["text"])

        return await with_retry("listen", "Groq", s.listen_model, 13, send)

    text = await listen(language)
    # Spoken Hindi and Urdu sound alike. Karta's users mean Hindi.
    if language == "auto" and _ARABIC.search(text):
        text = await listen("hi")
    return text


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
