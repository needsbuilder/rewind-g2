// Notion: OAuth (public integration) and task pages in a "Rewind Tasks" database.
import { api, type Env } from './env';
import type { NotionPayload } from './types';

const API = 'https://api.notion.com/v1';
const DATABASE_NAME = 'Rewind Tasks';

export interface NotionAuth {
  token: string;
  workspace: string;
}

export const notionConfigured = (env: Env) => Boolean(env.NOTION_CLIENT_ID && env.NOTION_CLIENT_SECRET);
const redirectUri = (base: string) => `${base}/oauth/notion/callback`;

export function notionAuthUrl(env: Env, base: string, state: string): string {
  return `${API}/oauth/authorize?${new URLSearchParams({
    client_id: env.NOTION_CLIENT_ID ?? '',
    response_type: 'code',
    owner: 'user',
    redirect_uri: redirectUri(base),
    state,
  })}`;
}

export async function notionExchange(env: Env, base: string, code: string): Promise<NotionAuth> {
  const t = await api<{ access_token: string; workspace_name?: string | null }>('Notion token', `${API}/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${env.NOTION_CLIENT_ID}:${env.NOTION_CLIENT_SECRET}`)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(base) }),
  });
  return { token: t.access_token, workspace: t.workspace_name || 'Notion' };
}

const call = <T>(token: string, method: string, path: string, body?: unknown) =>
  api<T>('Notion', `${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const text = (content: string) => [{ type: 'text', text: { content: content.slice(0, 1900) } }];

interface SearchResult {
  id: string;
  archived?: boolean;
  in_trash?: boolean;
  title?: { plain_text?: string }[];
}
const search = (token: string, object: 'database' | 'page', query?: string) =>
  call<{ results: SearchResult[] }>(token, 'POST', '/search', {
    ...(query ? { query } : {}),
    filter: { property: 'object', value: object },
    page_size: 20,
  }).then((r) => r.results.filter((x) => !x.archived && !x.in_trash));

/** Finds the "Rewind Tasks" database, or creates it under the first page shared with the integration. */
export async function ensureDatabase(token: string): Promise<string> {
  const databases = await search(token, 'database', DATABASE_NAME);
  const existing = databases.find((d) => d.title?.map((t) => t.plain_text).join('').trim() === DATABASE_NAME);
  if (existing) return existing.id;
  const parent = (await search(token, 'page'))[0];
  if (!parent) throw new Error('Share a Notion page with Rewind first');
  const db = await call<{ id: string }>(token, 'POST', '/databases', {
    parent: { type: 'page_id', page_id: parent.id },
    title: text(DATABASE_NAME),
    properties: {
      Name: { title: {} },
      Due: { date: {} },
      Status: { select: { options: [{ name: 'To do' }, { name: 'Done' }] } },
      Source: { rich_text: {} },
    },
  });
  return db.id;
}

export async function createTask(token: string, databaseId: string, p: NotionPayload, source: string): Promise<{ id: string; url?: string }> {
  const page = await call<{ id: string; url?: string }>(token, 'POST', '/pages', {
    parent: { database_id: databaseId },
    properties: {
      Name: { title: text(p.title) },
      Status: { select: { name: 'To do' } },
      Source: { rich_text: text(source) },
      ...(p.due ? { Due: { date: { start: p.due } } } : {}),
    },
    ...(p.notes ? { children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: text(p.notes) } }] } : {}),
  });
  return { id: page.id, url: page.url };
}

export const archivePage = (token: string, id: string) => call(token, 'PATCH', `/pages/${id}`, { archived: true });
