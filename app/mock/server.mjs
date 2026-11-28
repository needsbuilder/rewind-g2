// Tiny mock of the Rewind server contract for developing the G2 app offline.
//   node mock/server.mjs            (port 8787; MOCK_PAIRED=1 starts paired; MOCK_NOTION=0 leaves Notion unconnected)
// Test hooks: GET /mock/pair, /mock/inbox, /mock/reset
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 8787)
const BOT = 'rewind_g2_bot'
const NOTION = process.env.MOCK_NOTION !== '0'
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Rewind-Now, X-Rewind-Tz, X-Rewind-Item',
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const hours = h => new Date(Date.now() + h * 3600e3).toISOString()

let db
let commitTimer
function reset() {
  clearTimeout(commitTimer)
  db = { paired: process.env.MOCK_PAIRED === '1', pairCode: '482913', inbox: null, job: null, cards: new Map(), seq: 0 }
}
reset()

const meeting = () => ({
  title: 'Pricing review',
  start: hours(-0.5),
  end: hours(0.5),
  attendees: [
    { name: 'Mina Park', email: 'mina@example.com' },
    { name: 'Jun Lee', email: 'jun@example.com' },
    { name: 'Alex Kim', email: 'alex@example.com' },
  ],
})

function makeCard(source) {
  const id = `c${++db.seq}`
  const tg = source === 'telegram'
  const card = {
    id,
    source,
    title: tg ? 'Telegram · Mina Park' : 'Pricing review',
    createdAt: Date.now(),
    items: tg
      ? [
          { id: `${id}-1`, kind: 'notion', line: 'Send revised quote to Mina by Fri', detail: 'From a forwarded Telegram message', included: true,
            payload: { title: 'Send revised quote to Mina', due: hours(72).slice(0, 10) } },
        ]
      : [
          { id: `${id}-1`, kind: 'calendar', line: 'Thu 3:00 PM Pricing review w/ Mina', detail: 'Follow-up with Mina and Jun, 30 min', included: true,
            ...(process.env.MOCK_CONFLICT === '1' ? { warn: 'Overlaps: Design sync' } : {}),
            payload: { title: 'Pricing review follow-up', start: hours(48), end: hours(48.5), attendees: ['mina@example.com', 'jun@example.com'] } },
          { id: `${id}-2`, kind: 'gmail', line: 'To Mina: revised deck by Wed', detail: '→ mina@example.com · Hi Mina, I will send you the revised pricing deck by Wednesday.', included: true,
            payload: { to: ['mina@example.com'], subject: 'Revised pricing deck', body: 'Hi Mina,\nI will send you the revised pricing deck by Wednesday.' } },
          { id: `${id}-3`, kind: 'notion', line: 'Update tier table before Thursday', detail: 'Task in Rewind Tasks', included: true,
            payload: { title: 'Update tier table', due: hours(48).slice(0, 10) } },
        ],
  }
  db.cards.set(id, card)
  return card
}

function commit(card, exclude) {
  db.job.status = 'committed'
  db.job.results = card.items
    .filter(i => !exclude.includes(i.id))
    .map(i =>
      i.kind === 'notion'
        ? NOTION ? { itemId: i.id, kind: i.kind, ok: true, url: `https://example.com/notion/${i.id}` } : { itemId: i.id, kind: i.kind, ok: false, skipped: 'Connect Notion' }
        : { itemId: i.id, kind: i.kind, ok: true, url: `https://example.com/${i.kind}/${i.id}` },
    )
}

async function body(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks)
}

const routes = {
  'POST /api/device/register': () => ({
    deviceId: 'mock-device', deviceToken: 'mock-token', pairCode: db.pairCode, botUsername: BOT,
    deepLink: `https://t.me/${BOT}?start=${db.pairCode}`,
  }),
  'GET /api/state': () => ({
    paired: db.paired,
    pairCode: db.pairCode,
    deepLink: `https://t.me/${BOT}?start=${db.pairCode}`,
    connectUrl: `http://localhost:${PORT}/connect?t=mock`,
    telegram: db.paired ? { name: 'Yong', username: 'yong' } : null,
    google: db.paired ? { email: 'yong@example.com', calendar: true, gmail: true } : null,
    notion: db.paired && NOTION ? { workspace: 'Acme' } : null,
    meeting: db.paired ? meeting() : null,
    inbox: db.inbox,
    job: db.job,
  }),
  'POST /api/rewind': async req => {
    const pcm = await body(req)
    console.log(`rewind: ${pcm.length} bytes (${(pcm.length / 32000).toFixed(1)}s) now=${req.headers['x-rewind-now']} tz=${req.headers['x-rewind-tz']}`)
    await sleep(1800)
    const timings = { sttMs: 600, llmMs: 1200, totalMs: 1800 }
    if (pcm.length < 32000) return { card: null, transcript: '', timings, message: 'No action heard' }
    return { card: makeCard('rewind'), transcript: "Let's meet Thursday at three to go over pricing. I'll send Mina the revised deck.", timings }
  },
  'POST /api/card/:id/edit': async (req, card) => {
    const raw = await body(req)
    const scope = req.headers['x-rewind-item']
    console.log(`edit: ${raw.length} bytes item=${scope ?? '-'}`)
    await sleep(800)
    const item = card.items.find(i => i.id === scope) ?? card.items[0]
    item.line = item.kind === 'calendar' ? 'Fri 10:00 AM Pricing review w/ Mina' : `${item.line.slice(0, 30)} (edited)`
    return { card, heard: 'make it Friday at ten' }
  },
  'POST /api/card/:id/execute': async (req, card) => {
    const { exclude = [] } = JSON.parse((await body(req)).toString() || '{}')
    if (db.inbox?.id === card.id) db.inbox = null
    db.job = { cardId: card.id, status: 'queued', commitAt: Date.now() + 10_000, results: [] }
    clearTimeout(commitTimer)
    commitTimer = setTimeout(() => commit(card, exclude), 10_000)
    return { job: db.job }
  },
  'POST /api/card/:id/undo': (_req, card) => {
    if (db.job?.cardId !== card.id) return [409, { error: 'No job for this card' }]
    clearTimeout(commitTimer)
    db.job.status = db.job.status === 'queued' ? 'undone' : 'reverted'
    return { job: db.job }
  },
  'POST /api/card/:id/dismiss': (_req, card) => {
    if (db.inbox?.id === card.id) db.inbox = null
    return { ok: true }
  },
  'GET /health': () => ({ ok: true }),
  'GET /mock/pair': () => ((db.paired = true), { ok: true }),
  'GET /mock/inbox': () => ({ inbox: (db.inbox = makeCard('telegram')) }),
  'GET /mock/reset': () => (reset(), { ok: true }),
}

createServer(async (req, res) => {
  const send = (status, json) => res.writeHead(status, { ...CORS, 'Content-Type': 'application/json' }).end(JSON.stringify(json))
  try {
    if (req.method === 'OPTIONS') return res.writeHead(204, CORS).end()
    const path = new URL(req.url, 'http://x').pathname
    const m = path.match(/^\/api\/card\/([^/]+)\/(\w+)$/)
    const handler = routes[`${req.method} ${m ? `/api/card/:id/${m[2]}` : path}`]
    if (!handler) return send(404, { error: 'Not found' })
    const open = path === '/api/device/register' || path === '/health' || path.startsWith('/mock/')
    if (!open && req.headers.authorization !== 'Bearer mock-token') return send(401, { error: 'Unauthorized' })
    const card = m && db.cards.get(m[1])
    if (m && !card) return send(404, { error: 'Card not found' })
    const out = await handler(req, card)
    return Array.isArray(out) ? send(out[0], out[1]) : send(200, out)
  } catch (err) {
    console.error(err)
    send(500, { error: 'Mock server error' })
  }
}).listen(PORT, () => console.log(`Rewind mock server on http://localhost:${PORT}`))
