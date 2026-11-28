# Rewind - G2 app

The glasses side of Rewind. What the product does, the gesture table, the privacy model and the
server setup are in the [root README](../README.md). This file covers working on the app.

## Run

```bash
npm install
npm run dev                       # http://localhost:5173, uses the hosted server by default
npm run simulate                  # Even Hub simulator with automation on port 9898
```

To use another server, copy `.env.example` to `.env.local` and set `VITE_SERVER_URL`.

Without a real server, use the mock (canned data, no dependencies):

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
| `docs/screens/` | simulator screenshots |

Audio is uploaded in exactly one place, `Machine.rewind()`, plus the hold-to-correct clip in
`Machine.edit()`. Keep it that way.
