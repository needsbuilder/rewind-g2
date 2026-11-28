// Telegram bot: pairing, inbox (messages -> cards), and receipts with Undo / Revert buttons.
import { deviceStub, errorText, indexStub, type Env } from './env';
import { extractCard, localIso } from './pipeline';
import type { Card, Job } from './types';

type Markup = { inline_keyboard: { text: string; url?: string; callback_data?: string }[][] };

/** Calls the Bot API. Never throws: a missing token or a failed send is logged and returns null. */
export async function tg<T = unknown>(env: Env, method: string, body: Record<string, unknown>): Promise<T | null> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.warn(`telegram: ${method} skipped (no bot token)`);
    return null;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!data.ok) console.warn(`telegram: ${method} failed: ${data.description}`);
    return data.ok ? (data.result ?? null) : null;
  } catch (e) {
    console.warn(`telegram: ${method} error: ${errorText(e)}`);
    return null;
  }
}

const send = (env: Env, chatId: string, text: string, markup?: Markup) =>
  tg<{ message_id: number }>(env, 'sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(markup ? { reply_markup: markup } : {}),
  });

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s: string) => esc(s).replace(/"/g, '&quot;');

const FOOTER: Record<Job['status'], string> = {
  queued: 'Writing in 10 seconds.',
  committed: 'Done.',
  undone: 'Undone. Nothing was written.',
  reverted: 'Reverted. Everything created was deleted.',
  failed: 'Some items could not be completed.',
};

/** A job as stored by the device: `refs` (itemId -> created object id) tells what a Revert can still delete. */
type ReceiptJob = Job & { refs?: Record<string, string> };

/** Receipt text (HTML) and inline button for a job, one line per included item. */
export function formatReceipt(deviceId: string, card: Card, job: ReceiptJob): { text: string; markup: Markup } {
  const exists = (r: Job['results'][number]) => r.ok && (!job.refs || r.itemId in job.refs);
  const lines = card.items
    .filter((i) => i.included)
    .map((item) => {
      const line = esc(item.line);
      const r = job.results.find((x) => x.itemId === item.id);
      if (job.status === 'queued') return `• ${line}`;
      if (job.status === 'undone') return `– <s>${line}</s>`;
      if (!r) return `– ${line}`;
      if (r.skipped) return `– ${line} (${esc(r.skipped)})`;
      if (r.error) return `✗ ${line} (${esc(r.error)})`;
      if (job.status === 'reverted' || !exists(r)) return `– <s>${line}</s>`; // deleted by a (partly failed) revert
      return r.url ? `✓ <a href="${attr(r.url)}">${line}</a>` : `✓ ${line}`;
    });
  const drafted = job.status === 'committed' && job.results.some((r) => r.ok && r.kind === 'gmail');
  const footer = FOOTER[job.status] + (drafted ? ' Email is saved as a draft, not sent.' : '');
  const button =
    job.status === 'queued'
      ? { text: 'Undo', callback_data: `undo:${deviceId}:${card.id}` }
      : (job.status === 'committed' || job.status === 'failed') && job.results.some(exists)
        ? { text: 'Revert', callback_data: `revert:${deviceId}:${card.id}` }
        : null;
  return {
    text: [`<b>${esc(card.title)}</b>`, ...lines, footer].join('\n'),
    markup: { inline_keyboard: button ? [[button]] : [] },
  };
}

export async function sendReceipt(env: Env, chatId: string, deviceId: string, card: Card, job: ReceiptJob): Promise<number | null> {
  const { text, markup } = formatReceipt(deviceId, card, job);
  return (await send(env, chatId, text, markup))?.message_id ?? null;
}

export async function editReceipt(env: Env, chatId: string, messageId: number, deviceId: string, card: Card, job: ReceiptJob) {
  const { text, markup } = formatReceipt(deviceId, card, job);
  await tg(env, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: markup,
  });
}

// ---------- incoming updates ----------

interface TgUser {
  first_name?: string;
  last_name?: string;
  username?: string;
}
interface TgMessage {
  message_id: number;
  chat: { id: number };
  from?: TgUser;
  text?: string;
  caption?: string;
  forward_origin?: { sender_user?: TgUser; sender_user_name?: string; chat?: { title?: string }; sender_chat?: { title?: string } };
}
export interface TgUpdate {
  message?: TgMessage;
  callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

const fullName = (u?: TgUser) => [u?.first_name, u?.last_name].filter(Boolean).join(' ');
const connectMarkup = (url: string): Markup => ({ inline_keyboard: [[{ text: 'Connect Google & Notion', url }]] });
const JOB_ANSWER: Record<Job['status'], string> = {
  queued: 'Still queued',
  committed: 'Already written',
  undone: 'Undone',
  reverted: 'Reverted',
  failed: 'Could not complete',
};

export async function handleUpdate(env: Env, base: string, update: TgUpdate): Promise<void> {
  const index = indexStub(env);

  const cb = update.callback_query;
  if (cb) {
    const [action, deviceId, cardId] = (cb.data ?? '').split(':');
    let answer = 'This action is no longer available';
    if ((action === 'undo' || action === 'revert') && deviceId && cardId && cb.message) {
      // The device verifies the chat and edits the receipt itself.
      const job = await deviceStub(env, deviceId).undo(cardId, String(cb.message.chat.id));
      if (job) answer = JOB_ANSWER[job.status];
    }
    await tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: answer });
    return;
  }

  const msg = update.message;
  if (!msg) return;
  const chatId = String(msg.chat.id);
  const text = (msg.text ?? msg.caption ?? '').trim();

  const start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  const code = start ? start[1] : /^\d{6}$/.test(text) ? text : undefined;
  if (start && !code) {
    await send(env, chatId, 'Open Rewind on your glasses and send me the 6-digit code it shows.');
    return;
  }
  if (code) {
    const deviceId = await index.get(`pair:${code}`);
    const paired =
      deviceId &&
      (await deviceStub(env, deviceId).pairTelegram({
        chatId,
        name: fullName(msg.from) || 'Telegram user',
        username: msg.from?.username ?? '',
      }));
    // Same answer for an unknown code and for glasses that already belong to another chat.
    if (!deviceId || !paired) {
      await send(env, chatId, 'That code is not valid. Check the 6-digit code shown in Rewind.');
      return;
    }
    await index.put(`chat:${chatId}`, deviceId);
    const url = `${base}/connect?t=${paired.connectToken}`;
    await send(
      env,
      chatId,
      `<b>Rewind is paired with your glasses.</b>\nReceipts with an Undo button will arrive here, and anything you forward to me becomes a card on your glasses.\n\nIf Google sign-in is blocked inside Telegram, open this link in Safari or Chrome:\n${esc(url)}`,
      connectMarkup(url),
    );
    return;
  }

  const deviceId = await index.get(`chat:${chatId}`);
  if (!deviceId) {
    await send(env, chatId, 'Send me the 6-digit code shown in Rewind to pair your glasses.');
    return;
  }
  const device = deviceStub(env, deviceId);

  if (/^\/status(?:@\w+)?$/.test(text)) {
    const s = await device.status();
    const row = (label: string, value: string | undefined) => `${value ? '✓' : '–'} ${label}: ${esc(value ?? 'not connected')}`;
    await send(
      env,
      chatId,
      [row('Telegram', s.telegram?.name), row('Google', s.google?.email), row('Notion', s.notion?.workspace)].join('\n'),
      connectMarkup(`${base}/connect?t=${s.connectToken}`),
    );
    return;
  }
  if (!text) {
    await send(env, chatId, 'I can only read text messages for now.');
    return;
  }

  const origin = msg.forward_origin;
  const sender =
    fullName(origin?.sender_user) || origin?.sender_user_name || origin?.chat?.title || origin?.sender_chat?.title || fullName(msg.from) || 'you';
  try {
    const { meeting, tz } = await device.context();
    const card = await extractCard(env, {
      source: 'telegram',
      text: `From: ${sender}\n${text}`,
      title: `Telegram · ${sender}`,
      meeting,
      now: { iso: localIso(Date.now(), tz), tz },
    });
    if (!card) {
      await send(env, chatId, 'Nothing actionable in that message.');
      return;
    }
    await device.saveCard(card, true);
    await send(env, chatId, ['Sent to your glasses', ...card.items.map((i) => `• ${esc(i.line)}`)].join('\n'));
  } catch (e) {
    console.error('telegram: inbox failed:', errorText(e));
    await send(env, chatId, 'Sorry, I could not process that message.');
  }
}
