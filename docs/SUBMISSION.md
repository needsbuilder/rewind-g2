# DoraHacks submission text

## Project name

Rewind

## Tagline (71 characters)

Tap once. The last 30 seconds become calendar events, drafts and tasks.

## Tracks

- Main track: 04 AI Assistants & Work (Claude, Google Calendar, Gmail, Notion)
- Special prize: Best Telegram integration

## One sentence: what the default Even AI cannot do

Even AI only listens after you wake it up; Rewind captures the 30 seconds that already happened and turns them into verified Calendar events, Gmail drafts, Notion tasks, and Telegram receipts in one tap.

## Short description (about 180 words)

**Problem.** Commitments are made mid-conversation: "pricing review Thursday at three", "I'll send Mina the deck by Wednesday". By the time you wake an assistant and repeat them, the meeting has moved on, so they get written down late or not at all.

**Who it is for.** People who spend their day in meetings and hallway conversations and keep their work in Google Calendar, Gmail and Notion.

**How it works.** Rewind keeps the last 30 seconds of G2 microphone audio in a ring buffer in memory. Nothing is uploaded until you tap. One tap sends that clip to a Cloudflare Worker: Deepgram transcribes it and Claude turns it into at most three actions, grounded on the attendees of the meeting currently on your Google Calendar. The glasses show a three-line card. Hold to correct it by voice ("make it Friday at four"), tap again to run. After a 10 second undo window Rewind creates the Calendar event, the Gmail draft and the Notion task, and a Telegram bot posts a receipt with a Revert button. The same bot pairs the glasses, hosts the account connection, and turns forwarded messages into cards.

**Track.** 04 AI Assistants & Work, plus Best Telegram integration.

## Long description (about 400 words)

Every voice assistant on glasses has the same order of operations: wake it, then speak. Real commitments happen the other way round. Someone proposes a time, you promise a file, a task gets mentioned in passing, and only afterwards do you realise it should have been captured. Rewind is built for that moment.

**Capture after the fact.** While Rewind is open, the G2 microphone feeds a 30 second ring buffer that lives only in WebView memory and is overwritten continuously. A single tap is the only thing that uploads audio, and it uploads only that clip.

**Grounded actions, not a transcript.** The server sends the clip to Deepgram and the transcript to Claude, together with the meeting you are in right now, read from Google Calendar. That is how "Mina" becomes her real email address. Addresses can only come from the meeting's attendees or from text that literally contains them, so the model cannot invent a recipient. Each proposed event is checked against your calendar and the card shows `Overlaps: <event>` if the slot is taken. A promise becomes an AI-written Gmail draft to the right person plus a dated task.

**Built for 576x288 and two taps.** The card is three lines tagged CAL, MAIL and TASK, a detail line for the item under the cursor, and RUN. The cursor starts on RUN, so the full flow is tap, glance, tap. Swipe and tap unticks an item. Hold and speak a short correction and only the affected item changes. Text is measured against the G2 font tables so a line never wraps. In the simulator against the hosted server, tap to card takes about 4 seconds with a full 30 second clip and about 3 seconds for a single sentence.

**Safe by default.** Nothing is written for 10 seconds after RUN and a double-tap cancels. Email is only ever saved as a draft. Events are created without invitation emails. After the write, a double-tap on the glasses or the Revert button in Telegram deletes what was created. Audio and transcripts are not stored on the server, and tokens are kept per device in a Durable Object.

**Telegram as the companion.** The bot pairs the glasses with a 6-digit code, hands out the Google and Notion connect link, confirms each connection, and sends a receipt for every run with links, a preview of the draft and a working Undo or Revert button. Forward any message to the bot and it appears on the glasses as a card you can run with one tap.

All code was written during the hackathon. It was developed and tested in the Even Hub simulator with real Google, Notion and Telegram accounts.

## API feature requests

1. **Even Hub SDK: background microphone.** Keep delivering `audioPcm` while another app is on screen, or offer a system gesture that hands the last N seconds to an app. Rewind can only remember what was said while it is the foreground app.
2. **Even Hub SDK: text styling.** Font size, bold, alignment and a few more glyphs such as a check mark. We centre text by padding with measured spaces and use `√` as a tick.
3. **Even Hub SDK: unambiguous input events.** `CLICK_EVENT` is `0`, so protobuf drops it and a tap arrives with no event type. `LONG_PRESS_RELEASE_EVENT` can be lost, so push-to-talk needs a safety timeout. A non-zero click type and a guaranteed release or cancel event would fix both.
4. **Even Hub SDK: native confirm toast with countdown and haptic.** A system "Saving in 10 s, double-tap to undo" overlay and a short haptic or tone on success. Today the countdown is redrawn over Bluetooth every second and there is no non-visual confirmation.
5. **Gmail API: a drafts-only scope.** `gmail.compose` is the narrowest scope that can create a draft and it also allows sending. A `gmail.drafts` scope would let the consent screen match what the app does.

## Links

- Repository: https://github.com/needsbuilder/rewind-g2
- Demo video (2:55): https://github.com/needsbuilder/rewind-g2/releases/download/v1.0.0/rewind-demo.mp4
- Hosted app for the Even Hub simulator: `evenhub-simulator https://rewind-g2-app.pages.dev`
- Packaged app: https://github.com/needsbuilder/rewind-g2/releases/download/v1.0.0/rewind.ehpk
- Telegram bot: https://t.me/RewindG2Bot
- Server: https://rewind-g2.gyb07190.workers.dev (Cloudflare Worker)

## Demo video chapters

Recorded live in the Even Hub simulator against the hosted server, with real Google Calendar, Gmail, Notion and Telegram accounts. The three-person conversation is synthetic speech played into the simulator's microphone. Every object created in the video was reverted afterwards.

| Time | What happens |
|---|---|
| 0:00 | The one sentence: what Rewind does that Even AI alone cannot |
| 0:13 | Pair the glasses: the 6-digit code goes to @RewindG2Bot |
| 0:24 | Connect Google (Calendar events and Gmail drafts only) and Notion from the bot's link |
| 0:56 | Each connection is confirmed in Telegram, the glasses show three accounts |
| 1:02 | A real meeting from Google Calendar, with attendees |
| 1:12 | The conversation happens, nothing is uploaded |
| 1:32 | One tap: a card with an event, a Gmail draft to Mina's real address and a task |
| 1:39 | Hold to correct by voice: "make it Friday at four" |
| 1:50 | Second tap: 10-second undo window, receipt with Undo in Telegram, then Done |
| 2:08 | The real Calendar event, Gmail draft and Notion task |
| 2:17 | Revert from Telegram deletes all of it |
| 2:23 | A Telegram message becomes a card on the glasses and runs with one tap |
| 2:45 | Privacy and safety summary |
