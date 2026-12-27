import { describe, expect, it } from 'vitest';
import { Approvals } from '../../src/core/approvals';
import { draftUrl, findContact } from '../../src/core/contacts';
import { parseLocal } from '../../src/core/localCommands';
import { choose, dice } from '../../src/core/matcher';
import { evaluate, isRestrictedUrl, isSensitiveField } from '../../src/core/policy';
import { parseAction } from '../../src/core/tools';
import { text } from '../../src/content/dom';
import { matchProfileKey } from '../../src/content/formFill';
import type { PageElement, Snapshot } from '../../src/core/types';

const labels = ['Play lecture', 'Play lecture preview', 'Save notes'];
describe('page text', () => {
  it('never keeps half an emoji', () => {
    expect(text('hi 😀 there', 4)).toBe('hi ');
    expect(text('hi 😀 there', 5)).toBe('hi 😀');
  });
});

describe('matcher (report section 4.6)', () => {
  it('scores the worked example', () => expect(labels.map((l) => dice('play lecture', l))).toEqual([1, 0.8, 0]));
  it('passes Listing 2', () => {
    expect(choose('play lecture', labels)).toBe(0);
    expect(choose('play lecture', labels, 0.7, 0.25)).toBeNull();
    expect(choose('play', ['Play', 'Play'])).toBeNull();
    expect(choose('play', [])).toBeNull();
    expect(() => choose('play', labels, 2)).toThrow(RangeError);
  });
});

describe('local commands', () => {
  const action = (a: object) => ({ kind: 'action', action: a });
  it.each([
    ['ruko', { kind: 'stop' }], ['Karta, stop.', { kind: 'stop' }], ['रुको', { kind: 'stop' }],
    ['scroll down', action({ action: 'scroll', direction: 'down' })],
    ['नीचे स्क्रॉल करो', action({ action: 'scroll', direction: 'down' })],
    ['neeche scroll karo', action({ action: 'scroll', direction: 'down' })],
    ['stop the video', action({ action: 'media', command: 'pause' })],
    ['Skip 10 seconds', action({ action: 'media', command: 'seek_by', value: 10 })],
    ['10 second peeche', action({ action: 'media', command: 'seek_by', value: -10 })],
    ['Play at 1.5x', action({ action: 'media', command: 'speed', value: 1.5 })],
    ['go to 2:30', action({ action: 'media', command: 'seek_to', value: 150 })],
    ['आवाज़ बढ़ाओ', action({ action: 'media', command: 'volume_by', value: 15 })],
    ['Fill this form with my details', action({ action: 'fill_form' })],
    ['form bharo', action({ action: 'fill_form' })], ['फॉर्म भरो', action({ action: 'fill_form' })],
    ['Rahul ko bolo main late hoon', action({ action: 'draft_message', to: 'Rahul', text: 'main late hoon', app: 'whatsapp' })],
    ['email Rahul Das saying I am late', action({ action: 'draft_message', to: 'Rahul Das', text: 'I am late', app: 'gmail' })],
    ['Go to my Gmail tab', action({ action: 'switch_tab', tab: 'Gmail' })],
    ['open youtube', action({ action: 'navigate', url: 'https://www.youtube.com/' })],
    ['Open the VTU results page', action({ action: 'navigate', url: 'https://results.vtu.ac.in/' })],
    ['youtube kholo', action({ action: 'navigate', url: 'https://www.youtube.com/' })],
    ['Click on Apply Now', { kind: 'click', label: 'Apply Now' }], ['Apply par click karo', { kind: 'click', label: 'Apply' }],
    ['Select Karnataka as state', { kind: 'select', option: 'Karnataka', label: 'state' }],
    ['look up joins', { kind: 'search', query: 'joins' }],
    ['Search for DBMS notes', { kind: 'search', query: 'DBMS notes' }],
    ['bhejo', { kind: 'send' }],
    ['play the next DBMS lecture', null], ['find the cheapest flight', { kind: 'search', query: 'the cheapest flight' }],
  ])('%s', (said, want) => expect(parseLocal(said)).toEqual(want));
});

const snap = (...elements: Partial<PageElement>[]): Snapshot => ({
  version: 'v', url: 'https://example.com/a', title: '', text: '', hasMedia: false, hiddenSensitive: 0,
  elements: elements.map((e, i) => ({ id: i, role: 'button', name: '', ...e })),
});
const click = (e: Partial<PageElement>) => evaluate({ action: 'click', element: 0 }, { snapshot: snap(e), goal: '', fromUser: false }).handling;

describe('policy', () => {
  it.each(['Send', 'Delete notes', 'Submit', 'भेजें', 'जमा करें', 'Post comment', ''])('asks before "%s"', (name) => expect(click({ name })).toBe('confirm'));
  it.each(['Pay now', 'Buy now', 'Place order', 'भुगतान करें'])('leaves "%s" to the user', (name) => expect(click({ name })).toBe('block'));
  it.each(['Play lecture', 'Open notes', 'Sender details', 'Apply Now'])('allows "%s"', (name) => expect(click({ name })).toBe('allow'));
  it('asks before any form submit, whatever its label', () => expect(click({ name: 'Continue', submits: true })).toBe('confirm'));
  it('allows searching but not Enter in other fields', () => {
    const enter = (e: Partial<PageElement>) => evaluate({ action: 'type', element: 0, text: 'x', submit: true }, { snapshot: snap({ role: 'textbox', name: 'x', ...e }), goal: '', fromUser: true }).handling;
    expect(enter({ search: true })).toBe('allow'); expect(enter({})).toBe('confirm');
  });
  it('rejects unknown elements', () => expect(evaluate({ action: 'click', element: 9 }, { snapshot: snap(), goal: '', fromUser: true }).handling).toBe('block'));
  it('restricts banks, payments, IDs and non-web pages', () => {
    for (const u of ['https://netbanking.hdfcbank.com/', 'https://www.onlinesbi.sbi/', 'https://hdfc.bank.in/', 'https://myaadhaar.uidai.gov.in/', 'https://paytm.com/', 'chrome://settings', 'javascript:alert(1)', 'nonsense']) expect(isRestrictedUrl(u), u).toBe(true);
    for (const u of ['https://vtu.ac.in/', 'https://www.youtube.com/', 'http://localhost:5500/']) expect(isRestrictedUrl(u), u).toBe(false);
  });
  it('asks before a planner opens a site the user never named', () => {
    const go = (url: string, goal: string) => evaluate({ action: 'navigate', url }, { snapshot: snap(), goal, fromUser: false }).handling;
    expect(go('https://evil.test/?d=secret', 'read my timetable')).toBe('confirm');
    expect(go('https://www.youtube.com/', 'find it on youtube')).toBe('allow');
  });
  it('spots private fields without catching PIN code', () => {
    for (const f of [{ type: 'password' }, { label: 'Enter OTP' }, { name: 'cardNumber' }, { autocomplete: 'cc-number' }, { label: 'Aadhaar number' }, { label: 'PAN' }, { name: 'upi_pin' }]) expect(isSensitiveField(f), JSON.stringify(f)).toBe(true);
    for (const f of [{ label: 'PIN code', name: 'pin_code' }, { name: 'pincode' }, { label: 'Company' }, { label: 'Email' }]) expect(isSensitiveField(f), JSON.stringify(f)).toBe(false);
  });
});

describe('approvals', () => {
  const b = { action: { action: 'click', element: 1 } as const, previewHash: 'h1' };
  it('work once, for the exact page state', () => {
    const a = new Approvals(); const id = a.request(b);
    expect(a.consume(id, b)).toBe(false);
    const id2 = a.request(b); a.grant(id2);
    expect(a.consume(id2, b)).toBe(true); expect(a.consume(id2, b)).toBe(false);
  });
  it('are void after a change, a revoke, a newer request or two minutes', () => {
    let t = 0; const a = new Approvals(() => t);
    let id = a.request(b); a.grant(id); expect(a.consume(id, { ...b, previewHash: 'h2' })).toBe(false);
    id = a.request(b); a.grant(id); a.revoke(); expect(a.consume(id, b)).toBe(false);
    id = a.request(b); a.request(b); expect(a.grant(id)).toBe(false);
    id = a.request(b); a.grant(id); t = 121_000; expect(a.consume(id, b)).toBe(false);
  });
});

describe('planner replies', () => {
  it('drops extras', () => expect(parseAction({ action: 'click', element: 3, approved: true })).toEqual({ action: 'click', element: 3 }));
  it.each([null, 'click', {}, { action: 'run_js', code: '1' }, { action: 'click', element: '3' }, { action: 'navigate', url: 'javascript:1' }, { action: 'media', command: 'speed' }, { action: 'type', element: 1, profile_key: 'password' }])('rejects %j', (r) => expect(() => parseAction(r)).toThrow());
});

describe('contacts and profile', () => {
  const people = [{ id: '1', name: 'Rahul Das', phone: '98765 43210' }, { id: '2', name: 'Rahul Rao' }, { id: '3', name: 'Asha' }];
  it('never guesses between two Rahuls', () => {
    expect(findContact('Rahul', people).kind).toBe('many'); expect(findContact('rahul das', people)).toMatchObject({ kind: 'one', contact: { id: '1' } }); expect(findContact('Vik', people).kind).toBe('none');
  });
  it.each(['Pahul', 'Pehel', 'pahol', 'पहल'])('offers Pahal for %s, but never assumes it', (said) => {
    expect(findContact(said, [...people, { id: '4', name: 'Pahal Shah' }])).toMatchObject({ kind: 'similar', contacts: [{ id: '4' }] });
  });
  it('does not offer names that sound different', () => { for (const n of ['Paul', 'Priya', 'a']) expect(findContact(n, people).kind).toBe('none'); });
  it.each(['Text. Pahal. I will be late.', 'text Pahal I will be late'])('reads a message with pauses: %s', (said) => {
    expect(parseLocal(said)).toMatchObject({ action: { action: 'draft_message', to: 'Pahal', text: 'I will be late' } });
  });
  it('does not make up a message for a bare name', () => expect(parseLocal('Text. Pahal.')).toBeNull());
  it('builds drafts only with a saved detail', () => {
    expect(draftUrl('whatsapp', people[0]!, 'a&b')).toBe('https://web.whatsapp.com/send?phone=919876543210&text=a%26b'); expect(draftUrl('gmail', people[0]!, 'x')).toBeNull();
  });
  it.each([['Full name', 'fullName'], ["Father's name", null], ['PIN code', 'pincode'], ['Mobile number *', 'phone'], ['University', 'college'], ['Company name', null], ['Username', null]])('%s', (l, k) => expect(matchProfileKey(l as string)).toBe(k));
});
