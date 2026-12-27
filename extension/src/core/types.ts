/** Shared shapes. Nothing in this file touches Chrome or the page. */

export type MediaCommand =
  | 'play' | 'pause' | 'mute' | 'unmute'
  | 'seek_by' | 'seek_to' | 'speed' | 'volume' | 'volume_by';

export type MessageApp = 'whatsapp' | 'gmail' | 'telegram';

/** The fixed tool set from section 4.2 of the report. */
export type Action =
  | { action: 'navigate'; url: string }
  | { action: 'click'; element: number; target?: string }
  | { action: 'type'; element: number; text?: string; profile_key?: string; submit?: boolean; target?: string }
  | { action: 'select'; element: number; option: string; target?: string }
  | { action: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom' }
  | { action: 'switch_tab'; tab: string }
  | { action: 'media'; command: MediaCommand; value?: number }
  | { action: 'fill_form' }
  | { action: 'draft_message'; to: string; text: string; app: MessageApp }
  | { action: 'ask_user'; question: string }
  | { action: 'done'; summary: string };

export type Role =
  | 'button' | 'link' | 'textbox' | 'searchbox' | 'checkbox' | 'radio'
  | 'combobox' | 'tab' | 'menuitem' | 'option' | 'switch';

export interface PageElement {
  id: number;
  role: Role;
  name: string;
  /** Nearby heading or group label, used to tell similar controls apart. */
  context?: string;
  /** Activating this control submits a form that is not a search. */
  submits?: boolean;
  /** The control belongs to a search form or is a search box. */
  search?: boolean;
  checked?: boolean;
  disabled?: boolean;
  /** Whether a field has a value. The value itself never leaves the page. */
  filled?: boolean;
  options?: string[];
  inView?: boolean;
}

export interface Snapshot {
  version: string;
  url: string;
  title: string;
  elements: PageElement[];
  text: string;
  hasMedia: boolean;
  /** Password, OTP, card and ID fields left out of `elements`. */
  hiddenSensitive: number;
}

export interface PreviewField { label: string; value: string }

/** What the user is asked to approve, read from the live page. */
export interface Preview {
  hash: string;
  target: string;
  url: string;
  title: string;
  fields: PreviewField[];
}

export interface ActionResult {
  ok: boolean;
  /** Short outcome, safe to send to the planner (no field values). */
  outcome: string;
  /** False when the page showed no sign that the action worked. */
  verified?: boolean;
  /** The page moved on since it was read, so nothing was done. */
  stale?: boolean;
}

export type ProfileKey =
  | 'fullName' | 'firstName' | 'lastName' | 'email' | 'phone' | 'dateOfBirth'
  | 'gender' | 'address' | 'city' | 'state' | 'pincode' | 'country'
  | 'college' | 'course' | 'rollNumber';

export type Profile = Partial<Record<ProfileKey, string>>;

export interface Contact { id: string; name: string; phone?: string; email?: string; telegram?: string }

export interface Settings {
  language: 'auto' | 'en' | 'hi';
  speakReplies: boolean;
  speakPreviews: boolean;
  /** Keep the microphone open while the panel is, and wait for "Hey Karta". */
  wakeWord: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'auto', speakReplies: true, speakPreviews: false, wakeWord: true,
};

export type Effect = 'read' | 'reversible' | 'irreversible';

export interface Step {
  id: number;
  label: string;
  outcome?: string;
  effect: Effect;
  status: 'running' | 'done' | 'unverified' | 'failed' | 'cancelled';
}

export type Pending =
  | { kind: 'approval'; id: string; verb: string; reason: string; site: string; preview: Preview; note?: string; changed: boolean }
  | { kind: 'question'; id: string; question: string; options: string[] }
  | { kind: 'access'; id: string; origin: string; site: string };

export interface TaskState {
  status: 'idle' | 'running' | 'waiting' | 'done' | 'stopped' | 'failed';
  goal: string;
  /** What Karta is doing, for the panel's headline. The transcript is never shown, as it can be misheard. */
  doing: string;
  steps: Step[];
  pending: Pending | null;
  summary: string;
  planner?: string;
}

export const IDLE: TaskState = { status: 'idle', goal: '', doing: '', steps: [], pending: null, summary: '' };

export type PanelMessage =
  | { type: 'run'; goal: string }
  | { type: 'stop' }
  | { type: 'decide'; id: string; approved: boolean }
  | { type: 'answer'; id: string; text: string }
  | { type: 'ping' };
