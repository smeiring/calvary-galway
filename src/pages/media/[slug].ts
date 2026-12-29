import type { APIRoute } from 'astro';
import { findRecording, hasAudio } from '../../lib/recordings';
import { stream } from '../../lib/stream';

/** Streams a recording. */
export const ALL: APIRoute = async ({ params, request, locals }) => {
  const r = await findRecording(params.slug!, !!locals.user);
  if (!r || !hasAudio(r)) return new Response('Not found', { status: 404 });
  return stream(request, r.r2_key!, r.size, !!r.published);
};
