import { getAdvW, getTextWidth, measureTextWrap } from '@evenrealities/pretext'
import { describe, expect, it } from 'vitest'
import type { Card, Item, Meeting } from '../src/api'
import { BOXES, innerWidth, maxLines, render, type Hud, type View } from '../src/hud'

const LONG = 'WWWW MMMM extraordinarily long text that could never fit on one line of the display '.repeat(3)

const item = (id: string, kind: Item['kind'], line: string, included = true): Item => ({ id, kind, line, detail: '', included, payload: {} })

const card = (title: string, lines: string[]): Card => ({
  id: 'c1',
  source: 'rewind',
  title,
  createdAt: 0,
  items: lines.map((l, i) => item(`i${i}`, (['calendar', 'gmail', 'notion'] as const)[i % 3], l, i !== 1)),
})

const meeting = (title: string, names: string[]): Meeting => ({
  title,
  start: new Date(1000).toISOString(),
  end: new Date(5000).toISOString(),
  attendees: names.map(n => ({ name: n, email: `${n.split(' ')[0].toLowerCase()}@example.com` })),
})

const armed = (over: Partial<Extract<View, { kind: 'armed' }>> = {}): View => ({
  kind: 'armed', seconds: 30, micOn: true, meter: [0, 1, 2, 3, 5, 7], meeting: null,
  telegram: true, google: true, notion: false, offline: false, now: 3000, ...over,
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
  queued: { kind: 'queued', title: LONG, secondsLeft: 9, busy: false },
  undoing: { kind: 'queued', title: 'Pricing review', secondsLeft: 3, busy: true },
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
  message: { kind: 'message', text: 'No action heard', sub: '' },
  messageWorst: { kind: 'message', text: LONG, sub: LONG },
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

  it('never shows more than three items', () => {
    expect(render(views.cardWorst).body.split('\n')).toHaveLength(5)
  })

  it('queued counts down and offers undo', () => {
    const hud = render(views.queued)
    expect(hud.body).toContain('Committing in 9…')
    expect(hud.body).toContain('Receipt sent to Telegram')
    expect(hud.footer).toBe('double-tap = undo')
  })

  it('done marks created and skipped items', () => {
    const lines = render(views.done).body.split('\n')
    expect(lines[0]).toBe('√ CAL  Thu 3:00 PM Pricing review w/ Mina')
    expect(lines[1]).toBe('– MAIL  skipped: Connect Google')
  })
})
