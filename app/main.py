"""Start the Karta backend: uv run main.py"""

import logging

import uvicorn

from karta.api import create_app
from karta.config import HOST, PORT, load_settings


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    for noisy in ("httpx2", "openai"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    settings = load_settings()
    log = logging.getLogger("karta")
    for name, key in (("NVIDIA_API_KEY", settings.nvidia_key), ("GROQ_API_KEY", settings.groq_key)):
        if not key:
            log.warning("%s is missing from app/.env.", name)
    log.info("Planner %s, backup %s", settings.planner_model, settings.backup_model if settings.use_backup else "off")
    log.info("Accepting extension %s", ", ".join(sorted(settings.extension_ids)))
    uvicorn.run(create_app(settings), host=HOST, port=PORT, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
