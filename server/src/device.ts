// Durable Objects. `Device` holds everything about one pair of glasses (pairing, OAuth tokens,
// cards, jobs) in its own SQLite database and uses its alarm for the 10 second commit delay.
// `Index` is a single global lookup table (pair code / chat id / connect token / token hash -> deviceId).
// Privacy model: no audio or transcript is ever written here, only the cards derived from them.
import { DurableObject } from 'cloudflare:workers';
import { errorText, sha256, type Env } from './env';
import { busyAt, createDraft, currentMeeting, deleteDraft, deleteEvent, googleFresh, insertEvent, type GoogleAuth } from './google';
import { archivePage, createTask, ensureDatabase, type NotionAuth } from './notion';
import { clamp, DETAIL_MAX } from './pipeline';
import { editReceipt, sendReceipt, tg } from './telegram';
import type { Card, Item, Job, JobResult, Meeting, StateResponse } from './types';

export const COMMIT_DELAY_MS = 10_000;
const MEETING_TTL_MS = 60_000;
const MEETING_RETRY_MS = 15_000; // back-off after a failed lookup
const MEETING_TIMEOUT_MS = 4000; // keeps /api/state inside the app's 8 s budget
const CONFLICT_TIMEOUT_MS = 1500; // the conflict check may never hold the card back noticeably
/** The object is already gone (deleted by the user, or a sent draft): nothing left to revert. */
const isGone = (e: unknown) => /^\w+ (404|410):/.test(errorText(e));
const JOB_VISIBLE_MS = 10 * 60_000;
const MAX_CARDS = 30;

export class Index extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS lookup (key TEXT PRIMARY KEY, device_id TEXT NOT NULL)');
  }
  get(key: string): string | null {
    const row = this.ctx.storage.sql.exec<{ device_id: string }>('SELECT device_id FROM lookup WHERE key = ?', key).toArray()[0];
    return row?.device_id ?? null;
  }
  put(key: string, deviceId: string): void {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO lookup (key, device_id) VALUES (?, ?)', key, deviceId);
  }
  /** Inserts only if the key is free; used to allocate unique pair codes. */
  claim(key: string, deviceId: string): boolean {
    if (this.get(key)) return false;
    this.put(key, deviceId);
    return true;
  }
  remove(key: string): void {
    this.ctx.storage.sql.exec('DELETE FROM lookup WHERE key = ?', key);
  }
}

interface TelegramLink {
  chatId: string;
  name: string;
  username: string;
}
/** Job plus what is needed to edit the receipt and revert created objects. */
interface StoredJob extends Job {
  messageId?: number;
  refs: Record<string, string>; // itemId -> created object id
}
interface DeviceState {
  deviceId: string;
  pairCode: string;
  connectToken: string;
  tz: string;
  telegram: TelegramLink | null;
  google: GoogleAuth | null;
  notion: NotionAuth | null;
  notionDb?: string;
  meeting?: { at: number; value: Meeting | null };
  cards: Record<string, Card>;
  inbox: string[];
  jobs: Record<string, StoredJob>;
  lastJob?: string;
  offers?: Record<string, number>; // cardId -> Telegram "On your glasses now" message with Run now / Dismiss
}

const publicJob = ({ cardId, status, commitAt, results }: StoredJob): Job => ({ cardId, status, commitAt, results });

export class Device extends DurableObject<Env> {
  private s: DeviceState | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const row = ctx.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'state'").toArray()[0];
    if (row) this.s = JSON.parse(row.value) as DeviceState;
  }

  private get state(): DeviceState {
    if (!this.s) throw new Error('Unknown device');
    return this.s;
  }
  private save(): void {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES ('state', ?)", JSON.stringify(this.state));
  }
  /** Serialises job transitions so an undo can never interleave with a commit in progress. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---------- setup & connections ----------

  init(init: Pick<DeviceState, 'deviceId' | 'pairCode' | 'connectToken'>): void {
    if (this.s) return;
    this.s = { ...init, tz: 'UTC', telegram: null, google: null, notion: null, cards: {}, inbox: [], jobs: {} };
    this.save();
  }

  /** Links a chat. A device that is already paired with another chat refuses, so a guessed code cannot take it over. */
  pairTelegram(link: TelegramLink): { connectToken: string } | null {
    const current = this.state.telegram;
    if (current && current.chatId !== link.chatId) return null;
    this.state.telegram = link;
    this.save();
    return { connectToken: this.state.connectToken };
  }
  async setGoogle(auth: GoogleAuth): Promise<void> {
    this.state.google = auth;
    this.state.meeting = undefined;
    this.save();
    const missing = [auth.calendar === false && 'Calendar', auth.gmail === false && 'Gmail'].filter(Boolean);
    await this.notify(
      missing.length
        ? `Google connected: ${auth.email}, but ${missing.join(' and ')} was not allowed. Open /status, tap Connect and tick every box.`
        : `Google connected: ${auth.email}. Calendar ✓ Gmail ✓`,
    );
  }
  async setNotion(auth: NotionAuth): Promise<void> {
    this.state.notion = auth;
    this.state.notionDb = undefined;
    this.save();
    await this.notify(`Notion connected: ${auth.workspace}. Tasks go to the "Rewind Tasks" database.`);
  }
  /** Confirms a connection step in the paired chat, so setup can be followed from Telegram alone. */
  private async notify(text: string): Promise<void> {
    const chat = this.state.telegram?.chatId;
    if (chat) await tg(this.env, 'sendMessage', { chat_id: chat, text });
  }

  /** Connection summary for the connect page and the bot's /status. */
  status() {
    const s = this.state;
    return {
      pairCode: s.pairCode,
      connectToken: s.connectToken,
      telegram: s.telegram ? { name: s.telegram.name, username: s.telegram.username } : null,
      google: s.google ? { email: s.google.email, calendar: s.google.calendar !== false, gmail: s.google.gmail !== false } : null,
      notion: s.notion ? { workspace: s.notion.workspace } : this.env.NOTION_TOKEN ? { workspace: 'Shared workspace' } : null,
    };
  }

  async getState(tz?: string): Promise<Omit<StateResponse, 'deepLink' | 'connectUrl'> & { connectToken: string }> {
    this.setTz(tz);
    const s = this.state;
    const meeting = await this.meeting();
    const inbox = s.inbox.map((id) => s.cards[id]).find((c) => c && !s.jobs[c.id]) ?? null;
    const last = s.lastJob ? s.jobs[s.lastJob] : undefined;
    const job = last && (last.status === 'queued' || Date.now() - last.commitAt < JOB_VISIBLE_MS) ? publicJob(last) : null;
    return { ...this.status(), paired: Boolean(s.telegram), meeting, inbox, job };
  }

  async context(tz?: string): Promise<{ meeting: Meeting | null; tz: string }> {
    this.setTz(tz);
    return { meeting: await this.meeting(), tz: this.state.tz };
  }

  private setTz(tz?: string): void {
    if (tz && tz !== this.state.tz && tz.length < 64) {
      this.state.tz = tz;
      this.save();
    }
  }

  // ---------- Google ----------

  /** Valid Google access token, or null when not connected / the grant was revoked. */
  private async googleToken(): Promise<string | null> {
    const auth = this.state.google;
    if (!auth) return null;
    try {
      const fresh = await googleFresh(this.env, auth);
      if (fresh !== auth) {
        this.state.google = fresh;
        this.save();
      }
      return fresh.accessToken;
    } catch (e) {
      console.error('google: token refresh failed:', errorText(e));
      if (errorText(e).includes('invalid_grant')) {
        this.state.google = null;
        this.save();
        return null;
      }
      throw e;
    }
  }

  /** Current / most recent meeting, cached for a minute so polling does not hammer the Calendar API. */
  private async meeting(): Promise<Meeting | null> {
    const s = this.state;
    if (!s.google || s.google.calendar === false) return null;
    if (s.meeting && Date.now() - s.meeting.at < MEETING_TTL_MS) return s.meeting.value;
    const lookup = this.googleToken().then((token) => (token ? currentMeeting(token) : null));
    lookup.catch(() => undefined); // a late failure after the timeout is already handled below
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), MEETING_TIMEOUT_MS));
    try {
      const value = await Promise.race([lookup, timeout]);
      s.meeting = { at: Date.now(), value };
      this.save();
      return value;
    } catch (e) {
      console.error('google: meeting lookup failed:', errorText(e));
      // Keep the last known meeting and wait a little, so a broken or slow Calendar is not hit on every poll.
      const value = s.meeting?.value ?? null;
      s.meeting = { at: Date.now() - MEETING_TTL_MS + MEETING_RETRY_MS, value };
      return value;
    }
  }

  // ---------- cards ----------

  /**
   * Checks every proposed event against the user's real calendar and saves the card. A slot that is
   * already taken is flagged on the item, so the glasses can show it before the second tap.
   */
  async vetCard(card: Card, toInbox = false): Promise<Card> {
    const events = card.items.filter((i) => i.kind === 'calendar');
    if (events.length && this.state.google && this.state.google.calendar !== false) {
      const check = (async () => {
        const token = await this.googleToken();
        if (!token) return;
        await Promise.all(
          events.map(async (item) => {
            const title = await busyAt(token, item.payload.start, item.payload.end);
            if (title) item.warn = clamp(`Overlaps: ${title}`, DETAIL_MAX);
          }),
        );
      })().catch((e) => console.error('google: conflict check failed:', errorText(e)));
      await Promise.race([check, new Promise((resolve) => setTimeout(resolve, CONFLICT_TIMEOUT_MS))]);
    }
    this.saveCard(card, toInbox);
    return card;
  }

  saveCard(card: Card, toInbox = false): void {
    const s = this.state;
    s.cards[card.id] = card;
    if (toInbox && !s.inbox.includes(card.id)) s.inbox.push(card.id);
    const stale = Object.values(s.cards)
      .filter((c) => s.jobs[c.id]?.status !== 'queued')
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(MAX_CARDS);
    for (const c of stale) this.forget(c.id);
    this.save();
  }

  getCard(id: string): Card | null {
    return this.state.cards[id] ?? null;
  }

  /** Remembers the Telegram message that offers Run now / Dismiss for a forwarded card. */
  setOffer(id: string, messageId: number): void {
    const s = this.state;
    if (!s.cards[id]) return;
    s.offers = { ...s.offers, [id]: messageId };
    this.save();
  }

  /** Removes the Run now / Dismiss buttons once the card was handled anywhere, so they cannot go stale. */
  private async closeOffer(id: string): Promise<void> {
    const s = this.state;
    const messageId = s.offers?.[id];
    if (!messageId) return;
    delete s.offers![id];
    this.save();
    if (s.telegram) await tg(this.env, 'editMessageReplyMarkup', { chat_id: s.telegram.chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }

  private forget(id: string): void {
    const s = this.state;
    delete s.cards[id];
    delete s.jobs[id];
    s.inbox = s.inbox.filter((x) => x !== id);
    if (s.offers) delete s.offers[id];
    if (s.lastJob === id) s.lastJob = undefined;
  }

  /** Drops a card from the HUD. A card that was executed keeps its job so Telegram Revert still works. */
  async dismiss(id: string): Promise<void> {
    const s = this.state;
    await this.closeOffer(id);
    if (s.jobs[id]) {
      s.inbox = s.inbox.filter((x) => x !== id);
      if (s.lastJob === id && s.jobs[id].status !== 'queued') s.lastJob = undefined;
    } else this.forget(id);
    this.save();
  }

  // ---------- jobs ----------

  execute(id: string, exclude: string[] = []): Promise<Job | null> {
    return this.exclusive(async () => {
      const s = this.state;
      const card = s.cards[id];
      if (!card) return null;
      const existing = s.jobs[id];
      if (existing && existing.status !== 'undone') return publicJob(existing); // a double tap must not queue twice
      for (const item of card.items) if (exclude.includes(item.id)) item.included = false;
      const job: StoredJob = { cardId: id, status: 'queued', commitAt: Date.now() + COMMIT_DELAY_MS, results: [], refs: {} };
      s.jobs[id] = job;
      s.lastJob = id;
      s.inbox = s.inbox.filter((x) => x !== id);
      this.save();
      await this.arm();
      await this.closeOffer(id);
      if (s.telegram) {
        job.messageId = (await sendReceipt(this.env, s.telegram.chatId, s.deviceId, card, job)) ?? undefined;
        this.save();
      }
      return publicJob(job);
    });
  }

  /** Telegram "Run now" / "Dismiss" on a forwarded card. Only the paired chat may act on it. */
  async fromChat(action: 'run' | 'drop', id: string, chatId: string): Promise<'queued' | 'dropped' | null> {
    if (!this.s || chatId !== this.s.telegram?.chatId || !this.s.cards[id]) return null;
    if (action === 'run') return (await this.execute(id)) ? 'queued' : null;
    if (this.s.jobs[id]) return null; // already run: use Undo / Revert on the receipt instead
    await this.dismiss(id);
    return 'dropped';
  }

  /** Bot command /undo: undoes or reverts the most recent job. */
  undoLast(chatId: string): Promise<Job | null> {
    const id = this.s?.lastJob;
    return id ? this.undo(id, chatId) : Promise.resolve(null);
  }

  /** Cancels a queued job, or reverts a committed one. `chatId` is set when the request comes from Telegram. */
  undo(id: string, chatId?: string): Promise<Job | null> {
    return this.exclusive(async () => {
      if (!this.s) return null;
      const s = this.state;
      const job = s.jobs[id];
      const card = s.cards[id];
      if (!job || !card || (chatId !== undefined && chatId !== s.telegram?.chatId)) return null;
      if (job.status === 'queued') {
        job.status = 'undone';
        this.save();
        await this.arm();
      } else if (job.status === 'committed' || (job.status === 'failed' && Object.keys(job.refs).length > 0)) {
        await this.revert(card, job); // also retries a revert that failed half way
      } else return publicJob(job);
      await this.updateReceipt(card, job);
      return publicJob(job);
    });
  }

  async alarm(): Promise<void> {
    // Never throw: an alarm retry would run the writes a second time.
    try {
      await this.exclusive(async () => {
        const due = Object.values(this.state.jobs).filter((j) => j.status === 'queued' && j.commitAt <= Date.now() + 100);
        for (const job of due) {
          const card = this.state.cards[job.cardId];
          if (!card) continue;
          await this.commit(card, job);
          await this.updateReceipt(card, job);
        }
        await this.arm();
      });
    } catch (e) {
      console.error('alarm failed:', errorText(e));
    }
  }

  private async arm(): Promise<void> {
    const next = Math.min(...Object.values(this.state.jobs).filter((j) => j.status === 'queued').map((j) => j.commitAt));
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
    else await this.ctx.storage.deleteAlarm();
  }

  private async commit(card: Card, job: StoredJob): Promise<void> {
    for (const item of card.items) {
      if (!item.included || job.results.some((r) => r.itemId === item.id)) continue;
      const result: JobResult = { itemId: item.id, kind: item.kind, ok: false };
      try {
        const written = await this.write(card, item);
        if (typeof written === 'string') result.skipped = written;
        else {
          result.ok = true;
          if (written.url) result.url = written.url;
          job.refs[item.id] = written.id;
        }
      } catch (e) {
        console.error(`commit: ${item.kind} failed:`, errorText(e));
        result.error = errorText(e).slice(0, 80);
      }
      job.results.push(result);
      this.save(); // persist after every write so a crash cannot duplicate finished items
    }
    job.status = job.results.some((r) => r.error) && !job.results.some((r) => r.ok) ? 'failed' : 'committed';
    this.save();
  }

  /** Performs one write. Returns the created object, or the "Connect …" reason when the service is missing. */
  private async write(card: Card, item: Item): Promise<{ id: string; url?: string } | string> {
    if (item.kind === 'notion') {
      const token = this.state.notion?.token ?? this.env.NOTION_TOKEN;
      if (!token) return 'Connect Notion';
      const create = async () => {
        if (!this.state.notionDb) {
          this.state.notionDb = await ensureDatabase(token);
          this.save();
        }
        return createTask(token, this.state.notionDb, item.payload, card.title);
      };
      return create().catch((e) => {
        // The cached database may have been deleted: look it up again once. Never after a timeout or a
        // server error, where the page may already exist and a second attempt would duplicate it.
        if (!this.state.notionDb || !/^Notion (400|404):/.test(errorText(e))) throw e;
        this.state.notionDb = undefined;
        return create();
      });
    }
    const google = this.state.google;
    if (item.kind === 'calendar' && google?.calendar === false) return 'Allow Calendar in Google';
    if (item.kind === 'gmail' && google?.gmail === false) return 'Allow Gmail in Google';
    const token = await this.googleToken();
    if (!token) return 'Connect Google';
    // A deterministic event id makes a repeated commit (alarm retry) hit the same event instead of adding one.
    if (item.kind === 'calendar') return insertEvent(token, item.payload, (await sha256(`${card.id}:${item.id}`)).slice(0, 32));
    return createDraft(token, item.payload, this.state.google?.email ?? '');
  }

  private async revert(card: Card, job: StoredJob): Promise<void> {
    let failed = false;
    for (const result of job.results) {
      const ref = job.refs[result.itemId];
      if (!result.ok || !ref) continue;
      try {
        if (result.kind === 'notion') {
          const token = this.state.notion?.token ?? this.env.NOTION_TOKEN;
          if (!token) throw new Error('Notion is not connected');
          await archivePage(token, ref);
        } else {
          const token = await this.googleToken();
          if (!token) throw new Error('Google is not connected');
          await (result.kind === 'calendar' ? deleteEvent(token, ref) : deleteDraft(token, ref));
        }
      } catch (e) {
        if (!isGone(e)) {
          console.error(`revert: ${result.kind} failed:`, errorText(e));
          result.error = `Revert failed: ${errorText(e).slice(0, 60)}`;
          failed = true;
          this.save();
          continue;
        }
      }
      delete job.refs[result.itemId];
      delete result.url;
      delete result.error;
      this.save();
    }
    job.status = failed ? 'failed' : 'reverted';
    this.save();
  }

  private async updateReceipt(card: Card, job: StoredJob): Promise<void> {
    const chat = this.state.telegram?.chatId;
    if (chat && job.messageId) await editReceipt(this.env, chat, job.messageId, this.state.deviceId, card, job);
  }
}
