# Karta

A Chrome extension that carries out English, Hindi and Hinglish commands on web pages, and asks before anything is sent, submitted or deleted.

**Status:** the extension and the backend are built. The backend does the planning and turns speech into text. Its spoken replies are ready but not connected yet, so the extension still reads replies in the browser's voice. Without the backend, Karta handles simple commands and uses Chrome's own speech recognition.

## Run it

```powershell
cd extension
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and select `extension/dist`.
3. Pin Karta. Open it with its icon or Alt+K. Alt+Shift+K starts and stops listening.

4. Start the backend, and leave it running:

```powershell
cd app
uv run main.py
```

It needs an NVIDIA key and a Groq key in `app/.env`. See [app/README.md](app/README.md).

After changing extension code, run `npm run build` again and press reload on the Karta card.

Practice pages: run `npm run pages` in `extension`, then open http://localhost:5500.

## Commands that work without the backend

| Say | Example |
|---|---|
| Scroll | "scroll down", "नीचे स्क्रॉल करो" |
| Click | "click Apply Now", "Apply par click karo" |
| Type, choose | "type Asha in full name", "select Karnataka as state" |
| Forms | "fill this form with my details", "form bharo" |
| Video | "pause", "skip 10 seconds", "play at 1.5x", "go to 2:30" |
| Search, sites, tabs | "search for DBMS notes", "youtube kholo", "go to my Gmail tab" |
| Messages | "Rahul ko bolo main late hoon", then "send it" |
| Stop | "stop", "ruko", "रुको" |

## Checks

```powershell
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Run the browser tests after a build. Set `KARTA_CHROMIUM` to a Chromium `chrome.exe` if Playwright's own copy will not start.

## Layout

- `app`: the backend. LangGraph and LangChain for planning, Groq for speech.
- `extension/src/core`: matching, safety policy, approvals, local commands. No Chrome or page code.
- `extension/src/background`: the agent loop and service worker.
- `extension/src/content`: reads the page and performs actions.
- `extension/src/sidepanel`: the interface.
- `test-pages`: safe pages for testing and demos.

## Differences from the project report

- Planning uses Nemotron 3.5 Super VL. NVIDIA retired Nemotron 3 Super on 3 October 2026.
- Speech uses Groq Whisper or Chrome Web Speech, not Parakeet or Sarvam.
- The `tabs` permission is requested at install. Without it Karta cannot tell which site it needs access to.
- `debugger`, `offscreen` and `nativeMessaging` are not requested, because nothing uses them yet.
- Pages inside frames are not read.

## What the planner receives

Your command, the page address without its query string, its title, up to 1,200 characters of page text, control labels and states, and the names of saved details. This goes to NVIDIA, or to Groq when the backup is used. Your recorded commands go to Groq. Not sent: field values, saved details, contacts, and password, OTP, card or ID fields. Page text can still contain private information, such as an open email.
