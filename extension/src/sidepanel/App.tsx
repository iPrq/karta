import { ArrowLeft, ArrowUp, Check, CircleAlert, CircleHelp, Contact as ContactIcon, Mic, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { parseLocal } from '../core/localCommands';
import { parseDecision } from '../core/wake';
import { DEFAULT_SETTINGS, type Pending, type Settings, type Step } from '../core/types';
import { Details } from './Details';
import { useAgent, useStored } from './hooks';
import { useSpeech, type Waiting } from './useSpeech';
import { useVoice } from './useVoice';

const EXAMPLES: { say: string; does: string; lang?: string }[] = [
  { say: 'Fill this form with my details', does: 'Fills it in, then leaves it for you to check' },
  { say: 'Rahul ko bolo main late hoon', does: 'Drafts a WhatsApp message to your contact' },
  { say: 'Skip 10 seconds', does: 'Moves the video forward' },
  { say: 'नीचे स्क्रॉल करो', does: 'Scrolls down the page', lang: 'hi' },
];

/** The backend's limit for one spoken reply, in characters. */
const MAX_SPOKEN = 200;

export function App() {
  const { state, send } = useAgent();
  const [settings, saveSettings, ready] = useStored<Settings>('settings', DEFAULT_SETTINGS);
  const prefs = { ...DEFAULT_SETTINGS, ...settings };
  const [view, setView] = useState<'task' | 'details'>('task');
  const [draft, setDraft] = useState('');
  const [wantsBox, setWantsBox] = useState(false);
  const [hint, setHint] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const active = state.status === 'running' || state.status === 'waiting';
  const question = state.pending?.kind === 'question' ? state.pending : null;

  const submit = (text: string) => {
    const t = text.trim();
    if (!t) return;
    speech.clearError();
    setHint('');
    const gate = state.pending?.kind === 'approval' || state.pending?.kind === 'access' ? state.pending : null;
    const decision = gate && parseDecision(t);
    if (parseLocal(t)?.kind === 'stop') send({ type: 'stop' });
    else if (gate && decision === 'no') send({ type: 'decide', id: gate.id, approved: false });
    // A video or someone nearby could say yes, so only a press approves.
    else if (gate && decision === 'yes') { const press = 'Please press the button to approve.'; setHint(press); if (prefs.speakReplies) void voice.say(press); }
    else if (question) send({ type: 'answer', id: question.id, text: t });
    else send({ type: 'run', goal: t });
    setDraft('');
    setView('task');
  };

  const voice = useVoice(prefs.speakReplies);
  const speech = useSpeech(prefs, ready, voice.hush, submit);
  const typing = wantsBox || speech.broken;

  const toggle = useRef(() => {});
  toggle.current = () => void speech.toggle();
  useEffect(() => {
    const on = (m: { karta?: string }) => { if (m?.karta === 'talk') toggle.current(); };
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  }, []);

  useEffect(() => setHint(''), [state.pending?.id]);

  const said = useRef('');
  useEffect(() => {
    if (!ready) return;
    const p = state.pending;
    const ask = p?.kind === 'approval' ? `${p.verb} on ${p.site}?` : '';
    const preview = p?.kind === 'approval' ? `${ask} ${p.preview.fields.map((f) => `${f.label}: ${f.value}`).join('. ')}` : '';
    const line = p?.kind === 'question' ? `${p.question} ${p.options.join(', or ')}`
      : p?.kind === 'approval' ? // The voice stops at 200 characters, and half a message must not sound like all of it.
        (prefs.speakPreviews && preview.length <= MAX_SPOKEN ? preview : `${ask} Please check the panel.`)
      : p?.kind === 'access' ? `Karta needs your permission to use ${p.site}.`
      : state.status === 'done' || state.status === 'failed' ? state.summary : '';
    const key = `${p && 'id' in p ? p.id : state.status}|${line}`;
    if (said.current === key) return;
    said.current = key;
    // Things have moved on, so an earlier reply must not keep talking or arrive late.
    if (line && prefs.speakReplies) void voice.say(line); else voice.hush();
  }, [state, ready]);

  useEffect(() => {
    const el = box.current;
    if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 132)}px`; }
  }, [draft, typing]);

  const listening = speech.status === 'listening';
  const line = listening ? speech.heard || 'Listening…' : speech.status === 'transcribing' ? 'Writing down what you said…'
    : callKarta(speech.waiting) ? (question ? 'Say “Hey Karta” and your answer' : 'Say “Hey Karta”') : question ? 'Tap the mic to answer' : 'Tap the mic and speak';
  const mic = (
    <button type="button" className={`mic ${speech.status}`} aria-pressed={listening} disabled={speech.status === 'transcribing'}
      aria-label={listening ? 'Stop listening' : 'Speak a command'} title={listening ? 'Stop listening' : 'Speak a command (Alt+Shift+K)'} onClick={() => toggle.current()}>
      {listening ? <Square size={20} fill="currentColor" aria-hidden /> : <Mic size={24} aria-hidden />}
    </button>
  );
  // Shown with the text box too, so it is always clear who can hear.
  const listener = speech.status === 'idle' && LISTENER[speech.waiting] ? <small className="listener">{LISTENER[speech.waiting]}</small> : null;
  return (
    <div className="app">
      <header className="top">
        <h1>Karta <span lang="hi">कर्ता</span></h1>
        <button className="btn quiet" onClick={() => setView(view === 'task' ? 'details' : 'task')}>
          {view === 'task' ? <><ContactIcon size={18} aria-hidden />My details</> : <><ArrowLeft size={18} aria-hidden />Back</>}
        </button>
      </header>

      {view === 'details'
        ? <Details settings={prefs} saveSettings={saveSettings} />
        : <main className="scroll">
            {state.goal
              ? <section className="plate" aria-label="Your command"><p className="plate-goal">{state.goal}</p></section>
              : <Welcome onPick={typing ? (t) => { setDraft(t); box.current?.focus(); } : null} />}
            {state.steps.length > 0 && <Route steps={state.steps} />}
            {active && !state.pending && <p className="thinking">{state.steps.at(-1)?.status === 'running' ? 'Working on the page' : 'Reading the page'}<span className="dots" aria-hidden><i /><i /><i /></span></p>}
            {state.pending && <Ask key={state.pending.id} pending={state.pending} send={send} how={typing ? 'Answer below by voice or typing.' : callKarta(speech.waiting) ? 'Say “Hey Karta”, then your answer.' : 'Tap the mic, then say your answer.'} />}
            {state.summary && (state.steps.at(-1)?.outcome !== state.summary || state.status !== 'done') && <p className={`summary ${state.status}`}>{state.summary}</p>}
          </main>}

      <p className="sr-only" role="status">{state.pending ? 'Karta needs an answer from you.' : state.summary}</p>

      <footer className="dock">
        {speech.error && <p className="error-text" role="alert">{speech.error}</p>}
        {hint && <p role="status">{hint}</p>}
        {voice.note && <small role="status">{voice.note}</small>}
        {active && <button className="btn stop" onClick={() => send({ type: 'stop' })}><Square size={16} fill="currentColor" aria-hidden />Stop <span lang="hi">रुको</span></button>}
        {speech.mic !== 'unknown' && speech.mic !== 'granted' && <button className="btn primary" onClick={() => toggle.current()}>Turn on the microphone</button>}
        {typing
          ? <>
              <form className={`composer ${listening ? 'live' : ''}`} onSubmit={(e) => { e.preventDefault(); submit(draft); }}>
                {mic}
                <textarea ref={box} rows={1} value={draft} aria-label={question ? 'Your answer' : 'Your command'}
                  placeholder={listening ? speech.heard || 'Listening…' : speech.status === 'transcribing' ? 'Writing down what you said…' : question ? 'Say or type your answer' : 'Say or type a command'}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(draft); } }} />
                <button className="go" aria-label={question ? 'Send answer' : 'Run command'} disabled={!draft.trim()}><ArrowUp size={20} aria-hidden /></button>
              </form>
              {listener}
              {!speech.broken && <button className="link" onClick={() => setWantsBox(false)}>Use voice</button>}
            </>
          : <div className={`talk ${speech.status}`}>
              {mic}
              <p className="talk-line" role="status">{line}</p>
              {listener}
              <button className="link" onClick={() => { setWantsBox(true); setTimeout(() => box.current?.focus()); }}>Type instead</button>
            </div>}
      </footer>
    </div>
  );
}

const callKarta = (w: Waiting) => w === 'local' || w === 'google';
const LISTENER: Partial<Record<Waiting, string>> = {
  local: 'Only this computer is listening.',
  google: 'Google is listening for “Hey Karta”.',
  preparing: 'Getting “Hey Karta” ready. The first time, Chrome downloads about 60 MB.',
  elsewhere: 'Karta is listening in another window.',
};

function Welcome({ onPick }: { onPick: ((t: string) => void) | null }) {
  return (
    <section className="welcome">
      <div className="plate"><p className="plate-goal">What should I do on this page?</p><p lang="hi">इस पेज पर क्या करना है?</p></div>
      <h2>Things you can say</h2>
      <ul>
        {EXAMPLES.map((x) => (
          <li key={x.say}>{onPick
            ? <button onClick={() => onPick(x.say)}><span lang={x.lang}>{x.say}</span><small>{x.does}</small></button>
            : <div><span lang={x.lang}>{x.say}</span><small>{x.does}</small></div>}</li>
        ))}
      </ul>
      <p className="promise">Karta asks you before it sends, submits or deletes anything.</p>
    </section>
  );
}

const MARK = { running: null, done: Check, unverified: CircleHelp, failed: X, cancelled: X } as const;
const STATUS = { running: 'In progress', done: 'Done', unverified: 'Not confirmed', failed: 'Did not work', cancelled: 'Stopped' } as const;

function Route({ steps }: { steps: Step[] }) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [steps.length]);
  return (
    <ol className="route" aria-label="Steps">
      {steps.map((s, i) => {
        const Icon = MARK[s.status];
        return (
          <li key={s.id} className={s.status} ref={i === steps.length - 1 ? end : undefined}>
            <span className="stop-mark" aria-hidden>{Icon && <Icon size={13} strokeWidth={3} />}</span>
            <p>{s.label}<span className="sr-only">. {STATUS[s.status]}</span></p>
            {s.outcome && <small>{s.outcome}</small>}
          </li>
        );
      })}
    </ol>
  );
}

function Ask({ pending: p, send, how }: { pending: Pending; how: string; send: ReturnType<typeof useAgent>['send'] }) {
  const card = useRef<HTMLElement>(null);
  // A short pause stops a click meant for something else from approving a card that just appeared.
  const [armed, setArmed] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    card.current?.focus();
    card.current?.scrollIntoView({ block: 'nearest' });
    const t = setTimeout(() => setArmed(true), 600);
    return () => clearTimeout(t);
  }, []);

  if (p.kind === 'question') return (
    <section className="ask" ref={card} tabIndex={-1} aria-label="Question">
      <h2>{p.question}</h2>
      {p.options.length > 0
        ? <div className="options">{p.options.map((o) => <button key={o} className="btn" onClick={() => send({ type: 'answer', id: p.id, text: o })}>{o}</button>)}</div>
        : <p>{how}</p>}
    </section>
  );

  if (p.kind === 'access') return (
    <section className="ask" ref={card} tabIndex={-1} aria-label="Site permission">
      <h2>Let Karta use {p.site}?</h2>
      <p>Karta can then read this site and act on it when you give a command. You can remove access at any time in Chrome’s extension settings.</p>
      {refused && <p className="error-text" role="alert">Chrome did not grant access. Try again, or choose Not now.</p>}
      <div className="actions">
        <button className="btn" onClick={() => send({ type: 'decide', id: p.id, approved: false })}>Not now</button>
        <button className="btn primary" onClick={async () => {
          const ok = await chrome.permissions.request({ origins: [p.origin] }).catch(() => false);
          if (ok) send({ type: 'decide', id: p.id, approved: true }); else setRefused(true);
        }}>Allow this site</button>
      </div>
    </section>
  );

  return (
    <section className="ask approval" ref={card} tabIndex={-1} aria-label="Approval needed">
      <h2>{p.verb} on {p.site}?</h2>
      {p.changed && <p className="changed"><CircleAlert size={18} aria-hidden />The page changed. This is the new version, so please check it again.</p>}
      <p>{p.reason}</p>
      {p.preview.fields.length > 0
        ? <dl>{p.preview.fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>
        : <p>No filled-in fields were found next to this control. Check the page before you decide.</p>}
      <div className="actions">
        <button className="btn" onClick={() => send({ type: 'decide', id: p.id, approved: false })}>Don’t do it</button>
        <button className="btn primary" disabled={!armed} onClick={() => send({ type: 'decide', id: p.id, approved: true })}>{p.verb.length <= 18 ? p.verb : 'Approve'}</button>
      </div>
    </section>
  );
}
