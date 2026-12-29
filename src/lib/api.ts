import type { APIRoute } from 'astro';
import { EditError } from './content';

/** A JSON endpoint for signed-in editors. The middleware has already checked who they are. */
export const editorPost = (run: (body: any, email: string) => Promise<unknown>): APIRoute => async ({ request, locals }) => {
  const reply = (status: number, body: object) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  if (!locals.user) return reply(401, { error: 'Sign in first.' });
  try {
    const text = await request.text();
    if (text.length > 200_000) return reply(413, { error: 'That is too much to save at once.' });
    let body: unknown;
    try { body = JSON.parse(text); } catch { return reply(400, { error: 'The request could not be read.' }); }
    if (!body || typeof body !== 'object') return reply(400, { error: 'The request could not be read.' });
    await run(body, locals.user.email);
    return reply(200, { ok: true });
  } catch (err) {
    if (err instanceof EditError) return reply(err.status, { error: err.message });
    console.error(err);
    return reply(500, { error: 'Something went wrong and nothing was saved. Try again.' });
  }
};
