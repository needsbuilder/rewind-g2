# Rewind - G2 app

The glasses side of Rewind. The G2 microphone feeds a 30-second ring buffer that lives only in
WebView memory. Nothing is uploaded until you tap. One tap sends the last 30 seconds to the
Rewind server, which returns an action card (Calendar event, Gmail draft, Notion task). A second
tap runs it, with a 10-second undo window and a receipt in Telegram.

## Run

```bash
npm install
cp .env.example .env.local        # set VITE_SERVER_URL (defaults to production when unset)
npm run dev                       # http://localhost:5173
npm run simulate                  # Even Hub simulator with automation on port 9898
```

Without the real server, use the mock (canned data, no dependencies):

```bash
npm run mock                      # http://localhost:8787, or PORT=8788 npm run mock
curl localhost:8787/mock/pair     # pretend the Telegram bot paired this device
curl localhost:8787/mock/inbox    # pretend a message was forwarded to the bot
curl localhost:8787/mock/reset
```

In dev, `http://localhost:5173/?tone=20` plays 20 s of test tone into the buffer, and
`window.__rewind.injectPcm(seconds)` does the same from the console. Useful when the simulator
has no microphone access.

```bash
npm test                          # ring buffer, HUD layout fit, state machine
npm run pack                      # builds and writes rewind.ehpk
```

## Gestures

| State | Tap | Double-tap | Swipe | Hold |
|---|---|---|---|---|
| Pair / Armed | rewind the last 30 s (armed) | exit (system confirm) | | |
| Card | toggle item, or run when on RUN | dismiss card | move cursor | speak a correction, release to apply |
| Committing | | undo | | |
| Done | back to armed | revert what was created | | |

The cursor starts on RUN, so the whole flow is two taps.

## Layout

| File | Role |
|---|---|
| `src/ring.ts` | 30 s PCM ring buffer, level meter |
| `src/api.ts` | typed client for the server contract, device token storage |
| `src/hud.ts` | pure view -> text for the three HUD boxes, measured with the G2 font tables |
| `src/machine.ts` | state machine: gestures and server state in, view out |
| `src/main.ts` | Even Hub bridge wiring, HUD writer, polling, mic keep-alive |
| `src/companion.ts` | phone-side UI: pairing, connections, HUD mirror, gesture buttons |
| `mock/server.mjs` | mock of the server contract |
| `docs/screens/` | simulator screenshots of every state |

## Privacy

Audio exists only in the ring buffer (`src/ring.ts`). It is uploaded in exactly one place,
`Machine.rewind()`, when the user taps, and the buffer is cleared at that moment. Push-to-talk
corrections upload only the audio captured while the hold lasted.
