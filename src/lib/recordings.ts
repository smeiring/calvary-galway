import { env } from 'cloudflare:workers';
import { EditError } from './content';
import { getRecording } from './drive';

export interface Recording {
  id: number; slug: string; title: string; date: string; speaker: string; passage: string; series: string; summary: string;
  published: number; drive_file_id: string; video: 'archived' | 'copying' | 'ready' | 'failed'; r2_key: string | null;
  size: number; copied: number; error: string; updated_at: string;
  highlight_key: string | null; highlight_size: number;
  /** 1 if there are teaching notes. Lists load this instead of the notes themselves. */
  has_notes: number;
  /** Only loaded for a single message. */
  notes?: string;
}

/** The full recording is on Cloudflare and can be played. */
export const hasAudio = (r: Pick<Recording, 'video' | 'r2_key'>) => r.video === 'ready' && !!r.r2_key;
/** Notes or a highlight stand in for a recording that was lost. */
export const hasContent = (r: Recording) => hasAudio(r) || !!r.has_notes || !!r.highlight_key;
/** Added from the editor with notes only: there is nothing in Drive to copy. */
export const notesOnly = (r: Pick<Recording, 'drive_file_id'>) => r.drive_file_id.startsWith('notes:');
/** What a message has, for lists: "audio", "audio and notes", "notes and highlight" and so on. */
export const formats = (r: Recording) =>
  [hasAudio(r) && 'audio', !!r.has_notes && 'notes', !hasAudio(r) && !!r.highlight_key && 'highlight'].filter(Boolean).join(' and ');

// The columns the lists need.
const LIST = "id, slug, title, date, speaker, passage, series, summary, published, drive_file_id, video, r2_key, size, copied, error, updated_at, highlight_key, highlight_size, notes != '' AS has_notes";
// Public: published, with a recording, notes or a highlight to show.
const PUBLIC = "published = 1 AND (video = 'ready' OR notes != '' OR highlight_key IS NOT NULL)";

export const niceDate = (iso: string, weekday = false) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IE', { ...(weekday && { weekday: 'long' }), day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export async function publicRecordings(): Promise<Recording[]> {
  try {
    return (await env.DB.prepare(`SELECT ${LIST} FROM recordings WHERE ${PUBLIC} ORDER BY date DESC, id DESC LIMIT 2000`).all<Recording>()).results;
  } catch (err) {
    console.error('recordings unavailable', err);
    return [];
  }
}

const BOOKS = ('genesis exodus leviticus numbers deuteronomy joshua judges ruth 1samuel 2samuel 1kings 2kings 1chronicles 2chronicles ezra '
  + 'nehemiah esther job psalms proverbs ecclesiastes songofsongs isaiah jeremiah lamentations ezekiel daniel hosea joel amos obadiah jonah '
  + 'micah nahum habakkuk zephaniah haggai zechariah malachi matthew mark luke john acts romans 1corinthians 2corinthians galatians ephesians '
  + 'philippians colossians 1thessalonians 2thessalonians 1timothy 2timothy titus philemon hebrews james 1peter 2peter 1john 2john 3john jude revelation').split(' ');

/** Where a passage such as "Hebrews 9:15-22" or "1 John 2" falls in the Bible, as [book, chapter, verse]. */
function place(passage: string): [number, number, number] | undefined {
  const m = /^\s*((?:[1-3]\s*)?[a-z][a-z .]*?)\.?\s*(\d+)(?:\s*[:.v]\s*(\d+))?/i.exec(passage);
  if (!m) return;
  const name = m[1].toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^songofsolomon$/, 'songofsongs').replace(/^psalm$/, 'psalms');
  const book = name.length >= 3 ? BOOKS.findIndex((b) => b.startsWith(name)) : -1;
  return [book < 0 ? 99 : book, Number(m[2]), Number(m[3] ?? 0)];
}

export const BOOK_NAMES = ['Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel', '1 Kings', '2 Kings',
  '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Songs', 'Isaiah', 'Jeremiah',
  'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah',
  'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians',
  '1 Thessalonians', '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter', '2 Peter', '1 John', '2 John',
  '3 John', 'Jude', 'Revelation'];
/** Matthew is the first book of the New Testament. */
export const NEW_TESTAMENT = 39;

/** Every book of the Bible with its messages in Bible order, and the messages that have no passage. */
export function byBook(list: Recording[]): { books: { name: string; messages: Recording[] }[]; other: Recording[] } {
  const books = BOOK_NAMES.map((name) => ({ name, messages: [] as Recording[] }));
  const other: Recording[] = [];
  for (const r of bibleOrder(list)) {
    // A passage with no chapter, such as "Joshua", goes by its series name instead.
    const at = [place(r.passage)?.[0], BOOK_NAMES.indexOf(r.series.trim()), BOOK_NAMES.indexOf(r.passage.trim())].find((i) => i !== undefined && i >= 0 && i < 99);
    // A message with no chapter, such as an introduction to the book, goes first.
    if (at !== undefined && books[at]) books[at].messages[place(r.passage) ? 'push' : 'unshift'](r);
    else other.push(r);
  }
  return { books, other };
}

/** The series being preached now: the series of the newest message, if it is a book of the Bible and was preached in the last two months. */
export function currentSeries(list: Recording[]): Series | undefined {
  const recent = recentTeachings(list, 1)[0];
  if (!recent || !BOOK_NAMES.includes(recent.series.trim())) return;
  return groupSeries(list).find((g) => g.slug === seriesSlug(recent.series));
}

/** The messages preached in the last two months, newest first, at most eight. The list comes newest first. */
export function recentTeachings(list: Recording[], max = 8): Recording[] {
  const cutoff = new Date(Date.now() - 61 * 86_400_000).toISOString().slice(0, 10);
  return list.filter((r) => r.date >= cutoff).slice(0, max);
}

/** Bible order: book, chapter, verse. Messages without a passage go last, oldest first. */
export function bibleOrder(list: Recording[]): Recording[] {
  const key = new Map(list.map((r) => [r, place(r.passage) ?? [100, 0, 0]]));
  return [...list].sort((a, b) => {
    const [x, y] = [key.get(a)!, key.get(b)!];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.date.localeCompare(b.date) || a.id - b.id;
  });
}

/** The address of a series page. Messages with no series are under "other". */
export const seriesSlug = (series: string) => (series.trim() ? slugify(series) : 'other');

export interface Series { slug: string; name: string; messages: Recording[]; first: string; last: string }

/** Every series, the one with the newest message first. Messages come newest first, as publicRecordings gives them. */
export function groupSeries(list: Recording[]): Series[] {
  const groups = new Map<string, Series>();
  for (const r of list) {
    const slug = seriesSlug(r.series);
    const g = groups.get(slug) ?? { slug, name: r.series.trim(), messages: [], first: r.date, last: r.date };
    g.messages.push(r);
    if (r.date < g.first) g.first = r.date;
    if (r.date > g.last) g.last = r.date;
    groups.set(slug, g);
  }
  // "Other messages" goes last whatever its dates.
  return [...groups.values()].sort((a, b) => Number(a.slug === 'other') - Number(b.slug === 'other') || b.last.localeCompare(a.last));
}

/** Editors can also see drafts. */
export async function findRecording(slug: string, editor: boolean) {
  const r = await env.DB.prepare("SELECT *, notes != '' AS has_notes FROM recordings WHERE slug = ?").bind(slug).first<Recording>();
  return r && hasContent(r) && (r.published || editor) ? r : null;
}

export const allRecordings = async () =>
  (await env.DB.prepare(`SELECT ${LIST} FROM recordings ORDER BY date DESC, id DESC LIMIT 2000`).all<Recording>()).results;

/** One message with its notes, for the notes editor. */
export const recordingById = (id: unknown) =>
  env.DB.prepare("SELECT *, notes != '' AS has_notes FROM recordings WHERE id = ?").bind(Number(id)).first<Recording>();

const byId = async (id: unknown) => {
  const r = await recordingById(id);
  if (!r) throw new EditError('That recording no longer exists.', 404);
  return r;
};

const NOTES_MAX = 60_000;
const notesText = (input: Record<string, unknown>) =>
  typeof input.notes === 'string' ? input.notes.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, '').trim().slice(0, NOTES_MAX) : '';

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
    case 'addNotes': {
      // A Sunday whose recording was lost: the details and the notes, and nothing in Drive.
      const d = details(input);
      const notes = notesText(input);
      if (!notes) throw new EditError('Paste the teaching notes.');
      const slug = `${d.date}-${slugify(d.title)}`;
      const taken = await env.DB.prepare('SELECT 1 FROM recordings WHERE slug = ?').bind(slug).first();
      await env.DB.prepare('INSERT INTO recordings (slug, title, date, speaker, passage, series, summary, notes, drive_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(taken ? `${slug}-${crypto.randomUUID().slice(0, 4)}` : slug, d.title, d.date, d.speaker, d.passage, d.series, d.summary, notes, `notes:${crypto.randomUUID()}`).run();
      return;
    }
    case 'notes': {
      const r = await byId(input.id);
      await env.DB.prepare('UPDATE recordings SET notes = ? WHERE id = ?').bind(notesText(input), r.id).run();
      return;
    }
    case 'copy': {
      const r = await byId(input.id);
      if (notesOnly(r)) throw new EditError('This message has notes only. There is no recording in Drive to copy.', 409);
      return startCopy(r.id);
    }
    case 'publish': {
      const r = await byId(input.id);
      if (!hasContent(r)) throw new EditError(r.video === 'copying' ? 'Wait until the recording has finished copying.' : 'Add the recording or the teaching notes first.', 409);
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
