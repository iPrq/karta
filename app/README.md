# Karta backend

A local service that keeps the API keys and connects the extension to NVIDIA and Groq.

| Job | Service |
|---|---|
| Planning | NVIDIA `nemotron-3.5-super-vl-120b-a12b`, with Groq `gpt-oss-120b` as backup |
| Listening | Groq `whisper-large-v3`, with `whisper-large-v3-turbo` once its daily limit is reached |
| Speaking | Groq `orpheus-v1-english`, English only |

Planning is a LangGraph graph (`karta/graph.py`) that calls the models through LangChain: ask NVIDIA, retry once if that could help, then ask Groq. Listening and speaking call Groq directly.

## Run

```powershell
cd app
uv run main.py
```

It needs `app/.env` with `NVIDIA_API_KEY` and `GROQ_API_KEY`. `.env.example` lists the optional settings. Restart after changing `.env`.

## Endpoints, on http://127.0.0.1:8787

| Endpoint | Takes | Returns |
|---|---|---|
| `GET /health` | | `{"planner", "speech", "voice"}`: whether each has a key |
| `POST /plan` | command, page reading, saved-detail names, last 8 steps | `{"action", "model"}` |
| `POST /transcribe` | form: `file`, `language` (`auto`, `en`, `hi`), optional `hints` | `{"text"}` |
| `POST /speak` | `{"text"}` | WAV, or 204 for Hindi and Hinglish, which stay as text |

Errors come back as `{"detail": "..."}`, worded for the user.

## Safety and privacy

- Listens on this computer only, and answers only the extension built in `extension/dist`. If you load it from another folder, the panel shows the `KARTA_EXTENSION_ID` line to add to `.env`.
- Logs the job, provider, model, time and result. Never commands, page text, audio or keys.
- LangSmith tracing is forced off for planning, because it would upload page text.
- Approvals happen in the extension. Nothing here can approve an action.

## Free limits

- **Speaking:** Groq lists 100 requests and 3,600 tokens a day. One character counted as one token when tested, so expect about 3,600 characters a day, or 18 replies at the full 200 characters. Repeated replies are reused until the backend restarts.
- **Listening and backup planning:** Groq lists 100 requests a day for each. Listening has 100 on each of its two models. Each command takes one request. `auto` is sent to Whisper as Hindi, which also writes English and Hinglish correctly; left to guess, it picks random languages.
- For the paired test tasks, set `KARTA_BACKUP=off` so every run uses the same model.

## Test

```powershell
uv run pytest
```

The tests use fake providers, so they need no keys and spend no limits.
