// Speech -> text -> action card.
// Privacy model: audio is forwarded to the STT provider in-flight and never stored. The transcript
// is returned to the caller for display but is not persisted; only the resulting card is kept.
import Anthropic from '@anthropic-ai/sdk';
import { errorText, randomHex, type Env } from './env';
import type { Card, Item, Meeting } from './types';

export const MAX_ITEMS = 3;
export const LINE_MAX = 42;
export const DETAIL_MAX = 90;
const DEFAULT_EVENT_MIN = 30;

// ---------- time helpers (pure) ----------

const ISO_LOCAL = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?/;
const ISO_OFFSET = /([+-]\d\d:\d\d|Z)$/;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');

export const offsetOf = (iso: string) => {
  const m = ISO_OFFSET.exec(iso)?.[1];
  return !m || m === 'Z' ? '+00:00' : m;
};

const offsetMinutes = (offset: string) => {
  const sign = offset.startsWith('-') ? -1 : 1;
  return sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
};

/** Formats an instant as local ISO time in a fixed UTC offset, e.g. 2026-12-03T15:00:00+09:00. */
export function formatWithOffset(ms: number, offset: string): string {
  const d = new Date(ms + offsetMinutes(offset) * 60000);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${offset}`
  );
}

/** Current local time in an IANA zone as ISO with offset. Falls back to UTC for unknown zones. */
export function localIso(ms: number, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(ms);
    const p = (type: string) => Number(parts.find((x) => x.type === type)?.value);
    const asUtc = Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'), p('second'));
    const minutes = Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
    const offset = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
    return formatWithOffset(ms, offset);
  } catch {
    return formatWithOffset(ms, '+00:00');
  }
}

/** Client clock from X-Rewind-Now when well-formed, otherwise derived from the time zone. */
export function resolveNow(header: string | undefined, tz: string, ms = Date.now()): string {
  return header && ISO_LOCAL.test(header) && ISO_OFFSET.test(header) && !Number.isNaN(Date.parse(header))
    ? header
    : localIso(ms, tz);
}

export function weekdayOf(iso: string): string {
  const m = ISO_LOCAL.exec(iso);
  if (!m) return '';
  return WEEKDAYS[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()] ?? '';
}

/** Normalises a model-produced datetime to ISO with offset ('' when unusable). */
export function withOffset(value: string, nowIso: string): string {
  const v = value.trim();
  if (!ISO_LOCAL.test(v)) return '';
  const iso = ISO_OFFSET.test(v) ? v : v + offsetOf(nowIso);
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : formatWithOffset(ms, offsetOf(iso));
}

// ---------- card validation / clamping (pure) ----------

export function clamp(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('').trimEnd() + '…';
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
export const emailsIn = (text: string) => (text.match(EMAIL) ?? []).map((e) => e.toLowerCase());

/** What the model returns per item: one flat shape, '' / [] for fields that do not apply. */
export interface RawItem {
  id: string;
  kind: string;
  line: string;
  detail: string;
  title: string;
  start: string;
  end: string;
  due: string;
  emails: string[];
  subject: string;
  body: string;
  notes: string;
}

export interface NormalizeContext {
  nowIso: string;
  /** Lower-cased addresses the card may use: meeting attendees + addresses literally in the text. */
  allowedEmails: Iterable<string>;
  /** Ids that may be kept (edits); anything else gets a fresh id. */
  keepIds?: Iterable<string>;
  newId?: () => string;
}

export function normalizeItems(raw: unknown, ctx: NormalizeContext): Item[] {
  const allowed = new Set([...ctx.allowedEmails].map((e) => e.toLowerCase()));
  const keep = new Set(ctx.keepIds ?? []);
  const used = new Set<string>();
  const newId = ctx.newId ?? (() => randomHex(3));
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const emails = (v: unknown) => [
    ...new Set((Array.isArray(v) ? v : []).map((e) => str(e).toLowerCase()).filter((e) => allowed.has(e))),
  ];

  const items: Item[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (items.length >= MAX_ITEMS) break;
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Partial<Record<keyof RawItem, unknown>>;
    const rawId = str(r.id);
    const id = keep.has(rawId) && !used.has(rawId) ? rawId : newId();
    const base = { id, included: true, detail: clamp(str(r.detail), DETAIL_MAX) };
    const line = (fallback: string) => clamp(str(r.line) || fallback, LINE_MAX);
    const title = str(r.title);

    if (r.kind === 'calendar') {
      const start = withOffset(str(r.start), ctx.nowIso);
      if (!title || !start) continue;
      const startMs = Date.parse(start);
      const endIso = withOffset(str(r.end), ctx.nowIso);
      const end =
        endIso && Date.parse(endIso) > startMs
          ? endIso
          : formatWithOffset(startMs + DEFAULT_EVENT_MIN * 60000, offsetOf(start));
      items.push({ ...base, kind: 'calendar', line: line(title), payload: { title, start, end, attendees: emails(r.emails) } });
    } else if (r.kind === 'gmail') {
      const subject = str(r.subject) || title;
      const body = str(r.body);
      if (!subject || !body) continue;
      items.push({ ...base, kind: 'gmail', line: line(`Email: ${subject}`), payload: { to: emails(r.emails), subject, body } });
    } else if (r.kind === 'notion') {
      if (!title) continue;
      const due = /^\d{4}-\d\d-\d\d/.exec(str(r.due))?.[0];
      const notes = str(r.notes);
      items.push({
        ...base,
        kind: 'notion',
        line: line(`Task: ${title}`),
        payload: { title, ...(due ? { due } : {}), ...(notes ? { notes } : {}) },
      });
    } else continue;
    used.add(id);
  }
  return items;
}

/** Flattens a stored item back into the shape the model edits. */
export function toRaw(item: Item): RawItem {
  const raw: RawItem = {
    id: item.id, kind: item.kind, line: item.line, detail: item.detail,
    title: '', start: '', end: '', due: '', emails: [], subject: '', body: '', notes: '',
  };
  if (item.kind === 'calendar') {
    Object.assign(raw, { title: item.payload.title, start: item.payload.start, end: item.payload.end, emails: item.payload.attendees });
  } else if (item.kind === 'gmail') {
    Object.assign(raw, { emails: item.payload.to, subject: item.payload.subject, body: item.payload.body });
  } else {
    Object.assign(raw, { title: item.payload.title, due: item.payload.due ?? '', notes: item.payload.notes ?? '' });
  }
  return raw;
}

const cardEmails = (card: Card) =>
  card.items.flatMap((i) => (i.kind === 'calendar' ? i.payload.attendees : i.kind === 'gmail' ? i.payload.to : []));

// ---------- STT (Deepgram) ----------

export async function transcribe(env: Env, pcm: ArrayBuffer, keyterms: string[] = []): Promise<string> {
  if (!env.DEEPGRAM_API_KEY) throw new Error('Speech-to-text is not configured');
  const attempt = async (language: string) => {
    const q = new URLSearchParams({
      model: 'nova-3', language, encoding: 'linear16', sample_rate: '16000', channels: '1', smart_format: 'true',
    });
    for (const term of keyterms.slice(0, 20)) q.append('keyterm', term);
    // URLSearchParams encodes spaces as "+"; Deepgram keyterms want %20.
    const res = await fetch(`https://api.deepgram.com/v1/listen?${q.toString().replace(/\+/g, '%20')}`, {
      method: 'POST',
      headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/octet-stream' },
      body: pcm,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Speech-to-text failed (${res.status})`);
    const data = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    return data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? '';
  };
  try {
    return await attempt('multi');
  } catch (e) {
    console.warn('stt: multi failed, retrying with en:', errorText(e));
    return attempt('en');
  }
}

/** Attendee names (full + first) used to bias STT towards the people in the meeting. */
export const keytermsFor = (meeting: Meeting | null) => [
  ...new Set((meeting?.attendees ?? []).flatMap((a) => [a.name, a.name.split(/\s+/)[0] ?? '']).filter((n) => n.length > 1)),
];

// ---------- LLM (Claude) ----------

// Byte-stable so the prompt cache holds: everything that varies goes into the user message.
const SYSTEM = `You turn something a person just heard or read into concrete actions for Rewind, an app on smart glasses. The user reviews your actions on a tiny heads-up display and confirms with one tap, so each action must be something they clearly want done.

Input tags:
<now> current local time with UTC offset, weekday and IANA time zone.
<meeting> the calendar meeting the user is in or just left, with attendees as "Name <email>", or "none".
<source> "rewind" = speech-to-text of the last 30 seconds of live conversation (expect recognition errors and misspelled names); "telegram" = a message the user forwarded to the bot.
<text> the transcript or message.
<card>, <correction>, <target> only when the user is correcting a card you produced earlier.

Action kinds:
- calendar: schedule a meeting, call or event. Fill title, start, end, emails (attendees).
- gmail: draft an email. It is saved as a draft and never sent. Fill emails (recipients), subject, body.
- notion: a task for the user. Fill title, due (YYYY-MM-DD or ""), notes ("" if none).
Fields that do not apply to a kind are "" (or [] for emails).

Rules:
- Return at most 3 items and prefer fewer. Only include what was actually agreed, requested or promised. If nothing is actionable return an empty items array.
- Dates: resolve relative expressions against <now>. A bare weekday means its next occurrence after today. start and end are ISO 8601 with the same UTC offset as <now>, e.g. 2026-12-03T15:00:00+09:00. If no duration was mentioned the event lasts 30 minutes. If a day was given without a time, use 10:00.
- Emails: never invent or guess an address. emails may only contain addresses of <meeting> attendees or addresses that literally appear in <text> or <correction>. Match spoken names to attendees even when the transcript misspells them. If a person has no known address, leave emails without them and keep their name in the title or body.
- line: at most 42 characters, one glanceable line. calendar: "Thu 3:00 PM Pricing review w/ Mina". gmail: "Email Mina: pricing deck". notion: "Task: Send deck by Wed".
- detail: at most 90 characters, a second line with facts that were actually said (who, how long, the gist of the email, task context). Only state what is known; never say that something is unknown or missing.
- title: short, no trailing punctuation. Use attendee names as spelled in <meeting>.
- gmail body: plain text written in the first person as the user, 2 to 4 short sentences, ready to send, no placeholders, no signature name. Drafts carry no files, so never write that something is attached.
- Never mention the transcript, recognition errors, uncertainty or missing information (such as an unknown address) in any field. Silently use the most plausible reading. notes is "" unless the conversation gave extra facts worth keeping.
- Write in the language of <text>; use English when unsure.
- id: "" for new items.

Corrections: when <card> is present, apply <correction> to it and return the complete resulting items. Keep the id and every untouched field of items that remain, drop items the user removed, and keep line and detail consistent with the change. When <target> names an item id, the correction is about that item only.`;

const STRING = { type: 'string' } as const;
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'line', 'detail', 'title', 'start', 'end', 'due', 'emails', 'subject', 'body', 'notes'],
        properties: {
          id: STRING,
          kind: { type: 'string', enum: ['calendar', 'gmail', 'notion'] },
          line: STRING, detail: STRING, title: STRING, start: STRING, end: STRING, due: STRING,
          emails: { type: 'array', items: STRING },
          subject: STRING, body: STRING, notes: STRING,
        },
      },
    },
  },
};

async function callModel(env: Env, user: string): Promise<unknown> {
  if (!env.ANTHROPIC_API_KEY) throw new Error('The language model is not configured');
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20000 });
  const base = {
    max_tokens: 2000,
    system: [{ type: 'text' as const, text: SYSTEM, cache_control: { type: 'ephemeral' as const } }],
    messages: [{ role: 'user' as const, content: user }],
  };
  const format = { type: 'json_schema' as const, schema: SCHEMA };
  let message: Anthropic.Message;
  try {
    // Haiku 5.5 with thinking off + low effort is the only config that fits the ~2s budget.
    message = await client.messages.create({
      ...base, model: 'claude-haiku-5-5', thinking: { type: 'disabled' }, output_config: { effort: 'low', format },
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw e;
    if (!(e instanceof Anthropic.APIError)) throw e;
    console.warn('llm: haiku-5-5 failed, falling back to haiku-4-5:', e.status, errorText(e));
    message = await client.messages.create({ ...base, model: 'claude-haiku-4-5', output_config: { format } });
  }
  if (message.stop_reason !== 'end_turn') throw new Error(`The model stopped early (${message.stop_reason})`);
  const text = message.content.find((b) => b.type === 'text')?.text;
  if (!text) throw new Error('The model returned no text');
  return (JSON.parse(text) as { items?: unknown }).items;
}

const tag = (name: string, value: string) => `<${name}>\n${value.replaceAll(`</${name}>`, '')}\n</${name}>`;

function frame(now: { iso: string; tz: string }, meeting: Meeting | null): string[] {
  const people = meeting?.attendees.map((a) => `${a.name} <${a.email}>`).join(', ') || 'none listed';
  return [
    tag('now', `${now.iso} (${weekdayOf(now.iso)}), time zone ${now.tz}`),
    tag('meeting', meeting ? `${meeting.title}\n${meeting.start} to ${meeting.end}\nAttendees: ${people}` : 'none'),
  ];
}

export interface ExtractInput {
  source: Card['source'];
  text: string;
  title: string;
  meeting: Meeting | null;
  now: { iso: string; tz: string };
}

/** Text -> card, or null when nothing actionable was found. */
export async function extractCard(env: Env, input: ExtractInput): Promise<Card | null> {
  const user = [...frame(input.now, input.meeting), tag('source', input.source), tag('text', input.text)].join('\n');
  const items = normalizeItems(await callModel(env, user), {
    nowIso: input.now.iso,
    allowedEmails: [...(input.meeting?.attendees.map((a) => a.email) ?? []), ...emailsIn(input.text)],
  });
  if (!items.length) return null;
  return { id: randomHex(5), source: input.source, title: input.title, items, createdAt: Date.now() };
}

export interface EditInput {
  card: Card;
  correction: string;
  itemId?: string;
  meeting: Meeting | null;
  now: { iso: string; tz: string };
}

/** Applies a short correction to a card. The card is returned unchanged if the edit would empty it. */
export async function editCard(env: Env, input: EditInput): Promise<Card> {
  const { card } = input;
  const target = card.items.some((i) => i.id === input.itemId) ? input.itemId : undefined;
  const user = [
    ...frame(input.now, input.meeting),
    tag('source', card.source),
    tag('card', JSON.stringify({ items: card.items.map(toRaw) })),
    tag('correction', input.correction),
    ...(target ? [tag('target', target)] : []),
  ].join('\n');
  const items = normalizeItems(await callModel(env, user), {
    nowIso: input.now.iso,
    allowedEmails: [...(input.meeting?.attendees.map((a) => a.email) ?? []), ...cardEmails(card), ...emailsIn(input.correction)],
    keepIds: card.items.map((i) => i.id),
  });
  if (!items.length) return card;
  const before = new Map(card.items.map((i) => [i.id, i.included]));
  return { ...card, items: items.map((i) => ({ ...i, included: before.get(i.id) ?? true })) };
}
