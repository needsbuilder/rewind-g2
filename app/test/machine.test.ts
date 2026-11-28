import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card, Job, RewindApi, ServerState } from '../src/api'
import { Machine } from '../src/machine'
import { Ring } from '../src/ring'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const makeCard = (id = 'c1'): Card => ({
  id, source: 'rewind', title: 'Pricing review', createdAt: 0,
  items: [
    { id: `${id}-1`, kind: 'calendar', line: 'Thu 3:00 PM Pricing review', detail: '', included: true, payload: {} },
    { id: `${id}-2`, kind: 'gmail', line: 'Draft to Mina', detail: '', included: true, payload: {} },
  ],
})

const job = (status: Job['status'], commitAt = 0, cardId = 'c1'): Job => ({
  cardId, status, commitAt,
  results: status === 'committed' ? [{ itemId: 'c1-1', kind: 'calendar', ok: true }, { itemId: 'c1-2', kind: 'gmail', ok: false, skipped: 'Connect Google' }] : [],
})

const server = (over: Partial<ServerState> = {}): ServerState => ({
  paired: true, pairCode: '482913', deepLink: 'https://t.me/rewind_g2_bot?start=482913', connectUrl: 'https://x/connect?t=1',
  telegram: { name: 'Yong', username: 'yong' }, google: { email: 'yong@example.com', calendar: true, gmail: true },
  notion: { workspace: 'Acme' }, meeting: null, inbox: null, job: null, ...over,
})

let now: number
let ring: Ring
let exit: ReturnType<typeof vi.fn>
let state: ServerState
let api: { [K in keyof RewindApi]: ReturnType<typeof vi.fn> }
let m: Machine

const speak = (seconds: number) => {
  for (let i = 0; i < seconds * 10; i++) m.audio(new Uint8Array(3200).fill(1))
}

/** Boots to ARMED with `seconds` of audio buffered. */
async function armed(seconds = 5) {
  await m.poll()
  speak(seconds)
  expect(m.stateName).toBe('armed')
}

async function toCard() {
  await armed()
  m.tap()
  await flush()
  expect(m.stateName).toBe('card')
}

beforeEach(() => {
  now = 1_000_000
  ring = new Ring()
  exit = vi.fn()
  state = server()
  api = {
    state: vi.fn(async () => state),
    rewind: vi.fn(async () => ({ card: makeCard(), transcript: 'meet thursday at three' })),
    edit: vi.fn(async () => ({ card: { ...makeCard(), title: 'Edited' }, heard: 'friday' })),
    execute: vi.fn(async () => ({ job: job('queued', now + 10_000) })),
    undo: vi.fn(async () => ({ job: job('undone') })),
    dismiss: vi.fn(async () => ({ ok: true })),
  }
  m = new Machine({ api, ring, now: () => now, exit })
})

describe('pairing', () => {
  it('shows the code until the server reports paired, then arms itself', async () => {
    state = server({ paired: false, telegram: null })
    await m.poll()
    expect(m.view()).toMatchObject({ kind: 'pair', code: '482913', bot: 'rewind_g2_bot' })
    expect(m.pollMs()).toBe(2000)
    state = server()
    await m.poll()
    expect(m.stateName).toBe('armed')
    expect(m.pollMs()).toBe(5000)
  })

  it('stays in boot and reports offline when the server is unreachable', async () => {
    api.state.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await m.poll()
    expect(m.view()).toEqual({ kind: 'boot', offline: true })
  })

  it('double-tap at the root asks the host to exit', async () => {
    m.doubleTap()
    await armed()
    m.doubleTap()
    expect(exit).toHaveBeenCalledTimes(2)
  })
})

describe('rewind', () => {
  it('uploads nothing until tapped, then sends the buffer once and clears it', async () => {
    await armed(5)
    expect(api.rewind).not.toHaveBeenCalled()
    m.tap()
    m.tap() // a second tap while thinking must not trigger another upload
    expect(m.stateName).toBe('thinking')
    expect(ring.seconds).toBe(0)
    await flush()
    expect(api.rewind).toHaveBeenCalledTimes(1)
    expect(api.rewind.mock.calls[0][0].length).toBe(5 * 32000)
    expect(m.view()).toMatchObject({ kind: 'card', cursor: 2 }) // cursor on RUN
    expect(m.lastTranscript).toBe('meet thursday at three')
  })

  it('reports "No action heard" and returns to armed by itself', async () => {
    api.rewind.mockResolvedValueOnce({ card: null, transcript: 'hm', message: 'No action heard' })
    await armed()
    m.tap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'No action heard', sub: 'Heard: “hm”', retry: false })
    now += 3000
    m.tick()
    expect(m.stateName).toBe('message') // what was heard stays readable for 6 s
    now += 3000
    m.tick()
    expect(m.stateName).toBe('armed')
  })

  it('shows the end of what was heard and keeps the moment when there was no action', async () => {
    api.rewind.mockResolvedValueOnce({ card: null, transcript: 'so the weather was terrible this morning but anyway lunch was really good', message: 'No action heard' })
    await armed(5)
    m.tap()
    await flush()
    expect(m.view()).toMatchObject({ sub: 'Heard: “…but anyway lunch was really good”' })
    expect(ring.seconds).toBe(5) // talking on and tapping again still covers this moment
  })

  it('says so when nothing was heard at all', async () => {
    api.rewind.mockResolvedValueOnce({ card: null, transcript: '', message: 'No speech heard' })
    await armed(5)
    m.tap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'No speech heard', sub: 'Speak up and tap again' })
    expect(ring.seconds).toBe(5)
  })

  it('a network failure shows one line, keeps the audio and recovers', async () => {
    api.rewind.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await armed(5)
    m.tap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'No connection' })
    expect(ring.seconds).toBe(5)
    m.tap() // "Tap again to retry" uploads the kept clip straight away
    expect(m.stateName).toBe('thinking')
    await flush()
    expect(api.rewind).toHaveBeenCalledTimes(2)
    expect(m.stateName).toBe('card')
  })

  it('refuses to rewind without audio', async () => {
    await m.poll()
    m.tap()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'Microphone is off' })
    expect(api.rewind).not.toHaveBeenCalled()
  })

  it('reports mic off once frames stop arriving', async () => {
    await armed()
    expect(m.view()).toMatchObject({ micOn: true })
    now += 2000
    expect(m.view()).toMatchObject({ micOn: false })
  })
})

describe('card', () => {
  it('scroll moves the cursor within bounds and tap toggles the item', async () => {
    await toCard()
    m.scroll(1)
    expect(m.view()).toMatchObject({ cursor: 2 })
    m.scroll(-1)
    m.scroll(-1)
    m.scroll(-1)
    expect(m.view()).toMatchObject({ cursor: 0 })
    m.tap()
    expect(m.card!.items[0].included).toBe(false)
    expect(api.execute).not.toHaveBeenCalled()
  })

  it('tap on RUN executes with excluded items and starts the countdown', async () => {
    await toCard()
    m.scroll(-1)
    m.tap() // exclude item 2
    m.scroll(1)
    m.tap()
    m.tap() // double trigger while sending is ignored
    await flush()
    expect(api.execute).toHaveBeenCalledTimes(1)
    expect(api.execute).toHaveBeenCalledWith('c1', ['c1-2'])
    expect(m.view()).toMatchObject({ kind: 'queued', secondsLeft: 10 })
    now += 1200
    expect(m.view()).toMatchObject({ secondsLeft: 9 })
    expect(m.pollMs()).toBe(1000)
  })

  it('will not run with everything excluded', async () => {
    await toCard()
    m.scroll(-1); m.tap(); m.scroll(-1); m.tap(); m.scroll(1); m.scroll(1)
    m.tap()
    expect(api.execute).not.toHaveBeenCalled()
    expect(m.view()).toMatchObject({ kind: 'card', note: 'Nothing selected' })
  })

  it('starts with items for a missing account unticked, so RUN counts only what can be written', async () => {
    state = server({ notion: null, google: { email: 'yong@example.com', calendar: true, gmail: false } })
    const card = makeCard()
    card.items.push({ id: 'c1-3', kind: 'notion', line: 'Book venue', detail: '', included: true, payload: {} })
    api.rewind.mockResolvedValueOnce({ card, transcript: 'x' })
    await toCard()
    expect(card.items.map(i => i.included)).toEqual([true, false, false])
    expect(m.view()).toMatchObject({ kind: 'card', note: 'MAIL off · allow Gmail in Telegram' })
    m.tap()
    await flush()
    expect(api.execute).toHaveBeenCalledWith('c1', ['c1-2', 'c1-3'])
  })

  it('explains an empty card when no account is connected', async () => {
    state = server({ google: null, notion: null })
    await toCard()
    m.tap()
    expect(api.execute).not.toHaveBeenCalled()
    expect(m.view()).toMatchObject({ kind: 'card', note: 'Nothing to run · connect Google in Telegram' })
  })

  it('keeps the card when execute fails so a tap can retry', async () => {
    api.execute.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await toCard()
    m.tap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'card', busy: null, note: 'No connection · tap to retry' })
    m.tap()
    await flush()
    expect(m.stateName).toBe('queued')
  })

  it('hold sends only the audio captured during the hold, scoped to the item', async () => {
    await toCard()
    m.scroll(-1) // cursor on item 2
    m.holdStart()
    expect(m.view()).toMatchObject({ listening: true })
    m.tap() // ignored while holding
    speak(2)
    m.holdEnd()
    expect(m.view()).toMatchObject({ listening: false, busy: 'Applying correction…' })
    await flush()
    expect(api.edit).toHaveBeenCalledTimes(1)
    const [cardId, pcm, itemId] = api.edit.mock.calls[0]
    expect([cardId, pcm.length, itemId]).toEqual(['c1', 2 * 32000, 'c1-2'])
    expect(m.view()).toMatchObject({ kind: 'card', busy: null, note: 'Heard: friday' })
    expect(m.card!.title).toBe('Edited')
  })

  it('ends a hold by itself when the release event never arrives', async () => {
    await toCard()
    m.holdStart()
    speak(2)
    now += 14_000
    m.tick()
    expect(m.view()).toMatchObject({ listening: true })
    now += 1000
    m.tick()
    expect(m.view()).toMatchObject({ listening: false, busy: 'Applying correction…' })
    await flush()
    expect(api.edit).toHaveBeenCalledTimes(1)
  })

  it('hold on RUN edits the whole card; a hold without speech does nothing', async () => {
    await toCard()
    m.holdStart()
    m.holdEnd()
    expect(api.edit).not.toHaveBeenCalled()
    m.holdStart()
    speak(1)
    m.holdEnd()
    await flush()
    expect(api.edit.mock.calls[0][2]).toBeUndefined()
  })

  it('keeps excluded items excluded after a correction', async () => {
    await toCard()
    m.scroll(-1)
    m.tap() // exclude item 2
    m.holdStart()
    speak(1)
    m.holdEnd()
    await flush()
    expect(m.card!.items.map(i => i.included)).toEqual([true, false])
  })

  it('double-tap dismisses the card without exiting the app', async () => {
    await toCard()
    m.doubleTap()
    expect(m.stateName).toBe('armed')
    expect(api.dismiss).toHaveBeenCalledWith('c1')
    expect(exit).not.toHaveBeenCalled()
  })
})

describe('queued and done', () => {
  async function toQueued() {
    await toCard()
    m.tap()
    await flush()
    expect(m.stateName).toBe('queued')
  }

  it('shows results when the server commits, then returns to armed after 4 s', async () => {
    await toQueued()
    state = server({ job: job('queued', now + 10_000) })
    await m.poll()
    expect(m.stateName).toBe('queued')
    state = server({ job: job('committed') })
    await m.poll()
    expect(m.view()).toMatchObject({
      kind: 'done',
      rows: [
        { kind: 'calendar', ok: true, line: 'Thu 3:00 PM Pricing review' },
        { kind: 'gmail', ok: false, note: 'skipped: Connect Google' },
      ],
    })
    now += 4000
    m.tick()
    expect(m.stateName).toBe('armed')
    await m.poll() // the finished job must not pull us back
    expect(m.stateName).toBe('armed')
  })

  it('double-tap undoes a queued job', async () => {
    await toQueued()
    m.doubleTap()
    m.doubleTap()
    await flush()
    expect(api.undo).toHaveBeenCalledTimes(1)
    expect(m.view()).toMatchObject({ kind: 'message', text: 'Undone' })
    state = server({ job: job('queued', now + 5000) }) // stale poll response
    await m.poll()
    now += 3000
    m.tick()
    await m.poll()
    expect(m.stateName).toBe('armed')
  })

  it('lets the undo response win over a poll that saw the commit first', async () => {
    await toQueued()
    let answer!: (r: { job: Job }) => void
    api.undo.mockReturnValueOnce(new Promise(resolve => (answer = resolve)))
    m.doubleTap()
    state = server({ job: job('committed') })
    await m.poll()
    expect(m.view()).toMatchObject({ kind: 'queued', busy: true })
    answer({ job: job('reverted') })
    await flush()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'Reverted' })
  })

  it('stays queued when undo fails, so it can be tried again', async () => {
    api.undo.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await toQueued()
    m.doubleTap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'queued', busy: false })
  })

  it('double-tap on the results reverts what was created', async () => {
    await toQueued()
    state = server({ job: job('committed') })
    await m.poll()
    api.undo.mockResolvedValueOnce({ job: job('reverted') })
    m.doubleTap()
    await flush()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'Reverted' })
  })

  it('never waits forever for a commit', async () => {
    await toQueued()
    now += 10_000 + 20_001
    m.tick()
    expect(m.view()).toMatchObject({ kind: 'message', text: 'Still working' })
  })

  it('resumes the countdown of a job that was queued before a restart', async () => {
    state = server({ job: job('queued', now + 6000, 'old') })
    await m.poll()
    expect(m.view()).toMatchObject({ kind: 'queued', secondsLeft: 6 })
  })
})

describe('inbox', () => {
  it('shows a Telegram card while armed, once', async () => {
    await armed()
    state = server({ inbox: { ...makeCard('t1'), source: 'telegram', title: 'Telegram · Mina' } })
    await m.poll()
    expect(m.view()).toMatchObject({ kind: 'card', cursor: 2 })
    m.doubleTap()
    await m.poll() // server has not cleared it yet
    expect(m.stateName).toBe('armed')
    expect(api.dismiss).toHaveBeenCalledWith('t1')
  })

  it('ignores a tap that lands just as the card opens by itself', async () => {
    await armed()
    state = server({ inbox: makeCard('t1') })
    await m.poll()
    m.tap() // meant as "rewind", the screen had just changed
    await flush()
    expect(api.execute).not.toHaveBeenCalled()
    now += 800
    m.tap()
    await flush()
    expect(api.execute).toHaveBeenCalledWith('t1', [])
  })

  it('follows a Telegram card that was run from the chat', async () => {
    await armed()
    const t1 = { ...makeCard('t1'), source: 'telegram' as const, title: 'Telegram · Mina' }
    state = server({ inbox: t1 })
    await m.poll()
    expect(m.stateName).toBe('card')
    state = server({ inbox: null, job: job('queued', now + 10_000, 't1') })
    await m.poll()
    expect(m.stateName).toBe('queued')
  })

  it('closes a Telegram card that was dismissed from the chat', async () => {
    await armed()
    state = server({ inbox: { ...makeCard('t1'), source: 'telegram', title: 'Telegram · Mina' } })
    await m.poll()
    state = server({ inbox: null })
    await m.poll()
    expect(m.stateName).toBe('armed')
    await m.poll()
    expect(m.stateName).toBe('armed')
  })

  it('does not interrupt a card that is being reviewed', async () => {
    await toCard()
    state = server({ inbox: makeCard('t1') })
    await m.poll()
    expect(m.card!.id).toBe('c1')
  })
})
