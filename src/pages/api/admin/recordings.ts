import type { APIRoute } from 'astro';
import { editorPost } from '../../../lib/api';
import { allRecordings, recordingAction } from '../../../lib/recordings';

export const POST = editorPost((body) => recordingAction(body));

/** Copy progress, polled by the recordings page. */
export const GET: APIRoute = async () =>
  Response.json((await allRecordings()).map(({ id, video, size, copied, error }) => ({ id, video, size, copied, error })), { headers: { 'cache-control': 'no-store' } });
