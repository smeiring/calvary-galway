import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { cookie, isAdmin, seal, SESSION, SESSION_SECONDS, SIGNIN, unb64url, unseal } from '../../../lib/auth';

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  const attempt = await unseal<{ state: string; nonce: string; verifier: string; to: string }>('signin', cookies.get(SIGNIN)?.value);
  cookies.delete(SIGNIN, { path: '/', secure: true });
  const code = url.searchParams.get('code');
  if (!attempt || !code || url.searchParams.get('state') !== attempt.state) return redirect('/admin/sign-in?error=expired');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${url.origin}/api/auth/callback`, grant_type: 'authorization_code', code_verifier: attempt.verifier,
    }),
  });
  if (!res.ok) {
    console.error('Google token exchange failed', res.status);
    return redirect('/admin/sign-in?error=expired');
  }
  // The token comes straight from Google over TLS, so its claims are checked but not its signature (OpenID Connect Core 3.1.3.7).
  const { id_token } = (await res.json()) as { id_token: string };
  const t = JSON.parse(new TextDecoder().decode(unb64url(id_token.split('.')[1]))) as
    { iss: string; aud: string; exp: number; nonce: string; email?: string; email_verified?: boolean; name?: string };
  const valid = ['https://accounts.google.com', 'accounts.google.com'].includes(t.iss) && t.aud === env.GOOGLE_CLIENT_ID
    && t.exp > Date.now() / 1000 && t.nonce === attempt.nonce;
  if (!valid) return redirect('/admin/sign-in?error=expired');
  if (!t.email || t.email_verified !== true || !isAdmin(t.email)) return redirect('/admin/sign-in?error=denied');

  cookies.set(SESSION, await seal('session', { email: t.email, name: t.name ?? t.email }, SESSION_SECONDS), cookie(SESSION_SECONDS));
  return redirect(attempt.to);
};
