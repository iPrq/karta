# Karta

A Chrome extension that carries out spoken or typed commands on web pages, and asks before anything is sent, submitted or deleted.

**Status:** the extension and the backend are built. The backend does the planning, turns speech into text and reads English replies aloud. Speech is English only for now: Hindi and Hinglish can still be typed, and replies in them stay as text. To turn Hindi speech back on, set `HINDI_SPEECH` to `true` in `extension/src/core/config.ts` and rebuild. Without the backend, Karta handles simple commands, uses Chrome's own speech recognition and does not speak.

## Run it

```powershell
cd extension
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and select `extension/dist`.
3. Pin Karta. Open it with its icon or Alt+K. Alt+Shift+K does the same as the mic button.

4. Start the backend, and leave it running:

```powershell
cd app
uv run main.py
```

It needs an NVIDIA key and a Groq key in `app/.env`. See [app/README.md](app/README.md).

After changing extension code, run `npm run build` again and press reload on the Karta card.

Practice pages: run `npm run pages` in `extension`, then open http://localhost:5500.

## Talking to Karta

With the box open, say "Hey Karta" and your command, in one breath or with a pause. Karta stops listening when you do, shows what it is doing and starts at once. The mic button works without "Hey Karta".

- **The box must be open.** It drops down from the Karta icon. Chrome closes it when you click the page or change tabs, which also turns the microphone off and stops any task. When Karta itself changes tabs, the box comes back.
- **The text box** appears when voice is not working, or through **Type instead**.
- **Names** that are misheard are matched by sound to your saved contacts on this computer. Karta asks before using one.
- **Carrying on:** after a spoken command is done, or when Karta asks a question, the microphone opens again once Karta stops talking. Speak within about six seconds, without "Hey Karta". Otherwise Karta goes back to waiting for "Hey Karta".
- **Pauses** of up to about a second are fine. After that Karta takes the command as finished.
- **Approvals need a button press**, because a video or someone nearby could say "yes". A spoken "no" does cancel.
- **"Hey Karta, stop"** works at any time, including while Karta is speaking.
- To keep the microphone off until you press the button, turn off **Listen for "Hey Karta"** in My details.

Google listens for "Hey Karta" through Chrome, which needs internet. Chrome can also listen on this computer, but in Chrome 159 that never returned any words, so it is turned off (`LOCAL_WAKE` in `extension/src/core/config.ts`).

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

Run the browser tests after a build. Set `KARTA_CHROMIUM` to a Chromium `chrome.exe` if Playwright's own copy will not start. Microsoft Edge's `msedge.exe` also works. The backend can stay running.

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

Your command, the page address without its query string, its title, up to 1,200 characters of page text, control labels and states, and the names of saved details. This goes to NVIDIA, or to Groq when the backup is used. Your recorded commands go to Groq, including up to three seconds from before Karta noticed "Hey Karta", and anything said while the microphone is open again after a command. Not sent to the planner: field values, saved details, contacts, and password, OTP, card or ID fields. Page text can still contain private information, such as an open email.

While **Read replies aloud** is on, the text of each English reply goes to Groq to be spoken. It can include a contact's name. Messages and form values are included only if you also turn on reading them aloud before approval, which is off by default.

While Karta waits for "Hey Karta" (not while it shows "Listening…"), everything the microphone hears goes to Google while the box is open. Without the backend, your commands may also go to Google.
