import type { APIRoute } from 'astro';
import { findRecording } from '../../../lib/recordings';
import { stream } from '../../../lib/stream';

/** Streams the short highlight video of a message whose full recording was lost. */
export const ALL: APIRoute = async ({ params, request, locals }) => {
  const r = await findRecording(params.slug!, !!locals.user);
  if (!r?.highlight_key) return new Response('Not found', { status: 404 });
  return stream(request, r.highlight_key, r.highlight_size, !!r.published);
};
