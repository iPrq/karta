"""The local HTTP service the extension talks to."""

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Coroutine
from contextlib import asynccontextmanager
from pathlib import PurePath
from typing import Annotated, Any, Literal

import httpx2
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import Settings
from .graph import Planner, brains
from .planner import PlanRequest, Text
from .providers import ProviderError
from .speech import Voice, transcribe

log = logging.getLogger("karta")

MAX_JSON = 256 * 1024
MAX_AUDIO = 5 * 1024 * 1024  # Thirty seconds of Opus is well under 1 MB.
AUDIO_TYPES = {".webm", ".ogg", ".wav", ".mp3", ".m4a", ".mp4", ".flac"}


class SpeakRequest(BaseModel):
    text: Text = Field(min_length=1, max_length=2000)


class Gate:
    """Turns away callers that are not the extension, and oversized requests, before the body is read.

    Any web page can send requests to 127.0.0.1, and those would spend the user's API limits.
    """

    def __init__(self, app: Any, extension_ids: frozenset[str]):
        self.app, self.origins = app, {f"chrome-extension://{i}" for i in extension_ids}

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope["path"] != "/health" and (refusal := self.check(scope)):
            status, detail = refusal
            return await JSONResponse({"detail": detail}, status)(scope, receive, send)
        await self.app(scope, receive, send)

    def check(self, scope: Any) -> tuple[int, str] | None:
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        origin = headers.get("origin", "")
        if origin not in self.origins:
            if origin.startswith("chrome-extension://"):
                ext = origin.removeprefix("chrome-extension://")[:40]
                log.warning("Refused extension %r. If it is Karta, set KARTA_EXTENSION_ID to that in app/.env and restart.", ext)
                return 403, f"The backend does not recognise this copy of Karta. Add KARTA_EXTENSION_ID={ext} to app/.env, then restart the backend."
            return 403, "Only the Karta extension can use this service."
        if scope["method"] == "POST":
            size = headers.get("content-length", "")
            if not size.isdigit():
                return 411, "The request did not say how large it is."
            if int(size) > (MAX_AUDIO if scope["path"] == "/transcribe" else MAX_JSON):
                return 413, "That request is too large."
        return None


async def until_disconnect[T](request: Request, work: Coroutine[Any, Any, T]) -> T:
    """Stop calling providers once the caller disconnects.

    Chrome keeps the connection open after "stop", so one call may still finish then. The extension ignores its reply.
    """
    task = asyncio.ensure_future(work)
    try:
        while not (await asyncio.wait({task}, timeout=0.25))[0]:
            if await request.is_disconnected():
                raise HTTPException(499, "Cancelled.")
        return task.result()
    finally:
        task.cancel()


def create_app(settings: Settings, transport: httpx2.AsyncBaseTransport | None = None) -> FastAPI:
    can_plan = bool(brains(settings))

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        async with httpx2.AsyncClient(transport=transport) as client:
            app.state.client = client
            app.state.planner = Planner(settings, client) if can_plan else None
            yield

    app = FastAPI(title="Karta backend", lifespan=lifespan, openapi_url=None)
    app.add_middleware(Gate, extension_ids=settings.extension_ids)
    # A site that points its own domain at 127.0.0.1 still sends its own host name.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    voice = Voice()

    @app.exception_handler(ProviderError)
    async def provider_error(_: Request, e: ProviderError) -> JSONResponse:
        return JSONResponse({"detail": e.message}, e.status)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, e: RequestValidationError) -> JSONResponse:
        # The default reply repeats the input. Name the fields only.
        fields = sorted({".".join(str(p) for p in x["loc"][1:3]) for x in e.errors()})
        return JSONResponse({"detail": f"The backend could not read the request ({json.dumps(fields)[1:-1]})."}, 422)

    def need_groq() -> None:
        if not settings.groq_key:
            raise HTTPException(503, "Speech needs GROQ_API_KEY in app/.env.")

    @app.get("/health")
    async def health() -> dict[str, bool]:
        """Which jobs have a key. Does not call the providers."""
        return {"planner": can_plan, "speech": bool(settings.groq_key), "voice": bool(settings.groq_key)}

    @app.post("/plan")
    async def plan_step(request: Request, body: PlanRequest) -> dict:
        if not can_plan:
            raise HTTPException(503, "Planning needs NVIDIA_API_KEY in app/.env.")
        return await until_disconnect(request, request.app.state.planner.plan(body))

    @app.post("/transcribe")
    async def transcribe_audio(
        request: Request,
        file: Annotated[UploadFile, File()],
        language: Annotated[Literal["auto", "en", "hi"], Form()] = "auto",
        hints: Annotated[str, Form(max_length=4000)] = "",
    ) -> dict[str, str]:
        """hints: optional comma-separated names and codes to listen for."""
        need_groq()
        kind = PurePath(file.filename or "").suffix.lower()
        audio = await file.read()
        if kind not in AUDIO_TYPES or not audio:
            raise HTTPException(400, "That is not a recording Karta can use.")
        text = await until_disconnect(request, transcribe(request.app.state.client, settings, audio, f"command{kind}", language, hints))
        return {"text": text}

    @app.post("/speak")
    async def speak(request: Request, body: SpeakRequest) -> Response:
        """A WAV file, or 204 when the reply should stay as text (Hindi and Hinglish)."""
        need_groq()
        audio = await until_disconnect(request, voice.speak(request.app.state.client, settings, body.text))
        return Response(audio, media_type=voice.media_type) if audio else Response(status_code=204)

    return app
