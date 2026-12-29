import { env } from 'cloudflare:workers';
import { b64url } from './auth';

const API = 'https://www.googleapis.com/drive/v3/files';
const TOKEN = 'https://oauth2.googleapis.com/token';
const FIELDS = 'id,name,mimeType,size,createdTime,parents,trashed,videoMediaMetadata(width,height,durationMillis)';

export interface DriveFile {
  id: string; name: string; mimeType: string; size?: string; createdTime: string; parents?: string[]; trashed?: boolean;
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

/** Browsers can play these as they are. Anything else must be converted first. */
export const playable = (f: { mimeType: string }) => ['video/mp4', 'video/webm'].includes(f.mimeType);

let cached: { token: string; expires: number } | undefined;

/** Signs in as the service account, which sees only the folder shared with it, read only. */
async function token(): Promise<string> {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  if (!env.GOOGLE_SERVICE_ACCOUNT) throw new Error('Google Drive is not connected yet. See the README, "Google setup".');
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT) as { client_email: string; private_key: string };
  const now = Math.floor(Date.now() / 1000);
  const part = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: account.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: TOKEN, iat: now, exp: now + 3600,
  })}`;
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const res = await fetch(TOKEN, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }),
  });
  if (!res.ok) throw new Error(`Google refused the service account (${res.status}).`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return cached.token;
}

async function get(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers: { ...headers, authorization: `Bearer ${await token()}` } });
  if (res.ok) return res;
  const body = await res.text();
  if (res.status === 404) throw new Error('Google Drive cannot find that file. Is it still in the shared folder?');
  if (body.includes('downloadQuotaExceeded')) throw new Error('Google Drive has paused downloads of this file. Try again tomorrow.');
  throw new Error(`Google Drive answered with an error (${res.status}).`);
}

const FOLDER = 'application/vnd.google-apps.folder';
/** Enough for a folder per year with a folder per month inside, many times over. */
const MAX_FOLDERS = 300;
const MAX_DEPTH = 6;

function rootFolder(): string {
  if (!env.DRIVE_FOLDER_ID || !/^[\w-]+$/.test(env.DRIVE_FOLDER_ID)) throw new Error('No Drive folder is set. See the README, "Google setup".');
  return env.DRIVE_FOLDER_ID;
}

/** The shared folder and every folder inside it, by id, with a name to show such as "2026 / January". */
async function folders(): Promise<Map<string, string>> {
  const root = rootFolder();
  // Drive lists an unshared folder as empty, so ask for the folder itself to tell the two apart.
  const check = await fetch(`${API}/${encodeURIComponent(root)}?fields=id&supportsAllDrives=true`, { headers: { authorization: `Bearer ${await token()}` } });
  if (check.status === 404 || check.status === 403) {
    const account = (JSON.parse(env.GOOGLE_SERVICE_ACCOUNT ?? '{}') as { client_email?: string }).client_email ?? 'the service account';
    throw new Error(`The website cannot see the recordings folder. In Google Drive, share it with ${account} as Viewer.`);
  }
  if (!check.ok) throw new Error(`Google Drive answered with an error (${check.status}).`);
  const found = new Map([[root, '']]);
  let level = [root];
  for (let depth = 0; level.length && depth < MAX_DEPTH; depth++) {
    const below: string[] = [];
    // One question per 40 folders keeps the address short.
    for (let i = 0; i < level.length; i += 40) {
      const parents = level.slice(i, i + 40).map((id) => `'${id}' in parents`).join(' or ');
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({
          q: `(${parents}) and mimeType = '${FOLDER}' and trashed = false`, pageSize: '1000', fields: 'nextPageToken,files(id,name,parents)',
          supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        });
        if (pageToken) q.set('pageToken', pageToken);
        const page = (await (await get(`${API}?${q}`)).json()) as { files: { id: string; name: string; parents?: string[] }[]; nextPageToken?: string };
        for (const f of page.files) {
          if (found.has(f.id)) continue;
          const above = found.get(f.parents?.find((p) => found.has(p)) ?? '') ?? '';
          found.set(f.id, above ? `${above} / ${f.name}` : f.name);
          below.push(f.id);
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
      if (found.size > MAX_FOLDERS) throw new Error(`The recordings folder has more than ${MAX_FOLDERS} folders inside it. Move some out.`);
    }
    level = below;
  }
  return found;
}

/**
 * Videos anywhere in the shared folder, newest first. The service account sees only what is shared with it,
 * and anything shared with it some other way is left out, so a page can hold fewer than 30.
 */
export async function listVideos(pageToken?: string): Promise<{ files: (DriveFile & { folder: string })[]; nextPageToken?: string }> {
  const inside = await folders();
  const q = new URLSearchParams({
    q: `mimeType contains 'video/' and trashed = false`,
    orderBy: 'createdTime desc', pageSize: '30', fields: `nextPageToken,files(${FIELDS})`,
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
  });
  if (pageToken) q.set('pageToken', pageToken);
  const page = (await (await get(`${API}?${q}`)).json()) as { files: DriveFile[]; nextPageToken?: string };
  const files = page.files.flatMap((f) => {
    const parent = f.parents?.find((p) => inside.has(p));
    return parent ? [{ ...f, folder: inside.get(parent) ?? '' }] : [];
  });
  return { files, nextPageToken: page.nextPageToken };
}

/** Whether the file is in the shared folder or in a folder inside it, by walking up from the file. */
async function inRecordings(file: DriveFile): Promise<boolean> {
  const root = rootFolder();
  let parents = file.parents ?? [];
  for (let depth = 0; parents.length && depth <= MAX_DEPTH; depth++) {
    if (parents.includes(root)) return true;
    const res = await fetch(`${API}/${encodeURIComponent(parents[0])}?${new URLSearchParams({ fields: 'parents', supportsAllDrives: 'true' })}`, {
      headers: { authorization: `Bearer ${await token()}` },
    });
    // The service account cannot see a folder that is not shared with it, so that is outside.
    if (res.status === 404 || res.status === 403) return false;
    if (!res.ok) throw new Error(`Google Drive answered with an error (${res.status}).`);
    parents = ((await res.json()) as { parents?: string[] }).parents ?? [];
  }
  return false;
}

/** Only files inside the shared folder count, whatever id is asked for. */
export async function getVideo(id: string): Promise<DriveFile & { bytes: number }> {
  const file = (await (await get(`${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: FIELDS, supportsAllDrives: 'true' })}`)).json()) as DriveFile;
  if (file.trashed || !(await inRecordings(file))) throw new Error('That file is not in the recordings folder.');
  if (!playable(file)) throw new Error('That file is not an MP4, so browsers may not play it. Convert it first.');
  const bytes = Number(file.size);
  if (!(bytes > 0)) throw new Error('That file is empty.');
  return { ...file, bytes };
}

/** One slice of the file, as a stream that never sits in memory. */
export async function readRange(id: string, start: number, end: number, total: number): Promise<ReadableStream> {
  const res = await get(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { range: `bytes=${start}-${end}` });
  if (res.status !== 206 || res.headers.get('content-range') !== `bytes ${start}-${end}/${total}` || !res.body) {
    await res.body?.cancel();
    throw new Error('The file changed in Google Drive while it was being copied.');
  }
  return res.body;
}
