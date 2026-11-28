// The Rewind state machine: gestures and server state in, a HUD view out.
//
// It owns no timers. main.ts calls tick() a few times per second and poll()
// at pollMs(); every async step re-checks that the state it started from is
// still current, so a slow or failed request can never wedge the machine.

import type { Card, Job, RewindApi, ServerState } from './api'
import { ApiError } from './api'
import { KIND_TAG, type DoneRow, type View } from './hud'
import { BYTES_PER_SEC, meterStep, type Ring } from './ring'

type State =
  | { k: 'boot' }
  | { k: 'pair' }
  | { k: 'armed' }
  | { k: 'thinking'; since: number; seconds: number }
  | {
      k: 'card'
      card: Card
      cursor: number
      hold: number | null
      holdAt: number
      /** Taps are ignored until this time (a card that opened by itself must be seen first). */
      tapFrom: number
      busy: string | null
      note: string | null
    }
  | { k: 'queued'; card: Card | null; job: Job; deadline: number; busy: boolean }
  | { k: 'done'; card: Card | null; job: Job; until: number }
  | { k: 'message'; text: string; sub: string; until: number; retry?: true }

/** Why an item cannot be written with the current connections, or null when it can. */
function unavailable(kind: Card['items'][number]['kind'], server: ServerState | null): string | null {
  if (!server) return null
  if (kind === 'notion') return server.notion ? null : 'connect Notion'
  if (!server.google) return 'connect Google'
  if (kind === 'calendar' && server.google.calendar === false) return 'allow Calendar'
  if (kind === 'gmail' && server.google.gmail === false) return 'allow Gmail'
  return null
}

export interface Deps {
  api: RewindApi
  ring: Ring
  now: () => number
  /** Ask the host to exit (shows the system confirm dialog). */
  exit: () => void
  log?: (message: string) => void
}

const MIN_REWIND_BYTES = BYTES_PER_SEC // 1 s
const MIN_EDIT_BYTES = BYTES_PER_SEC * 0.3
const COMMIT_MS = 10_000
const COMMIT_GRACE_MS = 20_000
const DONE_MS = 4000
const MESSAGE_MS = 3000
const HEARD_MS = 6000 // long enough to read what was heard
const HEARD_CHARS = 40
const MIC_STALE_MS = 1500
const METER_MS = 500
const METER_BARS = 6
const MAX_HOLD_MS = 15_000
const INBOX_TAP_GUARD_MS = 800

export class Machine {
  server: ServerState | null = null
  lastTranscript = ''
  private s: State = { k: 'boot' }
  private offline = false
  private lastAudioAt = 0
  private meter: number[] = []
  private meterAt = 0
  /** Cards and jobs already handled here, so a stale poll cannot re-open them. */
  private handled = new Set<string>()

  constructor(private readonly d: Deps) {}

  get stateName(): State['k'] {
    return this.s.k
  }

  /** The card on screen, if any (for the companion mirror). */
  get card(): Card | null {
    return 'card' in this.s ? this.s.card : null
  }

  // ---- inputs ---------------------------------------------------------------

  audio(pcm: Uint8Array): void {
    this.d.ring.push(pcm)
    this.lastAudioAt = this.d.now()
  }

  tap(): void {
    const s = this.s
    if (s.k === 'armed') void this.rewind()
    else if (s.k === 'done' || s.k === 'message') {
      this.arm()
      if (s.k === 'message' && s.retry && this.s.k === 'armed') void this.rewind()
    } else if (s.k === 'card' && !s.busy && s.hold === null && this.d.now() >= s.tapFrom) {
      const item = s.card.items[s.cursor]
      s.note = null
      if (item) item.included = !item.included
      else void this.execute(s)
    }
  }

  doubleTap(): void {
    const s = this.s
    if (s.k === 'boot' || s.k === 'pair' || s.k === 'armed') this.d.exit()
    else if (s.k === 'message') this.arm()
    else if (s.k === 'card' && !s.busy) {
      this.handled.add(s.card.id)
      this.d.api.dismiss(s.card.id).catch(() => {}) // best effort; the card is gone locally either way
      this.arm()
    } else if (s.k === 'queued' && !s.busy) void this.undo(s.job.cardId)
    else if (s.k === 'done') void this.undo(s.job.cardId)
  }

  scroll(delta: -1 | 1): void {
    const s = this.s
    if (s.k !== 'card' || s.busy || s.hold !== null) return
    s.cursor = Math.max(0, Math.min(s.card.items.length, s.cursor + delta))
    s.note = null
  }

  holdStart(): void {
    const s = this.s
    if (s.k !== 'card' || s.busy) return
    s.hold = this.d.ring.mark()
    s.holdAt = this.d.now()
  }

  holdEnd(): void {
    const s = this.s
    if (s.k !== 'card' || s.hold === null) return
    const pcm = this.d.ring.since(s.hold)
    s.hold = null
    if (pcm.length < MIN_EDIT_BYTES) s.note = 'Hold while you speak to correct'
    else void this.edit(s, pcm)
  }

  /** Advances time-based transitions. Call a few times per second. */
  tick(): void {
    const now = this.d.now()
    const s = this.s
    if (now - this.meterAt >= METER_MS) {
      this.meterAt = now
      this.meter = [...this.meter, meterStep(this.d.ring.takeLevel())].slice(-METER_BARS)
    }
    if ((s.k === 'done' || s.k === 'message') && now >= s.until) this.arm()
    // A lost release event must not leave the card stuck on "Listening…".
    if (s.k === 'card' && s.hold !== null && now - s.holdAt >= MAX_HOLD_MS) this.holdEnd()
    if (s.k === 'queued' && now > s.deadline + COMMIT_GRACE_MS) this.say('Still working', 'Check Telegram for the receipt')
  }

  /** How long to wait before the next poll(). */
  pollMs(): number {
    const k = this.s.k
    return k === 'boot' || k === 'pair' ? 2000 : k === 'queued' ? 1000 : 5000
  }

  async poll(): Promise<void> {
    if (this.s.k === 'thinking') return
    try {
      this.onServer(await this.d.api.state())
      this.offline = false
    } catch (err) {
      this.offline = true
      this.d.log?.(`state poll failed: ${describe(err)}`)
    }
  }

  // ---- output ---------------------------------------------------------------

  view(): View {
    const s = this.s
    const now = this.d.now()
    const server = this.server
    switch (s.k) {
      case 'boot':
        return { kind: 'boot', offline: this.offline }
      case 'pair':
        return { kind: 'pair', code: server?.pairCode ?? '------', bot: botOf(server?.deepLink) }
      case 'armed':
        return {
          kind: 'armed',
          seconds: this.d.ring.seconds,
          micOn: this.micOn(),
          meter: this.meter,
          meeting: server?.meeting ?? null,
          telegram: !!server?.telegram,
          google: !!server?.google,
          calendar: server?.google?.calendar !== false,
          notion: !!server?.notion,
          offline: this.offline,
          now,
        }
      case 'thinking':
        return { kind: 'thinking', seconds: s.seconds, elapsedMs: now - s.since }
      case 'card':
        return { kind: 'card', card: s.card, cursor: s.cursor, listening: s.hold !== null, busy: s.busy, note: s.note }
      case 'queued':
        return {
          kind: 'queued',
          title: s.card?.title ?? 'REWIND',
          card: s.card,
          secondsLeft: Math.max(0, Math.ceil((s.deadline - now) / 1000)),
          busy: s.busy,
        }
      case 'done':
        return { kind: 'done', title: s.card?.title ?? 'REWIND', rows: doneRows(s.job, s.card), failed: s.job.status === 'failed' }
      case 'message':
        return { kind: 'message', text: s.text, sub: s.sub, retry: !!s.retry }
    }
  }

  micOn(): boolean {
    return this.lastAudioAt > 0 && this.d.now() - this.lastAudioAt < MIC_STALE_MS
  }

  // ---- transitions ----------------------------------------------------------

  private arm(): void {
    this.s = this.server && !this.server.paired ? { k: 'pair' } : { k: 'armed' }
  }

  private say(text: string, sub = '', retry = false, ms = MESSAGE_MS): void {
    this.s = { k: 'message', text, sub, until: this.d.now() + ms, ...(retry ? { retry } : {}) }
  }

  private showCard(card: Card, tapGuardMs = 0): void {
    // The cursor starts on RUN, so one more tap executes.
    const tapFrom = this.d.now() + tapGuardMs
    // Pre-flight: an item whose account is not connected starts unticked, so RUN never promises
    // more than it can write. The user sees why and where to fix it.
    const off = card.items.filter(i => unavailable(i.kind, this.server))
    for (const item of off) item.included = false
    const note = off.length ? `${KIND_TAG[off[0].kind]} off · ${unavailable(off[0].kind, this.server)} in Telegram` : null
    this.s = { k: 'card', card, cursor: card.items.length, hold: null, holdAt: 0, tapFrom, busy: null, note }
  }

  private queue(card: Card | null, job: Job): void {
    const now = this.d.now()
    const left = Math.max(0, Math.min(COMMIT_MS, job.commitAt - now))
    this.s = { k: 'queued', card, job, deadline: now + left, busy: false }
  }

  private settle(job: Job, card: Card | null): void {
    this.handled.add(job.cardId)
    if (job.status === 'undone') this.say('Undone', 'Nothing was created')
    else if (job.status === 'reverted') this.say('Reverted', 'Created items were removed')
    else this.s = { k: 'done', card, job, until: this.d.now() + DONE_MS }
  }

  private onServer(server: ServerState): void {
    this.server = server
    const s = this.s
    if (s.k === 'boot' || s.k === 'pair' || s.k === 'armed') this.arm()

    if (this.s.k === 'armed') {
      const { inbox, job } = server
      if (inbox && !this.handled.has(inbox.id)) this.showCard(inbox, INBOX_TAP_GUARD_MS)
      else if (job?.status === 'queued' && !this.handled.has(job.cardId)) this.queue(null, job)
    } else if (s.k === 'card' && s.card.source === 'telegram' && !s.busy && s.hold === null && server.inbox?.id !== s.card.id) {
      // The same card was handled from Telegram (Run now / Dismiss): follow it instead of showing a stale card.
      const job = server.job?.cardId === s.card.id ? server.job : null
      if (job?.status === 'queued') this.queue(s.card, job)
      else if (job) this.settle(job, s.card)
      else {
        this.handled.add(s.card.id)
        this.arm()
      }
    } else if (s.k === 'queued' && !s.busy && server.job?.cardId === s.job.cardId && server.job.status !== 'queued') {
      // While an undo is in flight its response decides the outcome, not a poll that raced it.
      this.settle(server.job, s.card)
    }
  }

  // The one place audio leaves the device: the user tapped while armed.
  private async rewind(): Promise<void> {
    const { ring, api } = this.d
    if (!this.micOn() && ring.seconds === 0) return this.say('Microphone is off', 'No audio to rewind')
    const pcm = ring.snapshot()
    if (pcm.length < MIN_REWIND_BYTES) return this.say('Not enough audio yet', 'Try again in a moment')
    ring.clear()
    const st: State = { k: 'thinking', since: this.d.now(), seconds: pcm.length / BYTES_PER_SEC }
    this.s = st
    try {
      const res = await api.rewind(pcm)
      this.lastTranscript = res.transcript ?? ''
      if (this.s !== st) return
      if (res.card?.items.length) return this.showCard(res.card)
      // Nothing to do: say what was heard so the user can tell a missed word from a non-action,
      // and keep the moment so talking on and tapping again still covers it.
      ring.restore(pcm)
      const heard = this.lastTranscript.trim()
      if (heard) this.say(res.message ?? 'No action heard', `Heard: “${tail(heard, HEARD_CHARS)}”`, false, HEARD_MS)
      else this.say(res.message ?? 'No speech heard', 'Speak up and tap again')
    } catch (err) {
      ring.restore(pcm) // keep the moment so a second tap can retry
      this.d.log?.(`rewind failed: ${describe(err)}`)
      if (this.s === st) this.say(humanError(err), 'Tap again to retry', true)
    }
  }

  private async edit(s: Extract<State, { k: 'card' }>, pcm: Uint8Array): Promise<void> {
    s.busy = 'Applying correction…'
    try {
      const { card, heard } = await this.d.api.edit(s.card.id, pcm, s.card.items[s.cursor]?.id)
      // Inclusion is decided on the glasses; keep the user's choices across the edit.
      const excluded = new Set(s.card.items.filter(i => !i.included).map(i => i.id))
      for (const item of card.items) if (excluded.has(item.id)) item.included = false
      s.card = card
      s.cursor = Math.min(s.cursor, card.items.length)
      s.note = heard ? `Heard: ${heard}` : null
    } catch (err) {
      this.d.log?.(`edit failed: ${describe(err)}`)
      s.note = `${humanError(err)} · card unchanged`
    }
    s.busy = null
  }

  private async execute(s: Extract<State, { k: 'card' }>): Promise<void> {
    const exclude = s.card.items.filter(i => !i.included).map(i => i.id)
    if (exclude.length === s.card.items.length) {
      const blocked = s.card.items.map(i => unavailable(i.kind, this.server)).find(Boolean)
      s.note = blocked ? `Nothing to run · ${blocked} in Telegram` : 'Nothing selected'
      return
    }
    s.busy = 'Sending…'
    try {
      const { job } = await this.d.api.execute(s.card.id, exclude)
      this.handled.add(s.card.id)
      if (job.status === 'queued') this.queue(s.card, job)
      else this.settle(job, s.card)
    } catch (err) {
      this.d.log?.(`execute failed: ${describe(err)}`)
      s.note = `${humanError(err)} · tap to retry`
    }
    s.busy = null
  }

  private async undo(cardId: string): Promise<void> {
    const st = this.s
    const card = 'card' in st ? st.card : null
    if (st.k === 'queued') st.busy = true
    else this.s = { k: 'message', text: 'Reverting…', sub: '', until: this.d.now() + 15_000 }
    const pending = this.s
    try {
      const { job } = await this.d.api.undo(cardId)
      if (this.s !== pending) return
      if (job.status === 'undone' || job.status === 'reverted') this.settle(job, card)
      else this.say('Could not undo', 'Use the Telegram receipt')
    } catch (err) {
      this.d.log?.(`undo failed: ${describe(err)}`)
      if (this.s !== pending) return
      if (st.k === 'queued') st.busy = false
      else this.say('Could not revert', 'Use Revert in Telegram')
    }
  }
}

function doneRows(job: Job, card: Card | null): DoneRow[] {
  return job.results.map(r => ({
    kind: r.kind,
    line: card?.items.find(i => i.id === r.itemId)?.line ?? 'created',
    ok: r.ok,
    // The raw API error goes to the log and the Telegram receipt, not onto the display.
    note: r.skipped ? `skipped: ${r.skipped}` : r.ok ? undefined : 'failed · see Telegram',
  }))
}

/** "https://t.me/rewind_bot?start=123456" -> "rewind_bot" */
function botOf(deepLink?: string): string {
  return deepLink?.match(/t\.me\/([^?/]+)/)?.[1] ?? 'the Rewind bot'
}

/** The end of a text, cut at a word boundary: the last thing said is what the user wants to check. */
function tail(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(-max)
  return `…${cut.slice(cut.indexOf(' ') + 1)}`
}

function humanError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status >= 500) return 'Server error'
    if (err.status === 401) return 'Pairing lost · reopen Rewind'
    return err.message.length > 30 ? 'Could not process' : err.message
  }
  if (err instanceof DOMException && err.name === 'TimeoutError') return 'Server timed out'
  return 'No connection'
}

const describe = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
