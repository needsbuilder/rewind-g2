// Phone-side companion UI (the WebView the Even app shows): pairing, connection
// status, a mirror of the glasses, and gesture buttons for testing.

import type { Hud } from './hud'
import { KIND_TAG } from './hud'
import type { Machine } from './machine'

type Gesture = 'tap' | 'double' | 'up' | 'down' | 'holdStart' | 'holdEnd'

const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)

export function mountCompanion(root: HTMLElement, onGesture: (g: Gesture) => void) {
  root.innerHTML = `
    <header><h1>Rewind</h1><p>Last 30s stays on this device until you tap.</p></header>
    <section data-s="pair"></section>
    <section data-s="status"></section>
    <section>
      <h2>Glasses</h2>
      <pre data-s="hud"></pre>
      <div class="gestures">
        <button data-g="tap">Tap</button><button data-g="up">Up</button><button data-g="down">Down</button>
        <button data-g="hold">Hold</button><button data-g="double">Double</button>
      </div>
    </section>
    <section data-s="card"></section>
    <section data-s="transcript"></section>`

  for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-g]')) {
    const g = button.dataset.g!
    if (g === 'hold') {
      // Push-to-talk: speak while the button is held down.
      button.addEventListener('pointerdown', () => onGesture('holdStart'))
      for (const end of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(end, () => onGesture('holdEnd'))
    } else {
      button.addEventListener('click', () => onGesture(g as Gesture))
    }
  }

  // Sections are re-rendered only when their HTML changes, so links stay tappable.
  const last: Record<string, string> = {}
  const set = (name: string, html: string) => {
    if (last[name] === html) return
    last[name] = html
    root.querySelector<HTMLElement>(`[data-s="${name}"]`)!.innerHTML = html
  }

  return {
    update(machine: Machine, hud: Hud) {
      const s = machine.server
      set(
        'pair',
        !s
          ? '<h2>Pairing</h2><p>Connecting to the Rewind server…</p>'
          : s.paired
            ? ''
            : `<h2>Pair with Telegram</h2><p class="code">${esc(s.pairCode)}</p>
               <p><a href="${esc(s.deepLink)}" target="_blank" rel="noopener">Open the Rewind bot</a> and press Start, or send it this code.</p>`,
      )

      const row = (label: string, value: string | undefined) =>
        `<tr><th>${label}</th><td>${value ? esc(value) : 'Not connected'}</td></tr>`
      set(
        'status',
        s?.paired
          ? `<h2>Connections</h2><table>
               ${row('Telegram', s.telegram ? s.telegram.name || `@${s.telegram.username}` : undefined)}
               ${row('Google', s.google?.email)}
               ${row('Notion', s.notion?.workspace)}
               ${row('Microphone', machine.micOn() ? 'Listening on this device' : 'Off')}
             </table>
             <p><a href="${esc(s.connectUrl)}" target="_blank" rel="noopener">${s.google && s.notion ? 'Manage connections' : 'Connect Google and Notion'}</a></p>`
          : '',
      )

      // The HUD centres text with measured spaces; in this monospace mirror that padding is dropped.
      const body = hud.body.replace(/^ {6,}/gm, '')
      set('hud', esc(`${hud.header}\n\n${body}\n\n${hud.footer}`))

      const card = machine.card
      set(
        'card',
        card
          ? `<h2>${esc(card.title)}</h2><table>${card.items
              .map(i => `<tr><th>${i.included ? '' : '<s>'}${KIND_TAG[i.kind]}${i.included ? '' : '</s>'}</th><td>${esc(i.line)}<br><small>${esc(i.detail)}</small></td></tr>`)
              .join('')}</table>`
          : '',
      )
      set('transcript', machine.lastTranscript ? `<h2>Last transcript</h2><p>${esc(machine.lastTranscript)}</p>` : '')
    },
  }
}
