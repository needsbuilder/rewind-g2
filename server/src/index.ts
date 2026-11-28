// Rewind server: HTTP routes. State lives in the Durable Objects (device.ts).
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { connectPage, messagePage } from './connect';
import { deviceStub, errorText, indexStub, randomHex, sha256, type Env } from './env';
import { ConsentError, googleAuthUrl, googleConfigured, googleExchange } from './google';
import { notionAuthUrl, notionConfigured, notionExchange } from './notion';
import { editCard, extractCard, keytermsFor, resolveNow, transcribe } from './pipeline';
import { handleUpdate, type TgUpdate } from './telegram';
import type { EditResponse, ExecuteRequest, RegisterResponse, RewindResponse, StateResponse } from './types';

export { Device, Index } from './device';

type DeviceStub = ReturnType<typeof deviceStub>;
type App = { Bindings: Env; Variables: { device: DeviceStub } };
type Ctx = Context<App>;

const MAX_PCM_BYTES = 960_000; // 30 s of 16 kHz s16le mono
const MIN_PCM_BYTES = 16_000; // 0.5 s
const EDIT_BUDGET_MS = 25_000; // the app gives up on an edit after 30 s
const OAUTH_COOKIE = 'rw_oauth';

const baseUrl = (c: Ctx) => c.env.PUBLIC_URL?.replace(/\/+$/, '') || new URL(c.req.url).origin;
const deepLink = (env: Env, pairCode: string) => `https://t.me/${env.TELEGRAM_BOT_USERNAME ?? ''}?start=${pairCode}`;
const clock = (c: Ctx, tz: string) => ({ iso: resolveNow(c.req.header('X-Rewind-Now'), tz), tz });

/** Request body as PCM: the most recent 30 s, whole samples only. */
async function readPcm(c: Ctx): Promise<ArrayBuffer> {
  const body = await c.req.arrayBuffer();
  const end = body.byteLength - (body.byteLength % 2);
  return body.slice(Math.max(0, end - MAX_PCM_BYTES), end);
}

const app = new Hono<App>();

app.use(
  '*',
  cors({
    origin: '*',
    allowHeaders: ['Authorization', 'Content-Type', 'X-Rewind-Now', 'X-Rewind-Tz', 'X-Rewind-Item'],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    maxAge: 86400,
  }),
);

app.onError((e, c) => {
  console.error(`${c.req.method} ${c.req.path} failed:`, errorText(e));
  return c.json({ error: errorText(e) }, 500);
});

app.get('/health', (c) => c.json({ ok: true }));

// ---------- device API ----------

app.post('/api/device/register', async (c) => {
  const index = indexStub(c.env);
  const deviceId = randomHex(8);
  const deviceToken = randomHex(24);
  const connectToken = randomHex(16);
  let pairCode = '';
  do pairCode = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0');
  while (!(await index.claim(`pair:${pairCode}`, deviceId)));
  // Only a hash of the device token is stored server-side.
  await index.put(`token:${await sha256(deviceToken)}`, deviceId);
  await index.put(`connect:${connectToken}`, deviceId);
  await deviceStub(c.env, deviceId).init({ deviceId, pairCode, connectToken });
  return c.json<RegisterResponse>({
    deviceId,
    deviceToken,
    pairCode,
    botUsername: c.env.TELEGRAM_BOT_USERNAME ?? '',
    deepLink: deepLink(c.env, pairCode),
  });
});

app.use('/api/*', async (c, next) => {
  const token = /^Bearer (\S+)$/.exec(c.req.header('Authorization') ?? '')?.[1];
  const deviceId = token ? await indexStub(c.env).get(`token:${await sha256(token)}`) : null;
  if (!deviceId) return c.json({ error: 'Unauthorized' }, 401);
  c.set('device', deviceStub(c.env, deviceId));
  await next();
});

app.get('/api/state', async (c) => {
  const { connectToken, ...state } = await c.var.device.getState(c.req.header('X-Rewind-Tz'));
  return c.json<StateResponse>({
    ...state,
    deepLink: deepLink(c.env, state.pairCode),
    connectUrl: `${baseUrl(c)}/connect?t=${connectToken}`,
  });
});

app.post('/api/rewind', async (c) => {
  const t0 = Date.now();
  const pcm = await readPcm(c);
  const reply = (r: Omit<RewindResponse, 'timings'>, sttMs: number, llmMs: number) => {
    const timings = { sttMs, llmMs, totalMs: Date.now() - t0 };
    console.log('rewind:', JSON.stringify({ ...timings, items: r.card?.items.length ?? 0 })); // numbers only, never the transcript
    return c.json<RewindResponse>({ ...r, timings });
  };
  if (pcm.byteLength < MIN_PCM_BYTES) return reply({ card: null, transcript: '', message: 'No audio captured' }, 0, 0);

  const { meeting, tz } = await c.var.device.context(c.req.header('X-Rewind-Tz'));
  const t1 = Date.now();
  const transcript = await transcribe(c.env, pcm, keytermsFor(meeting));
  const sttMs = Date.now() - t1;
  if (!transcript) return reply({ card: null, transcript, message: 'No speech heard' }, sttMs, 0);

  const t2 = Date.now();
  const card = await extractCard(c.env, {
    source: 'rewind',
    text: transcript,
    title: meeting?.title ?? 'Rewind',
    meeting,
    now: clock(c, tz),
  });
  const llmMs = Date.now() - t2;
  if (!card) return reply({ card: null, transcript, message: 'No action heard' }, sttMs, llmMs);
  return reply({ card: await c.var.device.vetCard(card), transcript }, sttMs, llmMs);
});

app.post('/api/card/:id/edit', async (c) => {
  const t0 = Date.now();
  const card = await c.var.device.getCard(c.req.param('id'));
  if (!card) return c.json({ error: 'Card not found' }, 404);
  const { meeting, tz } = await c.var.device.context(c.req.header('X-Rewind-Tz'));
  const isJson = c.req.header('Content-Type')?.includes('application/json');
  const heard = isJson
    ? String((await c.req.json<{ text?: unknown }>()).text ?? '').trim()
    : await transcribe(c.env, await readPcm(c), keytermsFor(meeting));
  if (!heard) return c.json<EditResponse>({ card, heard });
  const edited = await editCard(c.env, {
    card,
    correction: heard,
    itemId: c.req.header('X-Rewind-Item'),
    meeting,
    now: clock(c, tz),
  });
  // The app keeps its old card once it has timed out, so a late edit must not change what RUN commits.
  if (Date.now() - t0 > EDIT_BUDGET_MS) return c.json({ error: 'Edit took too long' }, 504);
  return c.json<EditResponse>({ card: await c.var.device.vetCard(edited), heard });
});

app.post('/api/card/:id/execute', async (c) => {
  const body = await c.req.json<ExecuteRequest>().catch((): ExecuteRequest => ({}));
  const exclude = Array.isArray(body.exclude) ? body.exclude.map(String) : [];
  const job = await c.var.device.execute(c.req.param('id'), exclude);
  return job ? c.json({ job }) : c.json({ error: 'Card not found' }, 404);
});

app.post('/api/card/:id/undo', async (c) => {
  const job = await c.var.device.undo(c.req.param('id'));
  return job ? c.json({ job }) : c.json({ error: 'Nothing to undo' }, 404);
});

app.post('/api/card/:id/dismiss', async (c) => {
  await c.var.device.dismiss(c.req.param('id'));
  return c.json({ ok: true });
});

// ---------- connect page & OAuth ----------

/** Resolves the connect token in `t` (or OAuth `state`) to a device. */
async function deviceForToken(c: Ctx, token: string | undefined): Promise<DeviceStub | null> {
  const deviceId = token ? await indexStub(c.env).get(`connect:${token}`) : null;
  return deviceId ? deviceStub(c.env, deviceId) : null;
}
const invalidLink = (c: Ctx) => c.html(messagePage('Link expired', 'Open the connect link from Rewind or the Telegram bot again.'), 404);

app.get('/connect', async (c) => {
  const token = c.req.query('t') ?? '';
  const device = await deviceForToken(c, token);
  if (!device) return invalidLink(c);
  const status = await device.status();
  return c.html(
    connectPage({
      ...status,
      token,
      deepLink: deepLink(c.env, status.pairCode),
      googleAvailable: googleConfigured(c.env),
      notionAvailable: notionConfigured(c.env),
      error: c.req.query('error'),
    }),
  );
});

const providers = {
  google: {
    configured: googleConfigured,
    authUrl: googleAuthUrl,
    connect: async (c: Ctx, device: DeviceStub, code: string) => device.setGoogle(await googleExchange(c.env, baseUrl(c), code)),
  },
  notion: {
    configured: notionConfigured,
    authUrl: notionAuthUrl,
    connect: async (c: Ctx, device: DeviceStub, code: string) => device.setNotion(await notionExchange(c.env, baseUrl(c), code)),
  },
};

for (const [name, provider] of Object.entries(providers)) {
  app.get(`/oauth/${name}/start`, async (c) => {
    const token = c.req.query('t') ?? '';
    if (!(await deviceForToken(c, token))) return invalidLink(c);
    if (!provider.configured(c.env)) return c.html(messagePage('Not available', `This server has no ${name} credentials yet.`), 503);
    // The nonce ties the callback to the browser that started the flow (no account-linking CSRF).
    const nonce = randomHex(16);
    const secure = baseUrl(c).startsWith('https:');
    setCookie(c, OAUTH_COOKIE, nonce, { path: '/oauth', httpOnly: true, secure, sameSite: 'Lax', maxAge: 600 });
    return c.redirect(provider.authUrl(c.env, baseUrl(c), `${token}.${nonce}`));
  });

  app.get(`/oauth/${name}/callback`, async (c) => {
    const [token = '', nonce] = (c.req.query('state') ?? '').split('.');
    const expected = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: '/oauth' });
    const device = await deviceForToken(c, token);
    if (!device || !nonce || nonce !== expected) return invalidLink(c);
    const back = (error?: string) =>
      c.redirect(`/connect?t=${encodeURIComponent(token)}${error ? `&error=${encodeURIComponent(error)}` : ''}`);
    const code = c.req.query('code');
    if (!code) return back(`Connection was cancelled (${c.req.query('error') ?? 'no code'})`);
    try {
      await provider.connect(c, device, code);
      return back();
    } catch (e) {
      console.error(`oauth: ${name} failed:`, errorText(e));
      return back(e instanceof ConsentError ? e.message : `Could not connect ${name}. Please try again.`);
    }
  });
}

// ---------- Telegram ----------

app.post('/telegram/webhook', async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || c.req.header('X-Telegram-Bot-Api-Secret-Token') !== secret) return c.json({ error: 'Forbidden' }, 403);
  const update = await c.req.json<TgUpdate>();
  // Answer immediately so Telegram never retries; the update is processed in the background.
  c.executionCtx.waitUntil(
    handleUpdate(c.env, baseUrl(c), update).catch((e) => console.error('telegram: update failed:', errorText(e))),
  );
  return c.json({ ok: true });
});

export default app;
