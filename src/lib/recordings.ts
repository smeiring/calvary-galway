import { env } from 'cloudflare:workers';
import { EditError } from './content';
import { getRecording } from './drive';

export interface Recording {
  id: number; slug: string; title: string; date: string; speaker: string; passage: string; series: string; summary: string;
  published: number; drive_file_id: string; video: 'archived' | 'copying' | 'ready' | 'failed'; r2_key: string | null;
  size: number; copied: number; error: string; updated_at: string;
}

export const niceDate = (iso: string, weekday = false) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IE', { ...(weekday && { weekday: 'long' }), day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export async function publicRecordings(): Promise<Recording[]> {
  try {
    return (await env.DB.prepare("SELECT * FROM recordings WHERE published = 1 AND video = 'ready' ORDER BY date DESC, id DESC LIMIT 200").all<Recording>()).results;
  } catch (err) {
    console.error('recordings unavailable', err);
    return [];
  }
}

/** Editors can also see drafts. */
export async function findRecording(slug: string, editor: boolean) {
  const r = await env.DB.prepare('SELECT * FROM recordings WHERE slug = ?').bind(slug).first<Recording>();
  return r && r.video === 'ready' && r.r2_key && (r.published || editor) ? r : null;
}

export const allRecordings = async () =>
  (await env.DB.prepare('SELECT * FROM recordings ORDER BY date DESC, id DESC LIMIT 500').all<Recording>()).results;

const byId = async (id: unknown) => {
  const r = await env.DB.prepare('SELECT * FROM recordings WHERE id = ?').bind(Number(id)).first<Recording>();
  if (!r) throw new EditError('That recording no longer exists.', 404);
  return r;
};

function details(input: Record<string, unknown>) {
  const text = (k: string, max: number) => (typeof input[k] === 'string' ? (input[k] as string).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
  const d = { title: text('title', 200), date: text('date', 10), speaker: text('speaker', 100), passage: text('passage', 100), series: text('series', 100), summary: text('summary', 1000) };
  if (!d.title) throw new EditError('Give the message a title.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || new Date(`${d.date}T00:00:00Z`).toJSON()?.slice(0, 10) !== d.date) throw new EditError('Enter the date it was preached.');
  return d;
}

const slugify = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'message';

/** Claims the row first, so two clicks start one copy. A copy silent for over an hour can be restarted. */
async function startCopy(id: number) {
  const { meta } = await env.DB.prepare(
    "UPDATE recordings SET video = 'copying', copied = 0, error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND (video != 'copying' OR updated_at < datetime('now', '-1 hour'))",
  ).bind(id).run();
  if (!meta.changes) throw new EditError('That recording is already being copied.', 409);
  try {
    await env.COPY.create({ params: { id } });
  } catch (err) {
    await env.DB.prepare("UPDATE recordings SET video = 'failed', error = 'The copy could not start.' WHERE id = ?").bind(id).run();
    throw err;
  }
}

export async function recordingAction(input: Record<string, unknown>) {
  switch (input.action) {
    case 'add': {
      const d = details(input);
      const file = await getRecording(String(input.driveFileId ?? '')).catch((e) => { throw new EditError(e.message); });
      const slug = `${d.date}-${slugify(d.title)}`;
      const insert = (s: string) => env.DB.prepare(
        'INSERT INTO recordings (slug, title, date, speaker, passage, series, summary, drive_file_id, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      ).bind(s, d.title, d.date, d.speaker, d.passage, d.series, d.summary, file.id, file.bytes).first<{ id: number }>();
      if (await env.DB.prepare('SELECT 1 FROM recordings WHERE drive_file_id = ?').bind(file.id).first()) throw new EditError('That recording has already been added.', 409);
      const taken = await env.DB.prepare('SELECT 1 FROM recordings WHERE slug = ?').bind(slug).first();
      const row = await insert(taken ? `${slug}-${crypto.randomUUID().slice(0, 4)}` : slug);
      return startCopy(row!.id);
    }
    case 'details': {
      const r = await byId(input.id);
      const d = details(input);
      await env.DB.prepare('UPDATE recordings SET title = ?, date = ?, speaker = ?, passage = ?, series = ?, summary = ? WHERE id = ?')
        .bind(d.title, d.date, d.speaker, d.passage, d.series, d.summary, r.id).run();
      return;
    }
    case 'copy': return startCopy((await byId(input.id)).id);
    case 'publish': {
      const r = await byId(input.id);
      if (r.video !== 'ready') throw new EditError('Wait until the recording has finished copying.', 409);
      await env.DB.prepare('UPDATE recordings SET published = 1 WHERE id = ?').bind(r.id).run();
      return;
    }
    case 'unpublish':
      await env.DB.prepare('UPDATE recordings SET published = 0 WHERE id = ?').bind((await byId(input.id)).id).run();
      return;
    case 'archive': {
      // Frees space on Cloudflare. The details and the original in Drive stay, so it can be copied back.
      const r = await byId(input.id);
      if (r.video !== 'ready') throw new EditError('There is no copy to remove.', 409);
      await env.DB.prepare("UPDATE recordings SET video = 'archived', r2_key = NULL, copied = 0 WHERE id = ?").bind(r.id).run();
      if (r.r2_key) await env.MEDIA.delete(r.r2_key);
      return;
    }
    default: throw new EditError('Unknown action.');
  }
}
