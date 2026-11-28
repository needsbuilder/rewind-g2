import { getAdvW, getTextWidth, measureTextWrap } from '@evenrealities/pretext'
import { describe, expect, it } from 'vitest'
import type { Card, Item, Meeting } from '../src/api'
import { BOXES, innerWidth, maxLines, render, type Hud, type View } from '../src/hud'

const LONG = 'WWWW MMMM extraordinarily long text that could never fit on one line of the display '.repeat(3)

const item = (id: string, kind: Item['kind'], line: string, included = true, detail = ''): Item => ({ id, kind, line, detail, included, payload: {} })

const card = (title: string, lines: string[]): Card => ({
  id: 'c1',
  source: 'rewind',
  title,
  createdAt: 0,
  items: lines.map((l, i) => item(`i${i}`, (['calendar', 'gmail', 'notion'] as const)[i % 3], l, i !== 1, title === LONG ? LONG : '')),
})

/** The card the server really returns: every item has a detail, the draft's is its recipient and opening. */
const detailed: Card = {
  ...card('Pricing review', []),
  items: [
    item('a', 'calendar', 'Thu 3:00 PM Pricing review w/ Mina', true, 'Pricing review with Mina, 30 minutes'),
    item('b', 'gmail', 'To Mina: updated deck by Wed', true, '→ mina@acme.co · Hi Mina, I will send you the updated deck by Wednesday.'),
    item('c', 'notion', 'Book the launch venue', true, 'Still needs to be booked'),
  ],
}
const cardView = (c: Card, cursor: number): View => ({ kind: 'card', card: c, cursor, listening: false, busy: null, note: null })

const meeting = (title: string, names: string[]): Meeting => ({
  title,
  start: new Date(1000).toISOString(),
  end: new Date(5000).toISOString(),
  attendees: names.map(n => ({ name: n, email: `${n.split(' ')[0].toLowerCase()}@example.com` })),
})

const armed = (over: Partial<Extract<View, { kind: 'armed' }>> = {}): View => ({
  kind: 'armed', seconds: 30, micOn: true, meter: [0, 1, 2, 3, 5, 7], meeting: null,
  telegram: true, google: true, calendar: true, notion: false, offline: false, now: 3000, ...over,
})

const typical = card('Pricing review', ['Thu 3:00 PM Pricing review w/ Mina', 'Draft to Mina: revised pricing deck', 'Update tier table before Thursday'])
const worst = card(LONG, [LONG, LONG, LONG, LONG, LONG])

const views: Record<string, View> = {
  boot: { kind: 'boot', offline: false },
  bootOffline: { kind: 'boot', offline: true },
  pair: { kind: 'pair', code: '482913', bot: 'rewind_g2_bot' },
  pairLongBot: { kind: 'pair', code: '482913', bot: 'a_really_long_bot_username_that_goes_on_and_on_and_on_bot' },
  armed: armed({ meeting: meeting('Pricing review', ['Mina Park', 'Jun Lee', 'Alex Kim']) }),
  armedLong: armed({ meeting: meeting(LONG, Array(12).fill('Wolfeschlegelsteinhausen Maximilian')) }),
  armedNoMeeting: armed(),
  armedNoGoogle: armed({ google: false }),
  armedMicOff: armed({ micOn: false, offline: true }),
  thinking: { kind: 'thinking', seconds: 30, elapsedMs: 2412 },
  card: { kind: 'card', card: typical, cursor: 3, listening: false, busy: null, note: null },
  cardOnItem: { kind: 'card', card: typical, cursor: 0, listening: false, busy: null, note: null },
  cardListening: { kind: 'card', card: typical, cursor: 1, listening: true, busy: null, note: null },
  cardWorst: { kind: 'card', card: worst, cursor: 2, listening: false, busy: null, note: LONG },
  cardDetailed: cardView(detailed, 3),
  queued: { kind: 'queued', title: LONG, card: null, secondsLeft: 9, busy: false },
  queuedCard: { kind: 'queued', title: 'Pricing review', card: detailed, secondsLeft: 9, busy: false },
  queuedWorst: { kind: 'queued', title: LONG, card: { ...worst, items: worst.items.map(i => ({ ...i, included: true })) }, secondsLeft: 9, busy: false },
  undoing: { kind: 'queued', title: 'Pricing review', card: typical, secondsLeft: 3, busy: true },
  done: {
    kind: 'done', title: 'Pricing review', failed: false,
    rows: [
      { kind: 'calendar', line: 'Thu 3:00 PM Pricing review w/ Mina', ok: true },
      { kind: 'gmail', line: 'x', ok: false, note: 'skipped: Connect Google' },
      { kind: 'notion', line: LONG, ok: true },
    ],
  },
  doneWorst: { kind: 'done', title: LONG, failed: true, rows: Array(6).fill({ kind: 'notion', line: LONG, ok: false, note: `failed: ${LONG}` }) },
  doneEmpty: { kind: 'done', title: 'x', failed: false, rows: [] },
  message: { kind: 'message', text: 'No action heard', sub: 'Heard: “…and lunch was good anyway”', retry: false },
  messageWorst: { kind: 'message', text: LONG, sub: LONG, retry: true },
}

describe('render: every state fits the display', () => {
  for (const [name, view] of Object.entries(views)) {
    it(name, () => {
      const hud = render(view)
      for (const box of Object.values(BOXES)) {
        const text = hud[box.name as keyof Hud]
        const lines = text.split('\n')
        expect(lines.length, `${box.name} line count`).toBeLessThanOrEqual(maxLines(box))
        for (const line of lines) {
          // No line may wrap: a wrapped line would push the rest out of the box.
          expect(measureTextWrap(line, innerWidth(box)).lineCount, `${box.name}: "${line}"`).toBeLessThanOrEqual(1)
          for (const ch of line) expect(getAdvW(ch.codePointAt(0)!), `glyph "${ch}" missing from the G2 font`).toBeGreaterThan(0)
        }
        expect(text.length).toBeGreaterThan(0)
        expect(text.length).toBeLessThan(1000)
      }
    })
  }

  it('the layout itself stays on the 576x288 canvas with room for the lines it promises', () => {
    for (const box of Object.values(BOXES)) {
      expect(box.x + box.width).toBeLessThanOrEqual(576)
      expect(box.y + box.height).toBeLessThanOrEqual(288)
      expect(box.name.length).toBeLessThanOrEqual(16)
    }
    expect(maxLines(BOXES.header)).toBe(1)
    expect(maxLines(BOXES.footer)).toBe(1)
    expect(maxLines(BOXES.body)).toBeGreaterThanOrEqual(5)
    expect(BOXES.header.y + BOXES.header.height).toBeLessThanOrEqual(BOXES.body.y)
    expect(BOXES.body.y + BOXES.body.height).toBeLessThanOrEqual(BOXES.footer.y)
  })
})

describe('render: content', () => {
  it('pair shows the spaced code and where to send it', () => {
    const hud = render(views.pair)
    expect(hud.body).toContain('4   8   2   9   1   3')
    expect(hud.body).toContain('t.me/rewind_g2_bot')
  })

  it('armed shows buffer, meeting, first names and connections', () => {
    const hud = render(views.armed)
    expect(hud.header).toMatch(/^● REWIND 30s/)
    expect(hud.body).toContain('Now: Pricing review')
    expect(hud.body).toContain('with Mina, Jun, Alex')
    expect(hud.body).toContain('Telegram ●   Google ●   Notion ○')
    expect(hud.footer).toBe('tap = rewind')
    expect(render(views.armedMicOff).header).toContain('mic off')
  })

  it('capitalises names that come from an email address and explains a missing Calendar permission', () => {
    const m: Meeting = { ...meeting('Sync', []), attendees: [{ name: 'daniel.kim', email: 'daniel.kim@x.co' }, { name: '', email: 'mina@x.co' }] }
    expect(render(armed({ meeting: m })).body).toContain('with Daniel, Mina')
    expect(render(armed({ calendar: false })).body).toContain('Allow Calendar in Google')
    expect(render(armed({ google: false })).body).toContain('Connect Google')
  })

  it('labels the meeting by time', () => {
    const m = meeting('Sync', ['Mina'])
    expect(render(armed({ meeting: m, now: 500 })).body).toContain('Next: Sync')
    expect(render(armed({ meeting: m, now: 9000 })).body).toContain('Last: Sync')
  })

  it('card starts with the cursor on RUN and counts included items', () => {
    const lines = render(views.card).body.split('\n')
    expect(lines).toHaveLength(5)
    expect(lines[0]).toContain('■ CAL  Thu 3:00 PM')
    expect(lines[1]).toContain('□ MAIL  ')
    expect(lines[2]).toContain('■ TASK  ')
    expect(lines[4]).toBe('▶ RUN 2 actions')
    expect(lines.filter(l => l.startsWith('▶'))).toHaveLength(1)
    expect(render(views.card).footer).toContain('tap = run')
  })

  it('card cursor moves to an item and the hint follows', () => {
    const hud = render(views.cardOnItem)
    expect(hud.body.split('\n')[0]).toMatch(/^▶ ■ CAL/)
    expect(hud.footer).toContain('tap = toggle')
    expect(render(views.cardListening).footer).toBe('Listening… release to apply')
  })

  it('wide rows fit including the cursor indent, which the wrap measurement skips', () => {
    const wide = card('Wide', ['WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', '김민아 박준형 이서연 최지우 정하늘 강도윤 윤서준 임채원', 'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM'])
    for (const cursor of [0, 3]) {
      const lines = render({ kind: 'card', card: wide, cursor, listening: false, busy: null, note: null }).body.split('\n')
      for (const line of lines) expect(getTextWidth(line), line).toBeLessThanOrEqual(innerWidth(BOXES.body))
    }
  })

  it('never shows more than three items, and the detail line still fits', () => {
    expect(render(views.cardWorst).body.split('\n')).toHaveLength(6)
  })

  it('on RUN the card previews the draft: who it goes to and how it starts', () => {
    const lines = render(views.cardDetailed).body.split('\n')
    expect(lines).toHaveLength(6)
    expect(lines[1]).toContain('■ MAIL  To Mina: updated deck by Wed')
    expect(lines[3]).toMatch(/^ {5}→ mina@acme\.co · Hi Mina, I will/)
    expect(lines[5]).toBe('▶ RUN 3 actions')
  })

  it('the detail line follows the cursor, and a calendar conflict wins on RUN', () => {
    expect(render(cardView(detailed, 2)).body.split('\n')[3].trim()).toBe('Still needs to be booked')
    const clash: Card = { ...detailed, items: detailed.items.map(i => (i.kind === 'calendar' ? { ...i, warn: 'Overlaps: Design sync' } : i)) }
    expect(render(cardView(clash, 3)).body.split('\n')[3].trim()).toBe('Overlaps: Design sync')
    expect(render(cardView(clash, 0)).body.split('\n')[3].trim()).toBe('Overlaps: Design sync')
    const skipped: Card = { ...clash, items: clash.items.map(i => (i.kind === 'calendar' ? { ...i, included: false } : i)) }
    expect(render(cardView(skipped, 3)).body.split('\n')[3]).toContain('→ mina@acme.co')
  })

  it('queued lists what is about to be saved, counts down and offers undo', () => {
    const hud = render(views.queuedCard)
    const lines = hud.body.split('\n')
    expect(lines[0]).toBe('· CAL  Thu 3:00 PM Pricing review w/ Mina')
    expect(lines[2]).toBe('· TASK  Book the launch venue')
    expect(lines[4]).toContain('Saving in 9…')
    expect(hud.footer).toBe('double-tap = undo · receipt in Telegram')
    const bare = render(views.queued) // a job picked up from a poll has no card
    expect(bare.body).toContain('Saving in 9…')
    expect(bare.body).toContain('Receipt sent to Telegram')
    expect(bare.footer).toBe('double-tap = undo')
    expect(render(views.undoing).body).toContain('Undoing…')
  })

  it('thinking counts whole seconds and a message says what a tap does', () => {
    expect(render(views.thinking).body).toMatch(/\n +2s$/)
    expect(render(views.message).footer).toBe('tap = back')
    expect(render(views.messageWorst).footer).toBe('tap = retry')
  })

  it('done marks created and skipped items', () => {
    const lines = render(views.done).body.split('\n')
    expect(lines[0]).toBe('√ CAL  Thu 3:00 PM Pricing review w/ Mina')
    expect(lines[1]).toBe('– MAIL  skipped: Connect Google')
  })
})
