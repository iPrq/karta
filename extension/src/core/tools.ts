import type { Action, MediaCommand, ProfileKey } from './types';

export const PROFILE_KEYS: ProfileKey[] = [
  'fullName', 'firstName', 'lastName', 'email', 'phone', 'dateOfBirth', 'gender', 'address',
  'city', 'state', 'pincode', 'country', 'college', 'course', 'rollNumber',
];

const MEDIA: MediaCommand[] = ['play', 'pause', 'mute', 'unmute', 'seek_by', 'seek_to', 'speed', 'volume', 'volume_by'];
const NEEDS_VALUE: MediaCommand[] = ['seek_by', 'seek_to', 'speed', 'volume', 'volume_by'];

export class InvalidAction extends Error {}

/** Check a planner reply. Unknown tools and malformed arguments are rejected, extra fields dropped. */
export function parseAction(raw: unknown): Action {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InvalidAction('The planner did not return an action.');
  const r = raw as Record<string, unknown>;
  const str = (k: string, max = 2000): string => {
    const v = r[k];
    if (typeof v !== 'string' || !v.trim() || v.length > max) throw new InvalidAction(`Missing or invalid "${k}".`);
    return v;
  };
  const element = (): number => {
    if (!Number.isInteger(r.element) || (r.element as number) < 0) throw new InvalidAction('Missing or invalid "element".');
    return r.element as number;
  };
  const target = typeof r.target === 'string' && r.target.trim() ? { target: r.target.slice(0, 200) } : {};

  switch (r.action) {
    case 'navigate': {
      const url = str('url');
      if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new InvalidAction('Only http and https addresses can be opened.');
      return { action: 'navigate', url: new URL(url).href };
    }
    case 'click': return { action: 'click', element: element(), ...target };
    case 'type': {
      const submit = r.submit === true ? { submit: true } : {};
      if (r.profile_key != null) {
        if (!PROFILE_KEYS.includes(r.profile_key as ProfileKey)) throw new InvalidAction('Unknown profile key.');
        return { action: 'type', element: element(), profile_key: r.profile_key as string, ...submit, ...target };
      }
      return { action: 'type', element: element(), text: str('text', 5000), ...submit, ...target };
    }
    case 'select': return { action: 'select', element: element(), option: str('option', 200), ...target };
    case 'scroll':
      if (!['up', 'down', 'top', 'bottom'].includes(r.direction as string)) throw new InvalidAction('Invalid scroll direction.');
      return { action: 'scroll', direction: r.direction as 'up' };
    case 'switch_tab': return { action: 'switch_tab', tab: str('tab', 200) };
    case 'media': {
      const command = r.command as MediaCommand;
      if (!MEDIA.includes(command)) throw new InvalidAction('Unknown media command.');
      if (!NEEDS_VALUE.includes(command)) return { action: 'media', command };
      if (typeof r.value !== 'number' || !Number.isFinite(r.value)) throw new InvalidAction('That media command needs a number.');
      return { action: 'media', command, value: r.value };
    }
    case 'fill_form': return { action: 'fill_form' };
    case 'draft_message':
      if (!['whatsapp', 'gmail', 'telegram'].includes(r.app as string)) throw new InvalidAction('Unknown messaging app.');
      return { action: 'draft_message', to: str('to', 200), text: str('text', 5000), app: r.app as 'gmail' };
    case 'ask_user': return { action: 'ask_user', question: str('question', 500) };
    case 'done': return { action: 'done', summary: str('summary', 1000) };
    default: throw new InvalidAction('The planner asked for a tool Karta does not have.');
  }
}
