import { describe, expect, it } from 'vitest';
import { buildMime, firstOverlap, grantedScopes, nameFromEmail, pickMeeting, type CalendarEvent } from '../src/google';

const NOW = Date.parse('2026-11-29T10:00:00+09:00');
const at = (minutes: number) => new Date(NOW + minutes * 60000).toISOString();
const ev = (summary: string, from: number, to: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  summary, start: { dateTime: at(from) }, end: { dateTime: at(to) }, ...extra,
});

describe('pickMeeting', () => {
  it('prefers the meeting happening now, most recently started first', () => {
    const m = pickMeeting([ev('Ended', -90, -30), ev('All hands', -50, 30), ev('Pricing sync', -10, 20), ev('Next', 10, 40)], NOW);
    expect(m?.title).toBe('Pricing sync');
  });
  it('falls back to the meeting that ended most recently within 2h', () => {
    expect(pickMeeting([ev('Old', -300, -200), ev('Morning', -110, -80), ev('Standup', -45, -15), ev('Next', 10, 40)], NOW)?.title).toBe('Standup');
  });
  it('then to the next meeting starting within 30 minutes', () => {
    expect(pickMeeting([ev('Old', -300, -200), ev('Later', 25, 60), ev('Soon', 5, 30), ev('Far', 45, 90)], NOW)?.title).toBe('Soon');
  });
  it('returns null when nothing is close', () => {
    expect(pickMeeting([ev('Old', -300, -121), ev('Far', 31, 90)], NOW)).toBeNull();
    expect(pickMeeting([], NOW)).toBeNull();
  });
  it('ignores cancelled and all-day events', () => {
    const allDay: CalendarEvent = { summary: 'Holiday', start: {}, end: {} };
    expect(pickMeeting([allDay, ev('Cancelled', -10, 20, { status: 'cancelled' })], NOW)).toBeNull();
  });
  it('lists other attendees with a name and lower-cased email', () => {
    const m = pickMeeting(
      [ev('Pricing sync', -10, 20, {
        attendees: [
          { email: 'me@acme.co', self: true },
          { email: 'Mina@Acme.co', displayName: 'Mina Park' },
          { email: 'jun.lee@acme.co' },
          { email: 'room-4@resource.calendar.google.com', resource: true },
        ],
      })],
      NOW,
    );
    expect(m?.attendees).toEqual([{ name: 'Mina Park', email: 'mina@acme.co' }, { name: 'Jun Lee', email: 'jun.lee@acme.co' }]);
  });
});

describe('nameFromEmail', () => {
  it('turns a local part into a capitalised name', () => {
    expect(nameFromEmail('mina@acme.co')).toBe('Mina');
    expect(nameFromEmail('daniel.kim-park_2@acme.co')).toBe('Daniel Kim Park');
    expect(nameFromEmail('42@acme.co')).toBe('42@acme.co');
  });
});

describe('grantedScopes', () => {
  const CAL = 'https://www.googleapis.com/auth/calendar.events';
  const MAIL = 'https://www.googleapis.com/auth/gmail.compose';
  it('reads what the user ticked on the granular consent screen', () => {
    expect(grantedScopes(`openid email ${CAL} ${MAIL}`)).toEqual({ calendar: true, gmail: true });
    expect(grantedScopes(`openid ${MAIL} https://www.googleapis.com/auth/userinfo.email`)).toEqual({ calendar: false, gmail: true });
    expect(grantedScopes(`${CAL} openid`)).toEqual({ calendar: true, gmail: false });
    expect(grantedScopes('openid email')).toEqual({ calendar: false, gmail: false });
  });
  it('treats a response without a scope field as fully granted', () => {
    expect(grantedScopes(undefined)).toEqual({ calendar: true, gmail: true });
  });
});

describe('firstOverlap', () => {
  const slot = [NOW, NOW + 30 * 60000] as const;
  it('names the event that already occupies the slot', () => {
    expect(firstOverlap([ev('Before', -60, 0), ev('Design sync', 15, 45), ev('After', 30, 60)], ...slot)).toBe('Design sync');
    expect(firstOverlap([ev('', -10, 10)], ...slot)).toBe('another event');
  });
  it('ignores touching, cancelled, free, declined and all-day events', () => {
    const events = [
      ev('Before', -60, 0),
      ev('After', 30, 60),
      ev('Cancelled', 0, 30, { status: 'cancelled' }),
      ev('Focus time', 0, 30, { transparency: 'transparent' }),
      ev('Declined', 0, 30, { attendees: [{ email: 'me@acme.co', self: true, responseStatus: 'declined' }] }),
      { summary: 'Holiday', start: {}, end: {} },
    ];
    expect(firstOverlap(events, ...slot)).toBeNull();
  });
});

describe('buildMime', () => {
  it('encodes subject and body as UTF-8', () => {
    const mime = buildMime({ to: ['mina@acme.co', 'jun@acme.co'], subject: '가격 검토', body: 'Hi Mina,\nDeck attached.' });
    const [head, body] = mime.split('\r\n\r\n');
    expect(head).toContain('To: mina@acme.co, jun@acme.co');
    const subject = /Subject: =\?UTF-8\?B\?(.+)\?=/.exec(head!)![1]!;
    expect(new TextDecoder().decode(Uint8Array.from(atob(subject), (ch) => ch.charCodeAt(0)))).toBe('가격 검토');
    expect(atob(body!.replace(/\r\n/g, ''))).toBe('Hi Mina,\nDeck attached.');
  });
  it('omits the To header without recipients', () => {
    expect(buildMime({ to: [], subject: 's', body: 'b' })).not.toContain('To:');
  });
});
