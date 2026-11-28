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

## Demo video shot list (3:00)

Organizer checklist covered: one real moment start to finish (shots 4 to 8), live with real data (4 to 10), account connection step by step (2 and 3), the Even AI sentence (1 and 11).

| # | Time | On screen | Voiceover |
|---|---|---|---|
| 1 | 0:00 - 0:12 | Title card, then the simulator on the armed screen | "Even AI only listens after you wake it up. Rewind captures the 30 seconds that already happened and turns them into verified Calendar events, Gmail drafts, Notion tasks and Telegram receipts in one tap." |
| 2 | 0:12 - 0:30 | Fresh install: pairing screen with the 6-digit code. Telegram: send the code to @RewindG2Bot, bot replies "Rewind is paired with your glasses" | "Setup is three steps. Send the code on the glasses to the Telegram bot." |
| 3 | 0:30 - 0:55 | Tap `Connect Google & Notion`. Connect page, Google consent with Calendar and Gmail ticked, Notion page picker. Bot confirms "Google connected ... Calendar, Gmail" and "Notion connected". Glasses: three filled dots | "Connect Google and Notion from the bot's link. Each connection is confirmed in the chat." |
| 4 | 0:55 - 1:05 | Google Calendar with the real "Q1 Launch Sync" event, then the armed screen: "Now: Q1 Launch Sync, with Daniel, Mina", buffer counter running | "I'm in a real meeting. Rewind already knows who is in it. The last 30 seconds stay in memory on the phone, nothing is uploaded." |
| 5 | 1:05 - 1:25 | Conversation audio plays: "Let's do the pricing review Thursday at three." "I'll send Mina the updated deck by Wednesday." "We still need to book the launch venue." | No voiceover, let the conversation be heard |
| 6 | 1:25 - 1:38 | One tap. "Rewinding last 30s", then the card: CAL, MAIL, TASK and the detail line with Mina's real address and the opening of the draft | "One tap. About four seconds later: an event, a draft to Mina's real address, and a task." |
| 7 | 1:38 - 1:52 | Hold, say "make it Friday at four", release. "Heard: Make it Friday at four." Only the CAL line changes | "Hold to correct by voice. Only the event changes." |
| 8 | 1:52 - 2:10 | Tap RUN. "Saving in 9...". Telegram receipt arrives with the Undo button. Done screen with three ticks | "Second tap runs it. For ten seconds nothing is written and a double-tap cancels." |
| 9 | 2:10 - 2:28 | Open the links from the receipt: the Calendar event on Friday, the Gmail draft to Mina, the Notion task | "These are the real objects. The email is a draft, it is never sent, and no invitation went out." |
| 10 | 2:28 - 2:40 | Press Revert on the receipt. Receipt lines are struck through. Calendar and Gmail refresh: both gone | "Revert from Telegram deletes all of it." |
| 11 | 2:40 - 2:55 | Forward a message ("Can we meet Tuesday 2pm to go over the contract?") to the bot. A card opens on the glasses. One tap | "Forward any Telegram message and it becomes a card on the glasses." |
| 12 | 2:55 - 3:00 | End card: Rewind, track 04 AI Assistants & Work, repo URL | "Rewind. One tap for the last 30 seconds." |

Before recording:

- Create the calendar event so it is in progress during the take, with Daniel and Mina as attendees.
- Check once that the reverted event, draft and Notion page are really gone in each service.
- Do one dry run of the Telegram `Run now` button and `/undo` on the paired account.
- Keep the simulator's HUD and the Telegram chat both visible in shots 6 to 8.
