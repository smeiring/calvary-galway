#!/usr/bin/env node
// Loads cleaned-up teaching notes into the database.
//
//   node scripts/load-notes.mjs notes.json [--live] [--replace]
//
// notes.json is a list of { date, title, passage, series, notes }. Each one is matched by date (and
// passage, when a Sunday has more than one message). A match gets the notes; with no match, a new
// notes-only message is added as a draft. Existing notes are kept unless --replace is given.
// Without --live it writes to the local database, for checking with `npm run preview`.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const [file, ...flags] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/load-notes.mjs notes.json [--live] [--replace]'); process.exit(1); }
const where = flags.includes('--live') ? '--remote' : '--local';
const replace = flags.includes('--replace');
const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true', npm_config_loglevel: 'error' };
const q = (s) => `'${String(s ?? '').replace(/'/g, "''")}'`;
const d1 = (args) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', where, '--json', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))[0].results;
const slugify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'message';
const book = (p) => (p ?? '').toLowerCase().replace(/[^a-z0-9: -]/g, '').trim();

const items = JSON.parse(readFileSync(file, 'utf8'));
const existing = d1(['--command', "SELECT id, slug, date, title, passage, notes != '' AS has_notes, published FROM recordings"]);
const slugs = new Set(existing.map((r) => r.slug));
const sql = [];
for (const it of items) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date ?? '') || !it.title || !it.notes?.trim()) { console.log('SKIP (needs date, title and notes):', it.date, it.title); continue; }
  const notes = it.notes.trim().slice(0, 60000);
  let same = existing.filter((r) => r.date === it.date);
  if (same.length > 1 && it.passage) same = same.filter((r) => book(r.passage).startsWith(book(it.passage).split(':')[0])) ;
  if (same.length > 1) { console.log('SKIP (more than one message that day; add the passage):', it.date, same.map((r) => r.title).join(' / ')); continue; }
  const r = same[0];
  if (r) {
    if (r.has_notes && !replace) { console.log('KEEP (already has notes; use --replace):', it.date, r.title); continue; }
    sql.push(`UPDATE recordings SET notes = ${q(notes)} WHERE id = ${Number(r.id)};`);
    console.log(`NOTES  ${it.date} ${r.title}${r.published ? '' : ' (draft)'}`);
  } else {
    let slug = `${it.date}-${slugify(it.title)}`;
    if (slugs.has(slug)) slug += `-${randomUUID().slice(0, 4)}`;
    slugs.add(slug);
    sql.push(`INSERT INTO recordings (slug, title, date, speaker, passage, series, summary, notes, drive_file_id) VALUES (${[slug, it.title, it.date, it.speaker ?? '', it.passage ?? '', it.series ?? '', it.summary ?? '', notes, `notes:${randomUUID()}`].map(q).join(', ')});`);
    console.log(`NEW    ${it.date} ${it.title} (draft: publish it from Recordings)`);
  }
}
if (sql.length) {
  const out = join(mkdtempSync(join(tmpdir(), 'notes-')), 'notes.sql');
  writeFileSync(out, sql.join('\n'));
  d1(['--file', out]);
}
console.log(`${sql.length} saved to the ${where === '--remote' ? 'live' : 'local'} database.`);
