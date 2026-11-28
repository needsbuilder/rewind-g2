// Wiring: Even Hub bridge <-> state machine <-> HUD writer <-> companion UI.

import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  OsEventTypeList,
  AudioInputSource,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'
import { Api, type Store } from './api'
import { mountCompanion } from './companion'
import { BOXES, render, type Hud } from './hud'
import { Machine } from './machine'
import { BYTES_PER_SEC, Ring } from './ring'

const SERVER_URL = (import.meta.env.VITE_SERVER_URL || 'https://rewind-g2.gyb07190.workers.dev').replace(/\/$/, '')
const TICK_MS = 200
const MIC_RETRY_MS = 5000
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const bridge = await waitForEvenAppBridge()

// Device token storage: the bridge store survives WebView resets; localStorage is the fallback.
const store: Store = {
  async get(key) {
    const fromBridge = await bridge.getLocalStorage(key).catch(() => '')
    if (fromBridge) return fromBridge
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  async set(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // storage can be unavailable; the bridge copy below is the primary one
    }
    await bridge.setLocalStorage(key, value).catch(() => false)
  },
}

// Dev only: http://localhost:5173/?fresh=1 forgets the device so pairing can be shown again.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('fresh')) {
  await store.set('rewind.deviceToken', '')
  history.replaceState(null, '', location.pathname)
}

const ring = new Ring()
const machine = new Machine({
  api: new Api(SERVER_URL, store),
  ring,
  now: Date.now,
  // Root-page exit must go through the system confirm dialog (exit mode 1).
  exit: () => void bridge.shutDownPageContainer(1),
  log: message => console.warn(`[rewind] ${message}`),
})

type Gesture = 'tap' | 'double' | 'up' | 'down' | 'holdStart' | 'holdEnd'

let lastGesture = { name: '', via: '', at: 0 }
function gesture(name: Gesture, via = 'ui'): void {
  // Sources disagree on whether a tap arrives as sysEvent or textEvent. If a
  // device ever sends both, the copy in the other envelope is dropped; fast
  // repeats in the same envelope are real gestures and are kept.
  const now = Date.now()
  const echo = name === lastGesture.name && via !== lastGesture.via && now - lastGesture.at < 100
  if (echo) return
  lastGesture = { name, via, at: now }
  if (name === 'tap') machine.tap()
  else if (name === 'double') machine.doubleTap()
  else if (name === 'up') machine.scroll(-1)
  else if (name === 'down') machine.scroll(1)
  else if (name === 'holdStart') machine.holdStart()
  else machine.holdEnd()
  refresh()
}

// ---- HUD: one fixed three-box page, updated in place ------------------------

const first = render(machine.view())
const page = {
  containerTotalNum: 3,
  textObject: Object.values(BOXES).map(
    box =>
      new TextContainerProperty({
        containerID: box.id,
        containerName: box.name,
        xPosition: box.x,
        yPosition: box.y,
        width: box.width,
        height: box.height,
        paddingLength: box.padding,
        borderWidth: box.border,
        borderColor: 6,
        borderRadius: box.border ? 8 : 0,
        content: first[box.name],
        // Exactly one container captures input. Its text never overflows,
        // so every swipe reaches us as a scroll-boundary event.
        isEventCapture: box.name === 'body' ? 1 : 0,
      }),
  ),
}
// create works once per app launch; after a WebView reload the page already
// exists and has to be rebuilt instead.
const created = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))
const pageReady = created === 0 || (await bridge.rebuildPageContainer(new RebuildPageContainer(page)).catch(() => false))
if (!pageReady) console.error(`[rewind] could not create the glasses page (result ${created})`)

const shown: Hud = { ...first }
let target: Hud = first
let writing = false

// BLE writes are slow: send one container at a time, always the newest text.
async function pump(): Promise<void> {
  if (writing) return
  writing = true
  try {
    for (;;) {
      const box = [BOXES.body, BOXES.header, BOXES.footer].find(b => target[b.name] !== shown[b.name])
      if (!box) break
      const content = target[box.name]
      const ok = await bridge
        .textContainerUpgrade(new TextContainerUpgrade({ containerID: box.id, containerName: box.name, content }))
        .catch(() => false)
      if (!ok) break // retried on the next tick
      shown[box.name] = content
    }
  } finally {
    writing = false
  }
}

const companion = mountCompanion(document.querySelector<HTMLElement>('#app')!, name => gesture(name))

function refresh(): void {
  target = render(machine.view())
  void pump()
  companion.update(machine, target)
}

// ---- events -----------------------------------------------------------------

// CLICK_EVENT is 0 and protobuf drops zero values, so a tap arrives with
// eventType undefined. The default must be resolved inside an envelope that
// exists; otherwise every audio frame would read as a tap.
function typeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  return envelope ? (envelope.eventType ?? OsEventTypeList.CLICK_EVENT) : null
}

const GESTURES: [OsEventTypeList, Gesture][] = [
  [OsEventTypeList.DOUBLE_CLICK_EVENT, 'double'],
  [OsEventTypeList.SCROLL_TOP_EVENT, 'up'],
  [OsEventTypeList.SCROLL_BOTTOM_EVENT, 'down'],
  [OsEventTypeList.LONG_PRESS_EVENT, 'holdStart'],
  [OsEventTypeList.LONG_PRESS_RELEASE_EVENT, 'holdEnd'],
  [OsEventTypeList.CLICK_EVENT, 'tap'], // last: it is the default for an empty envelope
]

function onEvent(event: EvenHubEvent): void {
  const pcm = event.audioEvent?.audioPcm
  if (pcm) {
    machine.audio(pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm))
    return
  }
  const envelopes = { sys: typeOf(event.sysEvent), text: typeOf(event.textEvent), list: typeOf(event.listEvent) }
  const types = Object.values(envelopes)
  if (types.includes(OsEventTypeList.SYSTEM_EXIT_EVENT) || types.includes(OsEventTypeList.ABNORMAL_EXIT_EVENT)) {
    cleanup()
    return
  }
  const match = GESTURES.find(([type]) => types.includes(type))
  if (match) gesture(match[1], Object.entries(envelopes).find(([, type]) => type === match[0])![0])
}

const unsubscribe = bridge.onEvenHubEvent(onEvent)

// ---- loop: time, polling, mic keep-alive ------------------------------------

let polling = false
let lastPollAt = 0
let lastMicTryAt = 0

function tick(): void {
  const now = Date.now()
  machine.tick()
  if (!polling && now - lastPollAt >= machine.pollMs()) {
    polling = true
    void machine.poll().finally(() => {
      polling = false
      lastPollAt = Date.now()
      refresh()
    })
  }
  // The mic needs a created page, and capture stops when the WebView is
  // suspended, so (re)open it whenever frames stop arriving.
  if (pageReady && !machine.micOn() && now - lastMicTryAt >= MIC_RETRY_MS) {
    lastMicTryAt = now
    void bridge.audioControl(true, AudioInputSource.Glasses).catch(() => false)
  }
  refresh()
}

const timer = window.setInterval(tick, TICK_MS)
tick()

let cleanedUp = false
function cleanup(): void {
  if (cleanedUp) return
  cleanedUp = true
  window.clearInterval(timer)
  void bridge.audioControl(false).catch(() => false)
  ring.clear()
  unsubscribe()
}
window.addEventListener('beforeunload', cleanup)

// Debug hook for testing without a microphone (simulator automation, console).
declare global {
  interface Window {
    __rewind: { machine: Machine; ring: Ring; gesture: (g: Gesture) => void; injectPcm: (seconds?: number, hz?: number) => Promise<void> }
  }
}
window.__rewind = {
  machine,
  ring,
  gesture,
  /** Feeds a sine tone through the same path as mic frames, in real time. */
  async injectPcm(seconds = 5, hz = 220) {
    const frame = BYTES_PER_SEC / 10
    for (let n = 0; n < seconds * 10; n++) {
      const pcm = new Uint8Array(frame)
      const view = new DataView(pcm.buffer)
      for (let i = 0; i < frame / 2; i++) {
        const t = (n * (frame / 2) + i) / 16000
        view.setInt16(i * 2, Math.sin(2 * Math.PI * hz * t) * 9000 * Math.abs(Math.sin(t * 1.3)) ** 4, true)
      }
      onEvent({ audioEvent: { audioPcm: pcm } } as EvenHubEvent)
      await sleep(100)
    }
  },
}
// Dev only: http://localhost:5173/?tone=20 plays 20 s of test tone into the buffer.
const tone = Number(new URLSearchParams(location.search).get('tone'))
if (import.meta.env.DEV && tone > 0) void window.__rewind.injectPcm(tone)

console.log(`[rewind] ready (server ${SERVER_URL}, page ${pageReady ? 'ok' : 'failed'})`)
