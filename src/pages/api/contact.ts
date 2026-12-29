import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';

const json = (status: number, body: object) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const field = (form: FormData, name: string, max: number) => {
  const v = form.get(name);
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

async function passesTurnstile(form: FormData, ip: string, secret: string) {
  const body = new URLSearchParams({ secret, response: field(form, 'cf-turnstile-response', 2048), remoteip: ip });
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
  return ((await res.json()) as { success: boolean }).success;
}

export const POST: APIRoute = async ({ request }) => {
  if (Number(request.headers.get('content-length') ?? 0) > 20_000) return json(413, { error: 'That message is too long.' });
  let form: FormData;
  try { form = await request.formData(); } catch { return json(400, { error: 'The form could not be read.' }); }

  // Hidden field that people never see. Bots fill it in; pretend it worked.
  if (field(form, 'website', 200)) return json(200, { ok: true });

  const name = field(form, 'name', 120).replace(/[\r\n]+/g, ' ');
  const email = field(form, 'email', 200);
  const message = field(form, 'message', 5000);
  if (!name || !message) return json(400, { error: 'Please fill in your name and a message.' });
  if (!/^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(email)) return json(400, { error: 'That email address does not look right.' });
  if (env.TURNSTILE_SECRET && !(await passesTurnstile(form, request.headers.get('cf-connecting-ip') ?? '', env.TURNSTILE_SECRET))) {
    return json(400, { error: 'The spam check did not pass. Please try again.' });
  }

  const failed = `Your message was not sent. Please email ${env.CONTACT_TO} instead.`;
  if (!env.EMAIL) return json(503, { error: failed });
  try {
    await env.EMAIL.send({
      from: env.CONTACT_FROM, to: env.CONTACT_TO, replyTo: email,
      subject: `Website message from ${name}`, text: `From: ${name} <${email}>\n\n${message}`,
    });
  } catch (err) {
    console.error('contact email failed', err);
    return json(502, { error: failed });
  }
  return json(200, { ok: true });
};
