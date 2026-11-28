// The phone-side connect page: connection status plus "Connect Google" / "Connect Notion".
import { esc } from './telegram';

export interface ConnectView {
  token: string;
  pairCode: string;
  deepLink: string;
  telegram: { name: string; username: string } | null;
  google: { email: string; calendar: boolean; gmail: boolean } | null;
  notion: { workspace: string } | null;
  googleAvailable: boolean;
  notionAvailable: boolean;
  error?: string;
}

const shell = (body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rewind connections</title>
<style>
  body { margin: 0; background: #fff; color: #111; font: 16px/1.5 -apple-system, system-ui, "Segoe UI", sans-serif; }
  main { max-width: 440px; margin: 0 auto; padding: 40px 20px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  p { margin: 0; color: #555; }
  section { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 0; border-bottom: 1px solid #ddd; }
  section:first-of-type { border-top: 1px solid #ddd; margin-top: 28px; }
  h2 { font-size: 16px; margin: 0; }
  .value { font-size: 14px; overflow-wrap: anywhere; }
  a.button { flex: none; padding: 9px 14px; border: 1px solid #111; color: #111; text-decoration: none; font-size: 14px; }
  a.button.primary { background: #111; color: #fff; }
  .note { margin-top: 24px; font-size: 13px; }
  .error { margin-top: 20px; color: #111; font-weight: 600; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;

const row = (name: string, value: string | null, fallback: string, action: string) =>
  `<section><div><h2>${name}</h2><p class="value">${esc(value ?? fallback)}</p></div>${action}</section>`;

const button = (href: string, label: string, primary: boolean) =>
  `<a class="button${primary ? ' primary' : ''}" href="${href}">${label}</a>`;

export function connectPage(v: ConnectView): string {
  const t = encodeURIComponent(v.token);
  const service = (path: string, name: string, connected: boolean, available: boolean, complete = connected) =>
    available ? button(`/oauth/${path}/start?t=${t}`, connected ? 'Reconnect' : `Connect ${name}`, !complete) : '';
  const g = v.google;
  const missing = g ? [!g.calendar && 'Calendar', !g.gmail && 'Gmail'].filter(Boolean).join(' and ') : '';
  const googleValue = g && (missing ? `${g.email} · ${missing} not allowed. Reconnect and tick every box.` : g.email);
  const ready = Boolean(v.telegram && g && !missing && v.notion);
  return shell(`
<h1>Rewind</h1>
<p>${ready ? 'All set. Put your glasses on and tap once to rewind.' : 'Accounts your glasses can write to.'}</p>
${v.error ? `<p class="error">${esc(v.error)}</p>` : ''}
${row('Telegram', v.telegram && (v.telegram.username ? `@${v.telegram.username}` : v.telegram.name), `Not paired. Code ${v.pairCode}`, v.telegram ? '' : button(esc(v.deepLink), 'Open bot', true))}
${row('Google', googleValue, v.googleAvailable ? 'Not connected' : 'Not available on this server', service('google', 'Google', Boolean(g), v.googleAvailable, Boolean(g) && !missing))}
${row('Notion', v.notion?.workspace ?? null, v.notionAvailable ? 'Not connected' : 'Not available on this server', service('notion', 'Notion', Boolean(v.notion), v.notionAvailable))}
<p class="note">On Google's screen, tick both Calendar and Gmail. Rewind reads your current meeting, creates events and saves drafts.</p>
<p class="note">If sign-in is blocked in an in-app browser, open this page in Safari or Chrome.</p>
<p class="note">Calendar events are created without sending invitations. Email is only ever saved as a draft. Every action can be undone from Telegram.</p>`);
}

export const messagePage = (title: string, text: string) => shell(`<h1>${esc(title)}</h1><p>${esc(text)}</p>`);
