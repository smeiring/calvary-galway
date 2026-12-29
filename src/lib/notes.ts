/** A block of teaching notes: a heading, a paragraph (its line breaks kept) or a bulleted list. */
export type Block = { kind: 'heading' | 'text'; text: string } | { kind: 'list'; items: string[] };

/**
 * Notes are plain text. A line starting "#" is a heading, lines starting "-", "*" or "•" are a list,
 * and a blank line starts a new paragraph.
 */
export function noteBlocks(notes: string): Block[] {
  const out: Block[] = [];
  let text: string[] = [];
  let items: string[] = [];
  const flush = () => {
    if (text.length) out.push({ kind: 'text', text: text.join('\n') });
    if (items.length) out.push({ kind: 'list', items });
    text = [];
    items = [];
  };
  for (const raw of notes.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const heading = /^#+\s*(.+)$/.exec(line);
    const item = /^[-*•]\s+(.+)$/.exec(line);
    if (heading) { flush(); out.push({ kind: 'heading', text: heading[1] }); }
    else if (item) { if (text.length) flush(); items.push(item[1]); }
    else { if (items.length) flush(); text.push(line); }
  }
  flush();
  return out;
}
