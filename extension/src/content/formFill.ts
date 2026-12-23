import { clean } from '../core/matcher';
import { PROFILE_KEYS } from '../core/tools';
import type { Profile, ProfileKey } from '../core/types';
import { accessibleName, contextOf, isEditable, isVisible, walk } from './dom';
import { sensitive } from './snapshot';

const AUTOCOMPLETE: Record<string, ProfileKey> = {
  name: 'fullName', 'given-name': 'firstName', 'family-name': 'lastName', email: 'email', tel: 'phone', 'tel-national': 'phone',
  bday: 'dateOfBirth', sex: 'gender', 'street-address': 'address', 'address-line1': 'address', 'address-level2': 'city',
  'address-level1': 'state', 'postal-code': 'pincode', country: 'country', 'country-name': 'country',
};

/** Someone else's details: never filled from the user's own profile. */
const OTHER_PERSON = /\b(father|mother|parent|guardian|spouse|husband|wife|nominee|emergency|reference|company|school|bank|user ?name|file)\b|पिता|माता|अभिभावक/i;

const RULES: [RegExp, ProfileKey][] = [
  [/\b(e ?mail)\b|ईमेल/i, 'email'],
  [/\b(phone|mobile|telephone|contact number|whatsapp number|cell)\b|मोबाइल|फोन|फ़ोन/i, 'phone'],
  [/\b(first|given) name\b/i, 'firstName'],
  [/\b(last|family) name\b|\bsurname\b/i, 'lastName'],
  [/\b(date of birth|birth ?date|dob|birthday)\b|जन्म/i, 'dateOfBirth'],
  [/\b(gender|sex)\b|लिंग/i, 'gender'],
  [/\b(pin ?code|postal code|zip( code)?|post code)\b|पिनकोड/i, 'pincode'],
  [/\b(roll|usn|registration|enrol?l?ment|student) ?(number|no|id)?\b/i, 'rollNumber'],
  [/\b(college|university|institute|institution)\b|कॉलेज/i, 'college'],
  [/\b(course|programme|program|branch|department|degree)\b/i, 'course'],
  [/\b(city|town|district)\b|शहर/i, 'city'],
  [/\bstate\b|राज्य/i, 'state'],
  [/\bcountry\b|देश/i, 'country'],
  [/\baddress\b|पता/i, 'address'],
  [/^(full |your |applicant'?s? |student |candidate )*name( of (the )?(applicant|student|candidate))?( in full)?$|^(पूरा )?नाम$/i, 'fullName'],
];

export function matchProfileKey(label: string, autocomplete = ''): ProfileKey | null {
  if (OTHER_PERSON.test(label)) return null;
  for (const token of autocomplete.toLowerCase().split(/\s+/)) if (AUTOCOMPLETE[token]) return AUTOCOMPLETE[token]!;
  const l = clean(label).replace(/\s*(required|optional)$/i, '');
  return RULES.find(([r]) => r.test(l))?.[1] ?? null;
}

/** Set a value the way typing does, so React and similar frameworks notice. */
export function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  el.focus();
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const same = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();

export function pickOption(el: HTMLSelectElement, wanted: string): boolean {
  const options = [...el.options].filter((o) => !o.disabled);
  const hit = options.find((o) => same(o.text, wanted) || same(o.value, wanted));
  const loose = options.filter((o) => ` ${clean(o.text).toLowerCase()} `.includes(` ${clean(wanted).toLowerCase()} `));
  const option = hit ?? (loose.length === 1 ? loose[0] : undefined);
  if (!option) return false;
  setValue(el, option.value);
  return el.value === option.value;
}

export function fillForm(profile: Profile): { filled: string[]; left: string[]; failed: string[] } {
  const filled: string[] = [], left: string[] = [], failed: string[] = [];
  const radios = new Set<string>();
  for (const el of walk(document, 'input,select,textarea')) {
    const f = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (f.disabled || !isVisible(f)) continue;
    const label = accessibleName(f);

    if (f instanceof HTMLInputElement && f.type === 'radio') {
      const group = contextOf(f, label) ?? f.name;
      if (!PROFILE_KEYS.length || radios.has(f.name) || matchProfileKey(group) !== 'gender') continue;
      if (profile.gender && same(label, profile.gender)) {
        radios.add(f.name);
        if (!f.checked) f.click();
        (f.checked ? filled : failed).push(group);
      }
      continue;
    }
    if (!isEditable(f) || (!(f instanceof HTMLSelectElement) && f.readOnly)) continue;
    if (sensitive(f)) { left.push(label); continue; }
    // Never overwrite something the user already entered.
    const untouched = f instanceof HTMLSelectElement ? !f.value || f.selectedIndex === 0 : !f.value;
    if (!untouched) continue;
    const key = matchProfileKey(label, f.getAttribute('autocomplete') ?? '');
    const value = key && profile[key];
    if (!value) { left.push(label || 'Unlabelled field'); continue; }
    let ok: boolean;
    if (f instanceof HTMLSelectElement) ok = pickOption(f, value);
    else { setValue(f, value); ok = f.value === value; }
    (ok ? filled : failed).push(label);
  }
  return { filled, left, failed };
}
