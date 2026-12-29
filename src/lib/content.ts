import { env } from 'cloudflare:workers';
import site from '../content/site.json';
import home from '../content/home.json';
import about from '../content/about.json';
import week from '../content/this-week.json';
import ministries from '../content/ministries.json';
import watch from '../content/watch.json';
import give from '../content/give.json';
import links from '../content/links.json';

const defaults = {
  site, home, about, ministries, watch, give, links,
  'this-week': week as Omit<typeof week, 'notices'> & { notices: { title: string; text: string }[] },
};
export type Content = typeof defaults;
export type File = keyof Content;
type Json = string | Json[] | { [key: string]: Json };

export const isFile = (f: unknown): f is File => typeof f === 'string' && Object.hasOwn(defaults, f);

/** Lists people can add to, and what a new entry starts as. '*' is any index. */
const LISTS: Record<string, Json> = {
  'home:welcome': 'New paragraph',
  'about:beginning': 'New paragraph',
  'about:beliefs': { title: 'New heading', text: 'New text' },
  'about:distinctives': { title: 'New distinctive', text: 'New text' },
  'this-week:events': { when: 'Every week', time: 'Time', title: 'New event', text: 'What happens' },
  'this-week:notices': { title: 'New notice', text: 'Details' },
  'ministries:groups.*.items': { title: 'New ministry', text: 'What it is' },
  'give:body': 'New paragraph',
  'give:post': 'New line',
  'links:links': { name: 'New link', url: '', text: '' },
};

export async function loadContent(): Promise<{ content: Content; versions: Record<string, number> }> {
  const content = structuredClone(defaults);
  const versions: Record<string, number> = {};
  try {
    const { results } = await env.DB.prepare('SELECT file, version, json FROM content').all<{ file: string; version: number; json: string }>();
    for (const row of results) {
      if (!isFile(row.file)) continue;
      Object.assign(content[row.file], JSON.parse(row.json));
      versions[row.file] = row.version;
    }
  } catch (err) {
    // The site still works, with its original words, if the database is unavailable.
    console.error('content database unavailable', err);
  }
  return { content, versions };
}

export class EditError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Finds the object or list holding the last part of a path. Refuses anything that does not already exist. */
function locate(doc: Json, path: string): { parent: Record<string, Json>; key: string } {
  const keys = path.split('.');
  let node: Json = doc;
  keys.forEach((key, i) => {
    const ok = typeof node === 'object' && (Array.isArray(node) ? /^\d+$/.test(key) && +key < node.length : Object.hasOwn(node, key));
    if (!ok) throw new EditError('That part of the page no longer exists. Reload and try again.', 409);
    if (i < keys.length - 1) node = (node as Record<string, Json>)[key];
  });
  return { parent: node as Record<string, Json>, key: keys.at(-1)! };
}

function clean(key: string, value: unknown): string {
  if (typeof value !== 'string') throw new EditError('Only text can be saved.');
  const text = value.replace(/[\u0000-\u001f\u007f\u00a0]+/g, ' ').trim();
  if (text.length > 5000) throw new EditError('That text is too long.');
  if (/url$/i.test(key) && text && !(/^https?:\/\//i.test(text) && URL.canParse(text))) {
    throw new EditError('Links must start with https://');
  }
  if (!text && /^(title|name|headline|email|phone|phoneIntl)$/.test(key)) throw new EditError('Headings, names and contact details cannot be empty.');
  return text;
}

export type Change =
  | { type: 'text'; file: File; path: string; value: string }
  | { type: 'list'; file: File; path: string; action: 'add' | 'remove' | 'up' | 'down'; index: number };

export async function applyChanges(changes: Change[], versions: Record<string, number>, user: string) {
  const { content, versions: current } = await loadContent();
  const files = new Set<File>();

  for (const c of changes) {
    if (!isFile(c?.file) || typeof c.path !== 'string') throw new EditError('Unknown page.');
    files.add(c.file);
    const { parent, key } = locate(content[c.file] as unknown as Json, c.path);
    if (c.type === 'text') {
      if (typeof parent[key] !== 'string') throw new EditError('That part of the page cannot be edited.');
      parent[key] = clean(key, c.value);
    } else {
      const template = LISTS[`${c.file}:${c.path.replace(/\.\d+(?=\.|$)/g, '.*')}`];
      const items = parent[key];
      if (template === undefined || !Array.isArray(items)) throw new EditError('That list cannot be changed.');
      const i = c.index;
      if (c.action === 'add') {
        if (items.length >= 100) throw new EditError('That list is full.');
        items.push(structuredClone(template));
      } else if (!Number.isInteger(i) || i < 0 || i >= items.length) {
        throw new EditError('That entry no longer exists. Reload and try again.', 409);
      } else if (c.action === 'remove') items.splice(i, 1);
      else {
        const to = c.action === 'up' ? i - 1 : i + 1;
        if (to >= 0 && to < items.length) [items[i], items[to]] = [items[to], items[i]];
      }
    }
  }
  for (const file of files) {
    if ((versions[file] ?? 0) !== (current[file] ?? 0)) throw new EditError('Someone else has changed this page. Reload to see their version, then make your change again.', 409);
  }
  await save([...files].map((file) => ({ file, json: JSON.stringify(content[file]), version: (current[file] ?? 0) + 1 })), user);
}

async function save(docs: { file: File; json: string; version: number }[], user: string) {
  try {
    // One transaction. If the version already exists the insert fails and nothing is saved.
    await env.DB.batch(docs.flatMap(({ file, json, version }) => [
      ...(version === 1 ? [env.DB.prepare('INSERT OR IGNORE INTO content_history (file, version, json, saved_by) VALUES (?, 0, ?, ?)').bind(file, JSON.stringify(defaults[file]), 'Original')] : []),
      env.DB.prepare('INSERT INTO content_history (file, version, json, saved_by) VALUES (?, ?, ?, ?)').bind(file, version, json, user),
      env.DB.prepare('INSERT INTO content (file, version, json) VALUES (?1, ?2, ?3) ON CONFLICT (file) DO UPDATE SET version = ?2, json = ?3').bind(file, version, json),
    ]));
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw new EditError('Someone else saved this page at the same moment. Reload and try again.', 409);
    throw err;
  }
}

export async function restore(file: File, version: number, user: string) {
  const old = await env.DB.prepare('SELECT json FROM content_history WHERE file = ? AND version = ?').bind(file, version).first<{ json: string }>();
  if (!old) throw new EditError('That version no longer exists.', 404);
  const now = await env.DB.prepare('SELECT version FROM content WHERE file = ?').bind(file).first<{ version: number }>();
  await save([{ file, json: old.json, version: (now?.version ?? 0) + 1 }], user);
}
