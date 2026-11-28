import type { Device, Index } from './device';

export interface Env {
  DEVICE: DurableObjectNamespace<Device>;
  INDEX: DurableObjectNamespace<Index>;
  ANTHROPIC_API_KEY?: string;
  DEEPGRAM_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  NOTION_TOKEN?: string;
  PUBLIC_URL?: string;
}

export const deviceStub = (env: Env, deviceId: string) => env.DEVICE.get(env.DEVICE.idFromName(deviceId));
export const indexStub = (env: Env) => env.INDEX.get(env.INDEX.idFromName('global'));

export const randomHex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** fetch + JSON with a timeout; throws a short, secret-free error on non-2xx. */
export async function api<T>(label: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${label} ${res.status}: ${text.slice(0, 160)}`);
  return (text ? JSON.parse(text) : {}) as T;
}
