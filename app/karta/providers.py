"""Calls to NVIDIA and Groq: one error type, total time limits, and content-free logs.

Logs name the job, provider, model, time and status. They never include what was sent or returned.
"""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

import httpx2
import openai

log = logging.getLogger("karta")

NVIDIA = "https://integrate.api.nvidia.com/v1"
GROQ = "https://api.groq.com/openai/v1"

SHORT_WAIT = 3.0  # Seconds. A longer rate-limit wait goes to the backup instead.


class ProviderError(Exception):
    """kind: limit, auth, gone, refused, server, unreachable, timeout or malformed."""

    def __init__(self, kind: str, provider: str, wait: float = 0.5):
        super().__init__(f"{provider}: {kind}")
        self.kind, self.provider, self.wait = kind, provider, wait

    @property
    def retryable(self) -> bool:
        return self.kind in {"server", "unreachable", "malformed"} or (self.kind == "limit" and self.wait <= SHORT_WAIT)

    @property
    def message(self) -> str:
        p = self.provider
        return {
            "limit": f"{p} has reached its free limit for now. Wait a minute, then try again.",
            "auth": f"{p} did not accept the API key. Check app/.env, then restart the backend.",
            "gone": f"{p} no longer offers the chosen model. Set another one in app/.env.",
            "refused": f"{p} could not process this request.",
            "server": f"{p} is having problems. Try again shortly.",
            "unreachable": f"{p} could not be reached. Check the internet connection.",
            "timeout": f"{p} took too long to reply. Try again.",
            "malformed": f"{p} did not return a usable reply. Try again.",
        }[self.kind]

    @property
    def status(self) -> int:
        return 429 if self.kind == "limit" else 502


def _error(r: httpx2.Response, provider: str) -> ProviderError:
    code = r.status_code
    if code == 429:
        try:
            wait = float(r.headers.get("retry-after", "1"))
        except ValueError:
            wait = 60.0
        return ProviderError("limit", provider, wait)
    if code in (401, 403):
        return ProviderError("auth", provider)
    if code in (404, 410):
        return ProviderError("gone", provider)
    if code >= 500:
        return ProviderError("server", provider)
    # Groq answers 400 when the model wrote a tool call it could not read. Another try often works.
    if code == 400 and ("tool_use_failed" in r.text or "failed_generation" in r.text):
        return ProviderError("malformed", provider)
    return ProviderError("refused", provider)


async def attempt[T](job: str, provider: str, model: str, seconds: float, send: Callable[[], Awaitable[T]]) -> T:
    """One request. `send` raises on an HTTP error, and ValueError or similar when the reply is unusable."""
    started, status = time.monotonic(), "ok"
    try:
        async with asyncio.timeout(seconds):
            return await send()
    except (httpx2.HTTPStatusError, openai.APIStatusError) as e:
        status = f"http {e.response.status_code}"
        raise _error(e.response, provider) from None
    except (TimeoutError, httpx2.TimeoutException, openai.APITimeoutError):
        status = "timeout"
        raise ProviderError("timeout", provider) from None
    except (httpx2.TransportError, openai.APIConnectionError):
        status = "unreachable"
        raise ProviderError("unreachable", provider) from None
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, openai.OpenAIError) as e:
        # The type tells a bad reply from a request that failed before it was sent. The message could hold content.
        status = f"unusable reply ({type(e).__name__})"
        raise ProviderError("malformed", provider) from None
    except asyncio.CancelledError:
        status = "cancelled"
        raise
    finally:
        log.info("%s %s %s %.1fs %s", job, provider, model, time.monotonic() - started, status)


async def with_retry[T](job: str, provider: str, model: str, seconds: float, send: Callable[[], Awaitable[T]]) -> T:
    """Up to two attempts within `seconds` in total. Planning has its own graph instead."""
    deadline = time.monotonic() + seconds
    try:
        return await attempt(job, provider, model, seconds, send)
    except ProviderError as e:
        left = deadline - time.monotonic() - e.wait
        if not e.retryable or left < 1:
            raise
        await asyncio.sleep(e.wait)
        return await attempt(job, provider, model, left, send)
