"""Settings, read once from app/.env. Keys never leave this process except to their own provider."""

import hashlib
import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import dotenv_values

APP_DIR = Path(__file__).resolve().parent.parent
EXTENSION_DIR = APP_DIR.parent / "extension" / "dist"

HOST = "127.0.0.1"
PORT = 8787  # The extension's manifest only allows this address.


@dataclass(frozen=True)
class Settings:
    nvidia_key: str = field(default="", repr=False)
    groq_key: str = field(default="", repr=False)
    planner_model: str = "nvidia/nemotron-3.5-super-vl-120b-a12b"
    backup_model: str = "openai/gpt-oss-120b"
    use_backup: bool = True
    listen_model: str = "whisper-large-v3"
    backup_listen_model: str = "whisper-large-v3-turbo"  # Less accurate, but Groq counts its daily limit separately.
    voice_model: str = "canopylabs/orpheus-v1-english"
    voice: str = "hannah"
    extension_ids: frozenset[str] = frozenset()


def unpacked_extension_id(folder: Path) -> str:
    """The ID Chrome gives an unpacked extension: a hash of its folder path."""
    path = str(folder)
    if os.name == "nt":
        raw = (path[0].upper() + path[1:]).encode("utf-16-le")
    else:
        raw = path.encode()
    return "".join(chr(ord("a") + int(c, 16)) for c in hashlib.sha256(raw).hexdigest()[:32])


def load_settings(env_file: Path = APP_DIR / ".env") -> Settings:
    env = {**dotenv_values(env_file), **os.environ}

    def get(name: str, default: str = "") -> str:
        return (env.get(name) or "").strip() or default

    extra = {x.strip() for x in get("KARTA_EXTENSION_ID").split(",") if x.strip()}
    return Settings(
        nvidia_key=get("NVIDIA_API_KEY"),
        groq_key=get("GROQ_API_KEY"),
        planner_model=get("KARTA_PLANNER_MODEL", Settings.planner_model),
        backup_model=get("KARTA_BACKUP_MODEL", Settings.backup_model),
        use_backup=get("KARTA_BACKUP", "on").lower() not in {"off", "0", "false", "no"},
        listen_model=get("KARTA_LISTEN_MODEL", Settings.listen_model),
        voice_model=get("KARTA_VOICE_MODEL", Settings.voice_model),
        voice=get("KARTA_VOICE", Settings.voice),
        extension_ids=frozenset(extra | {unpacked_extension_id(EXTENSION_DIR)}),
    )
