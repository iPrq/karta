import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { HINDI_SPEECH } from '../core/config';
import type { Contact, Profile, ProfileKey, Settings } from '../core/types';
import { useStored } from './hooks';

const FIELDS: [ProfileKey, string, string?][] = [
  ['fullName', 'Full name', 'name'], ['firstName', 'First name', 'given-name'], ['lastName', 'Last name', 'family-name'],
  ['email', 'Email', 'email'], ['phone', 'Mobile number', 'tel'], ['dateOfBirth', 'Date of birth', 'bday'], ['gender', 'Gender'],
  ['address', 'Address', 'street-address'], ['city', 'City', 'address-level2'], ['state', 'State', 'address-level1'], ['pincode', 'PIN code', 'postal-code'], ['country', 'Country', 'country-name'],
  ['college', 'College'], ['course', 'Course'], ['rollNumber', 'Roll number or USN'],
];
const TYPES: Partial<Record<ProfileKey, string>> = { email: 'email', phone: 'tel', dateOfBirth: 'date' };

export function Details({ settings, saveSettings }: { settings: Settings; saveSettings: (s: Settings) => void }) {
  const [profile, saveProfile, ready] = useStored<Profile>('profile', {});
  const [contacts, saveContacts] = useStored<Contact[]>('contacts', []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => saveSettings({ ...settings, [k]: v });
  if (!ready) return <main className="scroll" aria-busy="true" />;

  return (
    <main className="scroll details">
      <section>
        <h2>For filling forms</h2>
        <p>Saved on this computer as you type. The AI planner sees only which details exist, not what they are. Don’t add passwords or ID numbers.</p>
        <div className="fields">
          {FIELDS.map(([key, label, auto]) => (
            <label key={key} className={key === 'address' || key === 'fullName' || key === 'email' || key === 'college' ? 'wide' : ''}>{label}
              <input type={TYPES[key] ?? 'text'} autoComplete={auto ?? 'off'} value={profile[key] ?? ''} onChange={(e) => saveProfile({ ...profile, [key]: e.target.value })} />
            </label>
          ))}
        </div>
      </section>

      <section>
        <h2>Contacts</h2>
        {contacts.length === 0 && <p>Add someone to draft messages to them by name.</p>}
        <ul className="contacts">{contacts.map((c) => <ContactRow key={c.id} contact={c} onChange={(n) => saveContacts(contacts.map((x) => (x.id === c.id ? n : x)))} onRemove={() => saveContacts(contacts.filter((x) => x.id !== c.id))} />)}</ul>
        <button className="btn" onClick={() => saveContacts([...contacts, { id: crypto.randomUUID(), name: '' }])}><Plus size={18} aria-hidden />Add contact</button>
      </section>

      <section>
        <h2>Voice</h2>
        {HINDI_SPEECH && <label>I speak
          <select value={settings.language} onChange={(e) => set('language', e.target.value as Settings['language'])}>
            <option value="auto">English and Hindi mixed</option><option value="en">English</option><option value="hi">हिन्दी</option>
          </select>
        </label>}
        <Toggle label="Read replies aloud" hint="English replies only, through the Karta backend. Their text goes to Groq, including any contact name in it." checked={settings.speakReplies} onChange={(v) => set('speakReplies', v)} />
        <Toggle label="Read messages and forms aloud before approval" hint="People nearby may hear private details, and the text goes to Groq." checked={settings.speakPreviews} disabled={!settings.speakReplies} onChange={(v) => set('speakPreviews', v)} />
        <Toggle label="Listen for “Hey Karta”" hint="Keeps the microphone on while this box is open. After a spoken command, Karta also listens a few seconds for the next one. Turn off to use only the mic button." checked={settings.wakeWord} onChange={(v) => set('wakeWord', v)} />
        <p>Google listens for “Hey Karta” through Chrome, so everything the microphone hears goes to Google while this box is open. Your command then goes to Groq through the Karta backend, or to Google if the backend is not running.</p>
      </section>
    </main>
  );
}

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

function ContactRow({ contact: c, onChange, onRemove }: { contact: Contact; onChange: (c: Contact) => void; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  const input = (key: 'name' | 'phone' | 'email' | 'telegram', label: string, type = 'text') => (
    <label className={key === 'name' || key === 'email' ? 'wide' : ''}>{label}<input type={type} value={c[key] ?? ''} autoComplete="off" autoFocus={key === 'name' && !c.name} onChange={(e) => onChange({ ...c, [key]: e.target.value })} /></label>
  );
  return (
    <li>
      <div className="fields">{input('name', 'Name')}{input('phone', 'Mobile number', 'tel')}{input('telegram', 'Telegram username')}{input('email', 'Email', 'email')}</div>
      {sure
        ? <div className="actions"><button className="btn" onClick={() => setSure(false)}>Keep</button><button className="btn stop" onClick={onRemove}>Remove {c.name || 'contact'}</button></div>
        : <button className="btn quiet" onClick={() => (c.name ? setSure(true) : onRemove())}><Trash2 size={16} aria-hidden />Remove</button>}
    </li>
  );
}
