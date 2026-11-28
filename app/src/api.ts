// Typed client for the Rewind server contract.

export type ItemKind = 'calendar' | 'gmail' | 'notion'

export interface Item {
  id: string
  kind: ItemKind
  line: string
  detail: string
  included: boolean
  /** Set by the server when the real account disagrees, e.g. "Overlaps: Design sync". */
  warn?: string
  payload: Record<string, unknown>
}

export interface Card {
  id: string
  source: 'rewind' | 'telegram'
  title: string
  items: Item[]
  createdAt: number | string
}

export interface JobResult {
  itemId: string
  kind: ItemKind
  ok: boolean
  url?: string
  error?: string
  skipped?: string
}

export interface Job {
  cardId: string
  status: 'queued' | 'committed' | 'undone' | 'reverted' | 'failed'
  commitAt: number
  results: JobResult[]
}

export interface Meeting {
  title: string
  start: string
  end: string
  attendees: { name: string; email: string }[]
}

export interface ServerState {
  paired: boolean
  pairCode: string
  deepLink: string
  connectUrl: string
  telegram: { name: string; username: string } | null
  /** `calendar` / `gmail` are false when the user left that box unticked on Google's consent screen. */
  google: { email: string; calendar?: boolean; gmail?: boolean } | null
  notion: { workspace: string } | null
  meeting: Meeting | null
  inbox: Card | null
  job: Job | null
}

export interface RewindResult {
  card: Card | null
  transcript: string
  timings?: { sttMs: number; llmMs: number; totalMs: number }
  message?: string
}

/** String key-value storage (bridge local storage, or window.localStorage). */
export interface Store {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
}

/** The subset of the client the state machine depends on. */
export interface RewindApi {
  state(): Promise<ServerState>
  rewind(pcm: Uint8Array): Promise<RewindResult>
  edit(cardId: string, pcm: Uint8Array, itemId?: string): Promise<{ card: Card; heard: string }>
  execute(cardId: string, exclude: string[]): Promise<{ job: Job }>
  undo(cardId: string): Promise<{ job: Job }>
  dismiss(cardId: string): Promise<{ ok: boolean }>
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** Local time as ISO 8601 with UTC offset, e.g. 2026-11-29T15:04:05+09:00. */
export function isoLocal(d = new Date()): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${off < 0 ? '-' : '+'}${p(Math.trunc(off / 60))}:${p(off % 60)}`
  )
}

const TOKEN_KEY = 'rewind.deviceToken'
const OCTET = { 'Content-Type': 'application/octet-stream' }
const JSON_TYPE = { 'Content-Type': 'application/json' }

export class Api implements RewindApi {
  private token: string | null = null
  private registering: Promise<string> | null = null

  constructor(
    private readonly base: string,
    private readonly store: Store,
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {}

  state(): Promise<ServerState> {
    return this.call('/api/state', {}, 8000)
  }

  rewind(pcm: Uint8Array): Promise<RewindResult> {
    return this.call('/api/rewind', { method: 'POST', headers: OCTET, body: pcm as BodyInit }, 20000)
  }

  edit(cardId: string, pcm: Uint8Array, itemId?: string): Promise<{ card: Card; heard: string }> {
    const headers = { ...OCTET, ...(itemId ? { 'X-Rewind-Item': itemId } : {}) }
    return this.call(`/api/card/${cardId}/edit`, { method: 'POST', headers, body: pcm as BodyInit }, 30000)
  }

  execute(cardId: string, exclude: string[]): Promise<{ job: Job }> {
    return this.post(`/api/card/${cardId}/execute`, { exclude })
  }

  undo(cardId: string): Promise<{ job: Job }> {
    return this.post(`/api/card/${cardId}/undo`, {})
  }

  dismiss(cardId: string): Promise<{ ok: boolean }> {
    return this.post(`/api/card/${cardId}/dismiss`, {})
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.call(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) }, 15000)
  }

  private async call<T>(path: string, init: RequestInit, timeoutMs: number, retry = true): Promise<T> {
    const token = await this.ensureToken()
    const res = await this.fetchFn(this.base + path, {
      ...init,
      // Every request carries the wearer's clock and zone: the server resolves "Thursday 3pm" with them.
      headers: {
        'X-Rewind-Now': isoLocal(),
        'X-Rewind-Tz': Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...init.headers,
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 401 && retry) {
      // The server no longer knows this device (e.g. storage reset): register again.
      if (this.token === token) {
        this.token = null
        await this.store.set(TOKEN_KEY, '')
      }
      return this.call(path, init, timeoutMs, false)
    }
    if (!res.ok) throw new ApiError(res.status, await errorText(res))
    return (await res.json()) as T
  }

  private async ensureToken(): Promise<string> {
    if (this.token) return this.token
    this.registering ??= this.loadOrRegister().finally(() => (this.registering = null))
    return this.registering
  }

  private async loadOrRegister(): Promise<string> {
    let token = await this.store.get(TOKEN_KEY)
    if (!token) {
      const res = await this.fetchFn(`${this.base}/api/device/register`, {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) throw new ApiError(res.status, await errorText(res))
      token = ((await res.json()) as { deviceToken: string }).deviceToken
      await this.store.set(TOKEN_KEY, token)
    }
    this.token = token
    return token
  }
}

async function errorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  try {
    const body = JSON.parse(text) as { error?: string; message?: string }
    return body.error ?? body.message ?? `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}
