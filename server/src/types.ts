// Shared contract between server/ and app/. Keep names identical on both sides.

export type ItemKind = 'calendar' | 'gmail' | 'notion';

export interface CalendarPayload {
  title: string;
  start: string; // ISO 8601 with offset
  end: string; // ISO 8601 with offset
  attendees: string[]; // emails
}
export interface GmailPayload {
  to: string[]; // emails
  subject: string;
  body: string;
}
export interface NotionPayload {
  title: string;
  due?: string; // ISO date, YYYY-MM-DD
  notes?: string;
}

interface ItemBase {
  id: string;
  line: string; // <= 42 chars, HUD one-liner
  detail: string; // <= 90 chars
  included: boolean;
  /** Set by the server when the user's real account disagrees, e.g. "Overlaps: Design sync". */
  warn?: string;
}
export type Item =
  | (ItemBase & { kind: 'calendar'; payload: CalendarPayload })
  | (ItemBase & { kind: 'gmail'; payload: GmailPayload })
  | (ItemBase & { kind: 'notion'; payload: NotionPayload });

export interface Card {
  id: string;
  source: 'rewind' | 'telegram';
  title: string; // meeting title or "Telegram · <sender>"
  items: Item[];
  createdAt: number; // ms epoch
}

export type JobStatus = 'queued' | 'committed' | 'undone' | 'reverted' | 'failed';
export interface JobResult {
  itemId: string;
  kind: ItemKind;
  ok: boolean;
  url?: string;
  error?: string;
  skipped?: string; // "Connect Google" | "Connect Notion" | "Allow Calendar in Google" | "Allow Gmail in Google"
}
export interface Job {
  cardId: string;
  status: JobStatus;
  commitAt: number; // ms epoch
  results: JobResult[];
}

export interface Attendee {
  name: string;
  email: string;
}
export interface Meeting {
  title: string;
  start: string;
  end: string;
  attendees: Attendee[];
}

export interface RegisterResponse {
  deviceId: string;
  deviceToken: string;
  pairCode: string;
  botUsername: string;
  deepLink: string;
}
export interface StateResponse {
  paired: boolean;
  pairCode: string;
  deepLink: string;
  connectUrl: string;
  telegram: { name: string; username: string } | null;
  google: { email: string; calendar: boolean; gmail: boolean } | null;
  notion: { workspace: string } | null;
  meeting: Meeting | null;
  inbox: Card | null;
  job: Job | null;
}
export interface RewindResponse {
  card: Card | null;
  transcript: string;
  timings: { sttMs: number; llmMs: number; totalMs: number };
  message?: string;
}
export interface EditResponse {
  card: Card;
  heard: string;
}
export interface ExecuteRequest {
  exclude?: string[];
}
export interface JobResponse {
  job: Job;
}
