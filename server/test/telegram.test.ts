import { describe, expect, it } from 'vitest';
import { formatReceipt } from '../src/telegram';
import type { Card, Job } from '../src/types';

const card: Card = {
  id: 'c1',
  source: 'rewind',
  title: 'Pricing <sync>',
  createdAt: 0,
  items: [
    { id: 'a', kind: 'calendar', line: 'Thu 3:00 PM Pricing review w/ Mina', detail: '', included: true, payload: { title: 'Pricing review', start: '', end: '', attendees: [] } },
    { id: 'b', kind: 'gmail', line: 'To Mina: deck & notes', detail: '', included: true, payload: { to: ['mina@acme.co'], subject: 'Deck', body: 'Hi <Mina>' } },
    { id: 'c', kind: 'notion', line: 'Send deck by Wed', detail: '', included: true, payload: { title: 'Send deck' } },
    { id: 'd', kind: 'notion', line: 'Excluded task', detail: '', included: false, payload: { title: 'Nope' } },
  ],
};
const job = (over: Partial<Job>): Job => ({ cardId: 'c1', status: 'queued', commitAt: 0, results: [], ...over });

describe('formatReceipt', () => {
  it('lists included items with an Undo button while queued', () => {
    const { text, markup } = formatReceipt('dev1', card, job({}));
    expect(text).toBe(
      [
        '<b>Pricing &lt;sync&gt;</b>',
        'Rewind · last 30 seconds',
        '• Calendar · Thu 3:00 PM Pricing review w/ Mina',
        '• Gmail draft · To Mina: deck &amp; notes',
        '<blockquote expandable>To: mina@acme.co',
        'Deck',
        '',
        'Hi &lt;Mina&gt;</blockquote>',
        '• Notion task · Send deck by Wed',
        'Writing in 10 seconds. Tap Undo to cancel.',
      ].join('\n'),
    );
    expect(markup.inline_keyboard).toEqual([[{ text: 'Undo', callback_data: 'undo:dev1:c1' }]]);
  });
  it('shows links, skips and errors after commit with a Revert button', () => {
    const { text, markup } = formatReceipt('dev1', card, job({
      status: 'committed',
      results: [
        { itemId: 'a', kind: 'calendar', ok: true, url: 'https://cal.example/e?a=1&b="2"' },
        { itemId: 'b', kind: 'gmail', ok: true },
        { itemId: 'c', kind: 'notion', ok: false, skipped: 'Connect Notion' },
      ],
    }));
    const lines = text.split('\n');
    expect(lines[2]).toBe('✓ <a href="https://cal.example/e?a=1&amp;b=&quot;2&quot;">Calendar · Thu 3:00 PM Pricing review w/ Mina</a>');
    expect(lines[3]).toBe('✓ Gmail draft · To Mina: deck &amp; notes');
    expect(lines[4]).toBe('<blockquote expandable>To: mina@acme.co');
    expect(lines[8]).toBe('– Notion task · Send deck by Wed (Connect Notion)');
    expect(lines[9]).toBe('Done. Email is saved as a draft, not sent.');
    expect(markup.inline_keyboard).toEqual([[{ text: 'Revert', callback_data: 'revert:dev1:c1' }]]);
  });
  it('offers no button when nothing was written', () => {
    const results = card.items.slice(0, 3).map((i) => ({ itemId: i.id, kind: i.kind, ok: false, skipped: 'Connect Google' }));
    const skipped = formatReceipt('dev1', card, job({ status: 'committed', results }));
    expect(skipped.markup.inline_keyboard).toEqual([]);
    expect(skipped.text.endsWith('Nothing was written.')).toBe(true);
    const failed = formatReceipt('dev1', card, job({ status: 'failed', results: [{ itemId: 'a', kind: 'calendar', ok: false, error: 'Calendar 403' }] }));
    expect(failed.text).toContain('✗ Calendar · Thu 3:00 PM Pricing review w/ Mina (Calendar 403)');
    expect(failed.markup.inline_keyboard).toEqual([]);
  });
  it('strikes items through when undone or reverted', () => {
    const undone = formatReceipt('dev1', card, job({ status: 'undone' }));
    expect(undone.text).toContain('– <s>Notion task · Send deck by Wed</s>');
    expect(undone.text.endsWith('Undone. Nothing was written.')).toBe(true);
    const reverted = formatReceipt('dev1', card, job({ status: 'reverted', results: [{ itemId: 'a', kind: 'calendar', ok: true }] }));
    expect(reverted.text).toContain('– <s>Calendar · Thu 3:00 PM Pricing review w/ Mina</s>');
    expect(reverted.markup.inline_keyboard).toEqual([]);
  });
  it('keeps Revert available after a revert that failed half way', () => {
    const { text, markup } = formatReceipt('dev1', card, {
      ...job({
        status: 'failed',
        results: [
          { itemId: 'a', kind: 'calendar', ok: true },
          { itemId: 'b', kind: 'gmail', ok: true, url: 'https://mail.example/d', error: 'Revert failed: Gmail 500' },
        ],
      }),
      refs: { b: 'draft1' },
    });
    const lines = text.split('\n');
    expect(lines[2]).toBe('– <s>Calendar · Thu 3:00 PM Pricing review w/ Mina</s>');
    expect(lines[3]).toBe('✗ Gmail draft · To Mina: deck &amp; notes (Revert failed: Gmail 500)');
    expect(markup.inline_keyboard).toEqual([[{ text: 'Revert', callback_data: 'revert:dev1:c1' }]]);
  });
  it('labels a forwarded card as such', () => {
    expect(formatReceipt('dev1', { ...card, source: 'telegram' }, job({})).text.split('\n')[1]).toBe('Forwarded message');
  });
  it('keeps callback data within the Telegram 64 byte limit', () => {
    const { markup } = formatReceipt('0123456789abcdef', { ...card, id: '0123456789' }, job({ status: 'committed', results: [{ itemId: 'a', kind: 'calendar', ok: true }] }));
    expect(new TextEncoder().encode(markup.inline_keyboard[0]![0]!.callback_data!).length).toBeLessThanOrEqual(64);
  });
});
