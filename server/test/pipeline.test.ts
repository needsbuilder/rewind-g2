import { describe, expect, it } from 'vitest';
import { clamp, emailsIn, formatWithOffset, localIso, normalizeItems, resolveNow, toRaw, weekdayOf, withOffset, type RawItem } from '../src/pipeline';

const NOW = '2026-11-29T03:10:00+09:00';
const raw = (over: Partial<RawItem>): RawItem => ({
  id: '', kind: 'notion', line: '', detail: '', title: '', start: '', end: '', due: '', emails: [], subject: '', body: '', notes: '', ...over,
});
let n = 0;
const ctx = (allowed: string[] = [], keepIds: string[] = []) => ({ nowIso: NOW, allowedEmails: allowed, keepIds, newId: () => `new${++n}` });

describe('time helpers', () => {
  it('formats an instant in a fixed offset', () => {
    expect(formatWithOffset(Date.parse('2026-12-03T06:00:00Z'), '+09:00')).toBe('2026-12-03T15:00:00+09:00');
    expect(formatWithOffset(Date.parse('2026-12-03T06:00:00Z'), '-05:30')).toBe('2026-12-03T00:30:00-05:30');
  });
  it('derives local time from an IANA zone', () => {
    const ms = Date.parse('2026-11-28T18:10:00Z');
    expect(localIso(ms, 'Asia/Seoul')).toBe('2026-11-29T03:10:00+09:00');
    expect(localIso(ms, 'America/New_York')).toBe('2026-11-28T13:10:00-05:00');
    expect(localIso(ms, 'Not/AZone')).toBe('2026-11-28T18:10:00+00:00');
  });
  it('prefers a well-formed client clock', () => {
    expect(resolveNow(NOW, 'UTC')).toBe(NOW);
    expect(resolveNow('yesterday', 'Asia/Seoul', Date.parse('2026-11-28T18:10:00Z'))).toBe('2026-11-29T03:10:00+09:00');
    expect(resolveNow('2026-11-29T03:10:00', 'UTC', 0)).toBe('1970-01-01T00:00:00+00:00');
  });
  it('names the local weekday', () => {
    expect(weekdayOf(NOW)).toBe('Sunday');
    expect(weekdayOf('2026-12-03T23:30:00-08:00')).toBe('Thursday');
  });
  it('adds the client offset to naive datetimes and rejects junk', () => {
    expect(withOffset('2026-12-03T15:00:00', NOW)).toBe('2026-12-03T15:00:00+09:00');
    expect(withOffset('2026-12-03T15:00', NOW)).toBe('2026-12-03T15:00:00+09:00');
    expect(withOffset('2026-12-03T06:00:00Z', NOW)).toBe('2026-12-03T06:00:00+00:00');
    expect(withOffset('next Thursday', NOW)).toBe('');
    expect(withOffset('2026-13-45T99:00:00', NOW)).toBe('');
  });
});

describe('clamp / emails', () => {
  it('collapses whitespace and truncates with an ellipsis', () => {
    expect(clamp('  a \n b  ', 10)).toBe('a b');
    const out = clamp('Thu 3:00 PM Pricing review with Mina and the whole team', 42);
    expect(Array.from(out).length).toBeLessThanOrEqual(42);
    expect(out.startsWith('Thu 3:00 PM Pricing review with Mina')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
  });
  it('finds literal addresses', () => {
    expect(emailsIn('ping Jun.Lee@Acme.co and x@y.io.')).toEqual(['jun.lee@acme.co', 'x@y.io']);
  });
});

describe('normalizeItems', () => {
  it('keeps at most three items', () => {
    const items = normalizeItems(Array.from({ length: 5 }, (_, i) => raw({ title: `Task ${i}` })), ctx());
    expect(items.map((i) => i.payload)).toEqual([{ title: 'Task 0' }, { title: 'Task 1' }, { title: 'Task 2' }]);
  });
  it('builds a calendar item with a default 30 minute length and only known attendees', () => {
    const [item] = normalizeItems(
      [raw({ kind: 'calendar', title: 'Pricing review', line: 'Thu 3:00 PM Pricing review w/ Mina', start: '2026-12-03T15:00:00', emails: ['Mina@acme.co', 'invented@acme.co'] })],
      ctx(['mina@acme.co']),
    );
    expect(item).toMatchObject({
      kind: 'calendar',
      included: true,
      line: 'Thu 3:00 PM Pricing review w/ Mina',
      payload: { title: 'Pricing review', start: '2026-12-03T15:00:00+09:00', end: '2026-12-03T15:30:00+09:00', attendees: ['mina@acme.co'] },
    });
  });
  it('replaces an end that is not after the start', () => {
    const [item] = normalizeItems([raw({ kind: 'calendar', title: 'Sync', start: '2026-12-03T15:00:00+09:00', end: '2026-12-03T14:00:00+09:00' })], ctx());
    expect(item?.kind === 'calendar' && item.payload.end).toBe('2026-12-03T15:30:00+09:00');
  });
  it('drops items that cannot be executed', () => {
    const items = normalizeItems(
      [
        raw({ kind: 'calendar', title: 'No time' }),
        raw({ kind: 'gmail', subject: 'No body' }),
        raw({ kind: 'notion' }),
        raw({ kind: 'sms', title: 'Unknown kind' }),
        null,
        'text',
      ],
      ctx(),
    );
    expect(items).toEqual([]);
    expect(normalizeItems(undefined, ctx())).toEqual([]);
  });
  it('clamps HUD text and falls back to a generated line', () => {
    const [item] = normalizeItems([raw({ kind: 'gmail', subject: 'A very long subject about the pricing deck we discussed', body: 'Hi', detail: 'x'.repeat(200) })], ctx());
    expect(Array.from(item!.line).length).toBeLessThanOrEqual(42);
    expect(item!.line.startsWith('Email: A very long')).toBe(true);
    expect(Array.from(item!.detail)).toHaveLength(90);
  });
  it('keeps known ids on edit and assigns new ones otherwise', () => {
    const items = normalizeItems([raw({ id: 'a1', title: 'Keep' }), raw({ id: 'a1', title: 'Duplicate id' }), raw({ id: 'zz', title: 'Unknown id' })], ctx([], ['a1']));
    expect(items[0]!.id).toBe('a1');
    expect(items[1]!.id).toMatch(/^new/);
    expect(items[2]!.id).toMatch(/^new/);
  });
  it('normalises notion due dates', () => {
    const [a, b] = normalizeItems([raw({ title: 'Send deck', due: '2026-12-02T00:00:00+09:00', notes: 'v2' }), raw({ title: 'Later', due: 'soon' })], ctx());
    expect(a!.payload).toEqual({ title: 'Send deck', due: '2026-12-02', notes: 'v2' });
    expect(b!.payload).toEqual({ title: 'Later' });
  });
  it('round-trips through the flat model shape', () => {
    const input = [
      raw({ kind: 'calendar', title: 'Sync', line: 'Sync', start: '2026-12-03T15:00:00+09:00', end: '2026-12-03T16:00:00+09:00', emails: ['a@b.co'] }),
      raw({ kind: 'gmail', line: 'Email A', subject: 'Deck', body: 'Here it is.', emails: ['a@b.co'] }),
      raw({ kind: 'notion', line: 'Task', title: 'Send deck', due: '2026-12-02' }),
    ];
    const first = normalizeItems(input, ctx(['a@b.co']));
    const again = normalizeItems(first.map(toRaw), ctx(['a@b.co'], first.map((i) => i.id)));
    expect(again).toEqual(first);
  });
});
