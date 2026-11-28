# Rewind

Tap your Even G2 once and the last 30 seconds of conversation become a Calendar event, a Gmail draft and a Notion task, checked against the meeting you are in.

> Even AI only listens after you wake it up; Rewind captures the 30 seconds that already happened and turns them into verified Calendar events, Gmail drafts, Notion tasks, and Telegram receipts in one tap.

Built for Heads Up: Even Realities Hackathon. Track **04 AI Assistants & Work** (Claude, Google Calendar, Gmail, Notion), also entered for **Best Telegram integration**.

**Demo video (2:55):** [rewind-demo.mp4](https://github.com/needsbuilder/rewind-g2/releases/download/v1.0.0/rewind-demo.mp4) · **Try it:** `evenhub-simulator https://rewind-g2-app.pages.dev` · **Bot:** [@RewindG2Bot](https://t.me/RewindG2Bot) · **Package:** [rewind.ehpk](https://github.com/needsbuilder/rewind-g2/releases/download/v1.0.0/rewind.ehpk)

| Armed | Card | Voice correction |
|---|---|---|
| ![Armed](app/docs/screens/02-armed.png) | ![Card](app/docs/screens/04-card.png) | ![Edited card](app/docs/screens/07-card-edited.png) |

| Saving, 10 s undo | Done |
|---|---|
| ![Saving](app/docs/screens/08-queued.png) | ![Done](app/docs/screens/09-done.png) |

## The moment

You are in a meeting. Someone says "let's do the pricing review Thursday at three", you answer "I'll send Mina the updated deck by Wednesday", and somebody adds "we still need to book the venue". By the time you would have woken an assistant and repeated all of that, the conversation has moved on. With Rewind you tap the temple once, glance at three lines, and tap again.

## How it works

```
G2 mic --> 30 s ring buffer (WebView memory only, overwritten continuously)
              |
              | tap 1: upload this clip, clear the buffer
              v
        Cloudflare Worker --> Deepgram nova-3 (speech to text)
              |           --> Claude Haiku (transcript + current meeting -> actions)
              |           --> Google Calendar (does the proposed slot overlap anything?)
              v
        Action card on the glasses: up to 3 lines + RUN
              |
              | tap 2: RUN, 10 s "Saving in N..." window, double-tap = undo
              v
        Calendar event + Gmail draft + Notion task
              |
              v
        Telegram receipt with links and an Undo / Revert button
```

1. The G2 microphone feeds a 30 second ring buffer. Nothing is uploaded while you are just wearing the glasses.
2. One tap sends the buffer to the server. It is transcribed, and Claude turns it into at most three actions. The prompt includes the meeting you are in (title, time, attendees) from your Google Calendar, so "Mina" resolves to her real address.
3. The card shows one line per action, plus a detail line: the recipient and opening of the draft, or `Overlaps: <event>` when the slot is already taken.
4. Hold and say "make it Friday at four" to correct the card. Swipe to an item and tap to untick it.
5. Tap RUN. For 10 seconds nothing is written and a double-tap cancels. After that the items are created and the receipt in Telegram gets a Revert button that deletes them again.

A promise such as "I'll send Mina the deck by Wednesday" becomes an AI-written Gmail draft to Mina plus a dated task, when the card has room.

## Gestures

| Screen | Tap | Double-tap | Swipe | Hold |
|---|---|---|---|---|
| Armed | rewind the last 30 s | exit (system confirm) | | |
| Card | toggle the item, or run when on RUN | dismiss the card | move the cursor | speak a correction, release to apply |
| Saving (10 s) | | undo, nothing is written | | |
| Done | back to armed | revert what was created | | |

The cursor starts on RUN, so the normal flow is two taps. Items whose account is not connected start unticked, so `RUN n actions` only counts what can be written.

## What it reads and writes

| Service | Reads | Writes |
|---|---|---|
| Google Calendar | the meeting you are in, just left (2 h) or are about to join (30 min), with attendees; events in a proposed slot for the overlap check | inserts events on the primary calendar |
| Gmail | nothing | creates drafts. Rewind has no code path that sends mail |
| Notion | finds the `Rewind Tasks` database | creates that database once, then one page per task (Name, Due, Status, Source) |
| Telegram bot | the pairing code, commands, and messages you forward to it | pairing confirmation, connect link, receipts with Undo / Revert, forwarded-message cards |

Telegram bot ([@RewindG2Bot](https://t.me/RewindG2Bot)) in detail:

- **Pairing.** The glasses show a 6-digit code. Send it to the bot, or open the deep link.
- **Account connection.** The bot replies with a `Connect Google & Notion` button that opens the connect page. Each successful connection is confirmed in the chat.
- **Receipts.** Every run posts a receipt with the items, a quoted preview of the draft, and an Undo button. After the 10 seconds it becomes links to the created objects and a Revert button.
- **Forwarded messages.** Forward or type any message and it becomes a card on the glasses. The same card has `Run now` and `Dismiss` buttons in the chat.
- **One card, two places.** Run or dismiss a card in the chat and the glasses follow it to the countdown or back to the armed screen. Run it on the glasses and the chat buttons are removed, so nothing goes stale.
- **Commands.** `/status` (connections), `/undo` (undo or revert the last run), `/help`.

## Privacy and safety

| Data | Where it goes | Kept? |
|---|---|---|
| Microphone audio | 30 s ring buffer in WebView memory (`app/src/ring.ts`) | Never written to storage. Old audio is overwritten continuously |
| The clip you tap | Sent to the Worker on tap, forwarded to Deepgram with `mip_opt_out=true` | Not stored by the server. The buffer is cleared on tap |
| A voice correction | Only the audio captured while you hold | Not stored |
| Transcript | Sent to Anthropic (Claude) with the meeting title, time and attendees. Returned to the phone for display | Not stored. Server logs contain timings only |
| Cards | Device Durable Object, includes draft bodies | Latest 30 cards per device |
| Google and Notion tokens | Device Durable Object (SQLite), one object per pair of glasses | Until you reconnect or revoke access |
| Device token | Even app local storage on the phone | The server stores only its SHA-256 hash |

Rules the code enforces:

- Audio leaves the device in two places only: `Machine.rewind()` on a tap, and a hold-to-correct on a card.
- Email is saved as a draft and never sent.
- Events are created with `sendUpdates=none`, so no invitation email goes out.
- Recipient and attendee addresses can only come from the current meeting's attendees or from text that literally contains the address. The model cannot invent one.
- Nothing is written for 10 seconds after RUN. Undo cancels it. Revert deletes the event and the draft and archives the Notion page.
- Undo and Revert in Telegram only work from the chat the glasses are paired with. The webhook checks Telegram's secret token header, and the OAuth callback is tied to the browser that started it.
- If you leave Calendar or Gmail unticked on Google's consent screen, that item is reported as skipped (`Allow Calendar in Google`) and the rest still runs.
- API keys live in Worker secrets. Nothing secret is in the app bundle or the repository.

## Architecture

| Path | What it is |
|---|---|
| `app/` | G2 web app: Vite + TypeScript, Even Hub SDK 0.0.16. Ring buffer, state machine, measured text layout for 576x288, phone-side companion page |
| `server/` | Cloudflare Worker (Hono). One `Device` Durable Object per pair of glasses holds pairing, tokens, cards and jobs, and uses its alarm for the 10 s commit delay. One `Index` object maps codes and token hashes to devices |

Models: Deepgram `nova-3` (multilingual mode, attendee names passed as key terms) and Claude `claude-haiku-5-5` with structured JSON output, thinking off and a cached system prompt. `claude-haiku-4-5` is the fallback.

Measured in the simulator against the hosted server:

| Step | Time |
|---|---|
| Tap to card, full 30 s clip | 3.8 to 4.4 s (speech to text 1.3 to 1.6 s, Claude 1.8 to 2.8 s) |
| Tap to card, one short sentence | 2.9 s |
| Voice correction to updated card | about 2.5 s |
| Double-tap on Done to Reverted | 2.2 s |

## Run it

### Quickest: hosted app in the simulator

No build needed. Needs Node.js and a microphone.

```bash
npm i -g @evenrealities/evenhub-simulator
evenhub-simulator https://rewind-g2-app.pages.dev
```

### From source, against the hosted server

```bash
npm i -g @evenrealities/evenhub-simulator
cd app
npm install
npm run dev        # http://localhost:5173, talks to https://rewind-g2.gyb07190.workers.dev
npm run simulate   # in a second terminal
```

1. The simulator shows a 6-digit code. Send it to [@RewindG2Bot](https://t.me/RewindG2Bot).
2. Tap `Connect Google & Notion` in the bot's reply. Connect Google (tick both Calendar and Gmail) and Notion (share at least one page, the task database is created under it).
3. The armed screen now shows your current meeting and three filled dots. Say something actionable, then tap. The Tap button on the companion page (localhost:5173) does the same.

Google sign-in on the hosted server is in OAuth testing mode. To connect Google, ask to be added as a test user (open an issue with your Google address or message the author on the hackathon Discord), or self-host as below. Notion, Telegram and the card itself work without it: Calendar and Gmail items are then shown unticked.

No accounts at all: `npm run mock` in `app/` starts a canned server on port 8787. Set `VITE_SERVER_URL=http://localhost:8787` in `app/.env.local`.

### Self-host the server

```bash
cd server
npm install
cp .dev.vars.example .dev.vars     # for wrangler dev
npx wrangler deploy                # creates the Worker and both Durable Objects
```

Set each of these with `npx wrangler secret put <NAME>`:

| Secret | Value |
|---|---|
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `DEEPGRAM_API_KEY` | Deepgram API key |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | From @BotFather, username without `@` |
| `TELEGRAM_WEBHOOK_SECRET` | Any random string |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client, see below |
| `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | Notion public integration, see below |
| `PUBLIC_URL` | The Worker URL, for example `https://rewind-g2.<you>.workers.dev` |
| `NOTION_TOKEN` (optional) | Internal integration token used for devices that have not connected Notion. Leave unset on a shared server |

Telegram webhook:

```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=$PUBLIC_URL/telegram/webhook" \
  -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","callback_query"]'
```

Google: in Google Cloud, enable the Calendar API and the Gmail API, create an OAuth client of type Web application with redirect URI `$PUBLIC_URL/oauth/google/callback`, and add the scopes `openid`, `email`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/gmail.compose`. While the consent screen is in testing mode, add your account as a test user.

Notion: create a public integration with redirect URI `$PUBLIC_URL/oauth/notion/callback` and the capabilities to read, insert and update content.

Then point the app at your server: set `VITE_SERVER_URL` in `app/.env.local` and replace the host in the `network` whitelist of `app/app.json`.

### Package

```bash
cd app && npm run pack    # builds and writes app/rewind.ehpk
```

### Tests

```bash
cd app && npm test                        # 80 tests: ring buffer, HUD fit on 576x288, state machine
cd server && npm test && npm run typecheck   # 39 tests: time handling, card rules, scopes, receipts
cd server && npm run dev                  # then, in another terminal:
npm run smoke                             # speaks a clip with macOS say, posts it, prints card and timings
```

## Built during the hackathon

All code in this repository was written during the hackathon window, after November 23, 2026. There is no pre-existing code.

## Known limitations

- Developed and tested in the Even Hub simulator only. It has not run on physical G2 glasses.
- Tested with English speech. Speech to text runs in Deepgram's multilingual mode, other languages are untested.
- The buffer only fills while Rewind is the app on screen (see request 1 below).
- Text messages only in the Telegram inbox. No photos, voice notes or files.
- A voice correction to a draft does not update the reminder task created with it.
- Pair codes do not expire and the connect link is not rotated. There is no delete-my-data command yet: revoke Rewind in your Google and Notion settings to cut access.
- The calendar overlap warning, the partial Google consent path and the Telegram `/undo` and `Run now` buttons are covered by unit tests but were not all exercised against live accounts.

## API feature requests

1. **Even Hub SDK: background microphone.** Let an app keep receiving `audioPcm` while another app is on screen, or expose a system gesture that hands the last N seconds to an app. Rewind can only remember what was said while it is in the foreground, and `main.ts` has to re-arm the mic on a timer.
2. **Even Hub SDK: text styling.** Font size, bold, alignment and a few more glyphs (check mark, small arrows). `hud.ts` centres text by padding with spaces measured against the firmware glyph tables, and uses `√` because no check mark exists.
3. **Even Hub SDK: unambiguous input events.** `CLICK_EVENT` is `0`, so protobuf drops it and a tap arrives with `eventType` undefined, which has to be told apart from audio frames. `LONG_PRESS_RELEASE_EVENT` can be lost, so push-to-talk needs a 15 s safety timeout. A non-zero click type and a guaranteed release or cancel event would remove both workarounds.
4. **Even Hub SDK: native confirm toast with countdown and haptic.** A system "Saving in 10 s, double-tap to undo" overlay plus a short haptic or tone on success. Today the countdown is redrawn over Bluetooth every second and there is no non-visual confirmation that a write happened.
5. **Gmail API: a drafts-only scope.** `gmail.compose` is the narrowest scope that can create a draft, and it also allows sending. A `gmail.drafts` scope would let the consent screen state what the app really does.

## License

MIT, see [LICENSE](LICENSE).
