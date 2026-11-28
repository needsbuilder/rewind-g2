// Google OAuth + Calendar (events) + Gmail (drafts only; this app never sends mail).
import { api, type Env } from './env';
import type { CalendarPayload, GmailPayload, Meeting } from './types';

const SCOPES = 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/gmail.compose';
const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/drafts';

export interface GoogleAuth {
  email: string;
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
  /** What the user ticked on Google's consent screen. Missing on auths stored before this existed = granted. */
  calendar?: boolean;
  gmail?: boolean;
}

/** Thrown when the user finished the consent screen but left every permission unticked. */
export class ConsentError extends Error {}

/** Google's consent screen is granular: reads which of our two permissions were actually granted. */
export function grantedScopes(scope: string | undefined): { calendar: boolean; gmail: boolean } {
  if (scope === undefined) return { calendar: true, gmail: true };
  const granted = scope.split(/\s+/);
  return {
    calendar: granted.some((s) => s.endsWith('/auth/calendar.events') || s.endsWith('/auth/calendar')),
    gmail: granted.some((s) => s.endsWith('/auth/gmail.compose') || s.endsWith('/auth/gmail.modify') || s === 'https://mail.google.com/'),
  };
}

export const googleConfigured = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const redirectUri = (base: string) => `${base}/oauth/google/callback`;

export function googleAuthUrl(env: Env, base: string, state: string): string {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirectUri(base),
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    hl: 'en',
    state,
  })}`;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

const tokenRequest = (env: Env, params: Record<string, string>) =>
  api<TokenResponse>('Google token', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID ?? '', client_secret: env.GOOGLE_CLIENT_SECRET ?? '', ...params }),
  });

const b64url = (bytes: Uint8Array) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export async function googleExchange(env: Env, base: string, code: string): Promise<GoogleAuth> {
  const t = await tokenRequest(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(base) });
  if (!t.refresh_token) throw new Error('Google did not return a refresh token');
  const scopes = grantedScopes(t.scope);
  if (!scopes.calendar && !scopes.gmail) {
    throw new ConsentError('Google connected without Calendar or Gmail. Tap Connect again and tick both boxes.');
  }
  // The id_token comes straight from Google over TLS, so its payload is trusted without signature checks.
  const payload = t.id_token?.split('.')[1] ?? '';
  const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')) || '{}') as { email?: string };
  return {
    email: claims.email ?? 'Google account',
    refreshToken: t.refresh_token,
    accessToken: t.access_token,
    expiresAt: Date.now() + t.expires_in * 1000,
    ...scopes,
  };
}

/** Returns auth with a valid access token, refreshing when it is about to expire. */
export async function googleFresh(env: Env, auth: GoogleAuth): Promise<GoogleAuth> {
  if (auth.expiresAt > Date.now() + 60000) return auth;
  const t = await tokenRequest(env, { grant_type: 'refresh_token', refresh_token: auth.refreshToken });
  return { ...auth, accessToken: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
}

const authed = (token: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
});

// ---------- Calendar ----------

export interface CalendarEvent {
  status?: string;
  transparency?: string;
  summary?: string;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  attendees?: { email?: string; displayName?: string; self?: boolean; resource?: boolean; responseStatus?: string }[];
}

/** "mina.park@acme.co" -> "Mina Park": a readable name for attendees the calendar lists without one. */
export const nameFromEmail = (email: string) =>
  email
    .split('@')[0]!
    .split(/[._+\-\d]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ') || email;

const RECENT_MS = 2 * 60 * 60 * 1000;
const SOON_MS = 30 * 60 * 1000;

/** The meeting to ground on: one happening now, else one that ended within 2h, else one starting within 30min. */
export function pickMeeting(events: CalendarEvent[], now: number): Meeting | null {
  const timed = events
    .filter((e) => e.status !== 'cancelled' && e.start?.dateTime && e.end?.dateTime)
    .map((e) => ({ e, start: Date.parse(e.start!.dateTime!), end: Date.parse(e.end!.dateTime!) }))
    .filter((x) => !Number.isNaN(x.start) && !Number.isNaN(x.end));
  const latest = <T,>(list: T[], key: (x: T) => number) => [...list].sort((a, b) => key(b) - key(a))[0];
  const chosen =
    latest(timed.filter((x) => x.start <= now && now < x.end), (x) => x.start) ??
    latest(timed.filter((x) => x.end <= now && now - x.end <= RECENT_MS), (x) => x.end) ??
    latest(timed.filter((x) => x.start > now && x.start - now <= SOON_MS), (x) => -x.start);
  if (!chosen) return null;
  const { e } = chosen;
  return {
    title: e.summary?.trim() || 'Untitled meeting',
    start: e.start!.dateTime!,
    end: e.end!.dateTime!,
    attendees: (e.attendees ?? [])
      .filter((a) => a.email && !a.self && !a.resource)
      .map((a) => ({ name: a.displayName?.trim() || nameFromEmail(a.email!), email: a.email!.toLowerCase() })),
  };
}

export async function currentMeeting(token: string, now = Date.now()): Promise<Meeting | null> {
  const q = new URLSearchParams({
    timeMin: new Date(now - RECENT_MS).toISOString(),
    timeMax: new Date(now + SOON_MS).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '25',
  });
  const data = await api<{ items?: CalendarEvent[] }>('Calendar', `${CALENDAR}?${q}`, authed(token));
  return pickMeeting(data.items ?? [], now);
}

/** Title of the first timed, busy event that overlaps [startMs, endMs), or null when the slot is free. */
export function firstOverlap(events: CalendarEvent[], startMs: number, endMs: number): string | null {
  const hit = events.find((e) => {
    if (e.status === 'cancelled' || e.transparency === 'transparent' || !e.start?.dateTime || !e.end?.dateTime) return false;
    if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return false;
    return Date.parse(e.start.dateTime) < endMs && Date.parse(e.end.dateTime) > startMs;
  });
  return hit ? hit.summary?.trim() || 'another event' : null;
}

/** What is already on the user's calendar in that slot, if anything. */
export async function busyAt(token: string, start: string, end: string): Promise<string | null> {
  const q = new URLSearchParams({
    timeMin: new Date(start).toISOString(),
    timeMax: new Date(end).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '10',
  });
  const data = await api<{ items?: CalendarEvent[] }>('Calendar', `${CALENDAR}?${q}`, authed(token));
  return firstOverlap(data.items ?? [], Date.parse(start), Date.parse(end));
}

/** Creates the event under a caller-chosen id (base32hex, 5+ chars); if that id already exists, returns the existing event. */
export async function insertEvent(token: string, p: CalendarPayload, id: string): Promise<{ id: string; url?: string }> {
  type Created = { id: string; htmlLink?: string };
  const ev = await api<Created>(
    'Calendar',
    `${CALENDAR}?sendUpdates=none`,
    authed(token, {
      method: 'POST',
      body: JSON.stringify({
        id,
        summary: p.title,
        description: 'Created by Rewind',
        start: { dateTime: p.start },
        end: { dateTime: p.end },
        attendees: p.attendees.map((email) => ({ email })),
      }),
    }),
  ).catch((e) => {
    if (!String(e).includes('Calendar 409:')) throw e;
    return api<Created>('Calendar', `${CALENDAR}/${id}`, authed(token));
  });
  return { id: ev.id, url: ev.htmlLink };
}

export const deleteEvent = (token: string, id: string) =>
  api('Calendar', `${CALENDAR}/${encodeURIComponent(id)}?sendUpdates=none`, authed(token, { method: 'DELETE' }));

// ---------- Gmail ----------

const utf8b64 = (text: string) => {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
};

/** RFC 822 message with UTF-8 safe subject and body. */
export function buildMime(p: GmailPayload): string {
  return [
    ...(p.to.length ? [`To: ${p.to.join(', ')}`] : []),
    `Subject: =?UTF-8?B?${utf8b64(p.subject.replace(/[\r\n]+/g, ' '))}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    utf8b64(p.body).replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n');
}

export async function createDraft(token: string, p: GmailPayload, account: string): Promise<{ id: string; url: string }> {
  const draft = await api<{ id: string; message?: { id?: string } }>(
    'Gmail',
    GMAIL,
    authed(token, { method: 'POST', body: JSON.stringify({ message: { raw: b64url(new TextEncoder().encode(buildMime(p))) } }) }),
  );
  const compose = draft.message?.id ? `?compose=${draft.message.id}` : '';
  return { id: draft.id, url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#drafts${compose}` };
}

export const deleteDraft = (token: string, id: string) =>
  api('Gmail', `${GMAIL}/${encodeURIComponent(id)}`, authed(token, { method: 'DELETE' }));
