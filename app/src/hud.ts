// Pure layout: view model -> the three text blocks shown on the G2 display.
//
// The G2 has one proportional font (27 px line height), no alignment and no
// font sizes, so layout is done with measured text: every line is truncated to
// the container's inner width with the firmware glyph tables (pretext), and
// centring is done by padding with spaces. Only glyphs present in the firmware
// font are used (no check mark or small triangle exists; "√" and "▶" do).

import { getTextWidth, measureTextWrap } from '@evenrealities/pretext'
import type { Card, ItemKind, Meeting } from './api'

export const LINE_HEIGHT = 27

export interface Box {
  id: number
  name: 'header' | 'body' | 'footer'
  x: number
  y: number
  width: number
  height: number
  padding: number
  border: number
}

/** Fixed page layout. It never changes, so the page is never rebuilt. */
export const BOXES: Record<Box['name'], Box> = {
  header: { id: 1, name: 'header', x: 0, y: 0, width: 576, height: 40, padding: 6, border: 0 },
  body: { id: 2, name: 'body', x: 0, y: 42, width: 576, height: 200, padding: 14, border: 1 },
  footer: { id: 3, name: 'footer', x: 0, y: 246, width: 576, height: 40, padding: 6, border: 0 },
}

export const innerWidth = (b: Box) => b.width - 2 * (b.padding + b.border)
export const maxLines = (b: Box) => Math.floor((b.height - 2 * (b.padding + b.border)) / LINE_HEIGHT)

export interface DoneRow {
  kind: ItemKind
  line: string
  ok: boolean
  /** Why it did not happen, e.g. "skipped: Connect Google". */
  note?: string
}

export type View =
  | { kind: 'boot'; offline: boolean }
  | { kind: 'pair'; code: string; bot: string }
  | {
      kind: 'armed'
      seconds: number
      micOn: boolean
      /** Recent mic levels, 0..7, oldest first. */
      meter: number[]
      meeting: Meeting | null
      telegram: boolean
      google: boolean
      /** False when Google is connected but the Calendar permission was not granted. */
      calendar: boolean
      notion: boolean
      offline: boolean
      now: number
    }
  | { kind: 'thinking'; seconds: number; elapsedMs: number }
  | { kind: 'card'; card: Card; cursor: number; listening: boolean; busy: string | null; note: string | null }
  | { kind: 'queued'; title: string; card: Card | null; secondsLeft: number; busy: boolean }
  | { kind: 'done'; title: string; rows: DoneRow[]; failed: boolean }
  | { kind: 'message'; text: string; sub: string; retry: boolean }

export interface Hud {
  header: string
  body: string
  footer: string
}

export const KIND_TAG: Record<ItemKind, string> = { calendar: 'CAL', gmail: 'MAIL', notion: 'TASK' }

const BARS = '▁▂▃▄▅▆▇█'
const CURSOR = '▶ '
const NO_CURSOR = '     ' // five spaces are exactly as wide as the cursor
const SPACE_PX = getTextWidth(' ')

// measureTextWrap ignores leading spaces, but the display draws them (the cursor indent), so both are checked.
const fitsOneLine = (text: string, px: number) => getTextWidth(text) <= px && measureTextWrap(text, px).lineCount <= 1

/** Makes text a single display line of at most `px`, ending in "…" if cut. */
function truncate(text: string, px: number, prefix = ''): string {
  const chars = [...text.replace(/[\r\n\t]+/g, ' ').trim()]
  if (fitsOneLine(prefix + chars.join(''), px)) return prefix + chars.join('')
  // Measured with the firmware's own wrap rule, so a kept line can never wrap.
  let keep = chars.length
  while (keep > 0 && !fitsOneLine(`${prefix}${chars.slice(0, keep).join('').trimEnd()}…`, px)) keep--
  return `${prefix}${chars.slice(0, keep).join('').trimEnd()}…`
}

const fit = (text: string, box: Box) => truncate(text, innerWidth(box))

function centre(text: string, box: Box): string {
  const line = fit(text, box)
  const pad = Math.floor((innerWidth(box) - getTextWidth(line)) / 2 / SPACE_PX)
  return ' '.repeat(Math.max(0, pad)) + line
}

/** Fits a row made of a fixed prefix and free text. */
function row(prefix: string, text: string, box: Box): string {
  return truncate(text, innerWidth(box), prefix)
}

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

function meetingLines(meeting: Meeting | null, google: boolean, calendar: boolean, now: number): string[] {
  if (!meeting) {
    return [!google ? 'Connect Google for meeting context' : calendar ? 'No meeting on your calendar' : 'Allow Calendar in Google for context']
  }
  const start = Date.parse(meeting.start)
  const end = Date.parse(meeting.end)
  const when = now < start ? 'Next' : now > end ? 'Last' : 'Now'
  const names = meeting.attendees.map(a => capital((a.name || a.email).trim().split(/[\s@.]/)[0])).filter(Boolean)
  const shown = names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '')
  return [`${when}: ${meeting.title}`, shown ? `with ${shown}` : '']
}

function body(lines: string[]): string {
  return lines.slice(0, maxLines(BOXES.body)).join('\n')
}

export function render(view: View): Hud {
  const { header: H, body: B, footer: F } = BOXES
  const hud = (header: string, lines: string[], footer: string): Hud => ({
    header: fit(header, H),
    body: body(lines),
    footer: fit(footer, F) || ' ', // an empty update could be dropped by the bridge
  })

  switch (view.kind) {
    case 'boot':
      return hud('REWIND', ['', centre(view.offline ? 'Cannot reach server, retrying…' : 'Connecting…', B)], '')

    case 'pair':
      return hud(
        'REWIND',
        [
          centre('Pair with Telegram', B),
          '',
          centre(view.code.split('').join('   '), B),
          '',
          centre(`t.me/${view.bot} → send code`, B),
        ],
        'waiting for Telegram…',
      )

    case 'armed': {
      const dot = (on: boolean) => (on ? '●' : '○')
      const header = view.micOn
        ? `● REWIND ${Math.round(view.seconds)}s   ${view.meter.map(m => BARS[m]).join('')}`
        : '○ REWIND   mic off'
      const meeting = meetingLines(view.meeting, view.google, view.calendar, view.now).map(l => fit(l, B))
      while (meeting.length < 2) meeting.push('')
      return hud(
        header,
        [...meeting, '', '', fit(`Telegram ${dot(view.telegram)}   Google ${dot(view.google)}   Notion ${dot(view.notion)}`, B)],
        view.offline ? 'offline, retrying…' : view.micOn ? 'tap = rewind' : 'waiting for microphone',
      )
    }

    case 'thinking':
      return hud(
        '● REWIND',
        [
          '',
          centre(`Rewinding last ${Math.max(1, Math.round(view.seconds))}s…`, B),
          '',
          // Whole seconds: every change is a Bluetooth write, and the card must not queue behind stale frames.
          centre(`${Math.floor(view.elapsedMs / 1000)}s`, B),
        ],
        'only this clip was sent',
      )

    case 'card': {
      const items = view.card.items.slice(0, 3)
      const onRun = view.cursor >= items.length
      const count = items.filter(i => i.included).length
      const rows = items.map((item, i) =>
        row(`${i === view.cursor ? CURSOR : NO_CURSOR}${item.included ? '■' : '□'} ${KIND_TAG[item.kind]}  `, item.line, B),
      )
      const run = `${onRun ? CURSOR : NO_CURSOR}RUN ${count} action${count === 1 ? '' : 's'}`
      const hint = view.listening
        ? 'Listening… release to apply'
        : (view.busy ?? view.note ?? `tap = ${onRun ? 'run' : 'toggle'} · hold = correct · 2x tap = dismiss`)
      // One more line under the rows: what the item under the cursor will really do (the recipient and
      // opening of a draft, or a calendar conflict). On RUN it previews the most important one.
      const included = items.filter(i => i.included)
      const focus = onRun ? (included.find(i => i.warn) ?? included.find(i => i.kind === 'gmail') ?? included[0]) : items[view.cursor]
      const detail = focus?.warn ?? focus?.detail
      return hud(view.card.title, [...rows, ...(detail ? [row(NO_CURSOR, detail, B)] : []), '', run], hint)
    }

    case 'queued': {
      // Shows what is about to be written: this is the moment the user decides whether to undo.
      const rows = (view.card?.items ?? []).filter(i => i.included).slice(0, 3).map(i => row(`· ${KIND_TAG[i.kind]}  `, i.line, B))
      const status = centre(view.busy ? 'Undoing…' : `Saving in ${view.secondsLeft}…`, B)
      return hud(
        view.title,
        rows.length ? [...rows, '', status] : ['', status, '', centre('Receipt sent to Telegram', B)],
        view.busy ? '' : rows.length ? 'double-tap = undo · receipt in Telegram' : 'double-tap = undo',
      )
    }

    case 'done': {
      const rows = view.rows
        .slice(0, 4)
        .map(r => row(`${r.ok ? '√' : '–'} ${KIND_TAG[r.kind]}  `, r.ok ? r.line : (r.note ?? 'failed'), B))
      return hud(
        view.failed ? 'Nothing saved' : 'Done',
        rows.length ? rows : [centre('Nothing was created', B)],
        'tap = ok · double-tap = revert',
      )
    }

    case 'message':
      return hud('REWIND', ['', centre(view.text, B), '', view.sub ? centre(view.sub, B) : ''], view.retry ? 'tap = retry' : 'tap = back')
  }
}
