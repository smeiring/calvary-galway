import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { servedAs } from '../../lib/drive';
import { findRecording } from '../../lib/recordings';

/** Streams a recording. Players ask for slices of the file so people can skip around. */
export const ALL: APIRoute = async ({ params, request, locals }) => {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  const r = await findRecording(params.slug!, !!locals.user);
  if (!r) return new Response('Not found', { status: 404 });

  const headers = new Headers({
    'content-type': servedAs(r.r2_key!),
    'accept-ranges': 'bytes',
    'cache-control': r.published ? 'public, max-age=3600' : 'private, no-store',
  });
  const size = r.size;
  let start = 0;
  let end = size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  const partial = !!range && (range[1] !== '' || range[2] !== '');
  if (partial) {
    if (range[1] === '') start = Math.max(0, size - Number(range[2]));
    else {
      start = Number(range[1]);
      if (range[2] !== '') end = Math.min(end, Number(range[2]));
    }
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers.set('content-range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('content-length', String(end - start + 1));
  const status = partial ? 206 : 200;
  if (request.method === 'HEAD') return new Response(null, { status, headers });
  const object = await env.MEDIA.get(r.r2_key!, { range: { offset: start, length: end - start + 1 } });
  return object ? new Response(object.body as unknown as ReadableStream, { status, headers }) : new Response('Not found', { status: 404 });
};
