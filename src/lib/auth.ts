import { env } from 'cloudflare:workers';

const enc = new TextEncoder();
export const b64url = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

export const SESSION = '__Host-session';
export const SIGNIN = '__Host-signin';
export const SESSION_SECONDS = 7 * 24 * 3600;
export const cookie = (maxAge: number) => ({ path: '/', httpOnly: true, secure: true, sameSite: 'lax' as const, maxAge });

const key = () => {
  // Refuse to run with a missing or guessable secret.
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
};

/** `purpose` stops a sign-in cookie being replayed as a session. */
export async function seal(purpose: string, data: object, seconds: number) {
  const body = b64url(enc.encode(JSON.stringify({ ...data, exp: Math.floor(Date.now() / 1000) + seconds })));
  return `${body}.${b64url(await crypto.subtle.sign('HMAC', await key(), enc.encode(`${purpose}.${body}`)))}`;
}

export async function unseal<T>(purpose: string, value: string | undefined): Promise<T | null> {
  try {
    const [body, sig] = (value ?? '').split('.');
    if (!body || !sig) return null;
    if (!(await crypto.subtle.verify('HMAC', await key(), unb64url(sig), enc.encode(`${purpose}.${body}`)))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64url(body)));
    return data.exp > Date.now() / 1000 ? data : null;
  } catch {
    return null;
  }
}

/** Checked on every request, so removing someone from ADMIN_EMAILS locks them out at once. */
export const isAdmin = (email: string) =>
  (env.ADMIN_EMAILS ?? '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean).includes(email.toLowerCase());
