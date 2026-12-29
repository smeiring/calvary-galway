import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { b64url, cookie, random, seal, SIGNIN } from '../../../lib/auth';

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect('/admin/sign-in?error=setup');
  const [state, nonce, verifier] = [random(), random(), random()];
  const to = url.searchParams.get('to') ?? '';
  // Only ever return to a page on this site.
  const safe = /^\/(?![\/\\])[\w\-\/]*$/.test(to) ? to : '/admin';
  cookies.set(SIGNIN, await seal('signin', { state, nonce, verifier, to: safe }, 600), cookie(600));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/api/auth/callback`, response_type: 'code',
    scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })}`);
};
