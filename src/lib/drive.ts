import { env } from 'cloudflare:workers';
import { b64url } from './auth';

const API = 'https://www.googleapis.com/drive/v3/files';
const TOKEN = 'https://oauth2.googleapis.com/token';
const FIELDS = 'id,name,mimeType,size,createdTime,parents,trashed,videoMediaMetadata(width,height,durationMillis)';

export interface DriveFile {
  id: string; name: string; mimeType: string; size?: string; createdTime: string; parents?: string[]; trashed?: boolean;
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

/** Browsers can play these as they are, stored with this extension. Anything else must be converted first. */
const PLAYABLE: Record<string, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a' };
export const playable = (f: { mimeType: string }) => f.mimeType in PLAYABLE;
export const extension = (mimeType: string) => PLAYABLE[mimeType] ?? 'mp4';
/** What the website serves a stored copy as, from its extension. */
export const servedAs = (key: string) =>
  ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', webm: 'video/webm' } as Record<string, string>)[key.split('.').pop() ?? ''] ?? 'video/mp4';
export const isAudio = (key: string | null) => !!key && servedAs(key).startsWith('audio/');
const media = (f: { mimeType: string }) => /^(video|audio)\//.test(f.mimeType);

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
/** How deep folders inside the shared folder may go. */
const MAX_DEPTH = 6;

function rootFolder(): string {
  if (!env.DRIVE_FOLDER_ID || !/^[\w-]+$/.test(env.DRIVE_FOLDER_ID)) throw new Error('No Drive folder is set. See the README, "Google setup".');
  return env.DRIVE_FOLDER_ID;
}

/** Like get, but a file the service account cannot see comes back as undefined. */
async function find<T>(id: string, fields: string): Promise<T | undefined> {
  const res = await fetch(`${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields, supportsAllDrives: 'true' })}`, {
    headers: { authorization: `Bearer ${await token()}` },
  });
  if (res.status === 404 || res.status === 403) return undefined;
  if (!res.ok) throw new Error(`Google Drive answered with an error (${res.status}).`);
  return res.json();
}

export interface Folder { id: string; name: string }

/**
 * One folder of the shared folder: the way down to it, the folders in it and a page of its recordings, newest first.
 * Other files in the folder are left out, so a page can hold fewer than 30.
 * Drive answers reliably about one folder at a time, but misses files when one question names several.
 */
export async function browse(folderId?: string, pageToken?: string): Promise<{
  path: Folder[]; folders: Folder[]; files: DriveFile[]; nextPageToken?: string;
}> {
  const root = rootFolder();
  const top = await find<Folder>(root, 'id,name');
  if (!top) {
    const account = (JSON.parse(env.GOOGLE_SERVICE_ACCOUNT ?? '{}') as { client_email?: string }).client_email ?? 'the service account';
    throw new Error(`The website cannot see the recordings folder. In Google Drive, share it with ${account} as Viewer.`);
  }
  // Walk up from the folder asked for, so only folders inside the shared one can be opened.
  const path: Folder[] = [];
  let id = folderId && /^[\w-]+$/.test(folderId) ? folderId : root;
  for (let depth = 0; id !== root; depth++) {
    const f = depth < MAX_DEPTH ? await find<Folder & { parents?: string[]; mimeType: string }>(id, 'id,name,parents,mimeType') : undefined;
    if (!f || f.mimeType !== FOLDER || !f.parents?.length) throw new Error('That folder is not in the recordings folder.');
    path.unshift({ id: f.id, name: f.name });
    id = f.parents.includes(root) ? root : f.parents[0];
  }
  path.unshift(top);
  const here = path[path.length - 1].id;
  const list = async <T>(q: string, orderBy: string, pageSize: number, fields: string, token?: string) => {
    const params = new URLSearchParams({ q, orderBy, pageSize: String(pageSize), fields, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
    if (token) params.set('pageToken', token);
    return (await (await get(`${API}?${params}`)).json()) as T;
  };
  const [sub, videos] = await Promise.all([
    list<{ files: Folder[] }>(`'${here}' in parents and mimeType = '${FOLDER}' and trashed = false`, 'name', 200, 'files(id,name)'),
    // Asking for two kinds of file at once is the sort of question Drive answers unreliably, so filter here.
    list<{ files: DriveFile[]; nextPageToken?: string }>(`'${here}' in parents and mimeType != '${FOLDER}' and trashed = false`,
      'createdTime desc', 30, `nextPageToken,files(${FIELDS})`, pageToken),
  ]);
  return { path, folders: sub.files, files: videos.files.filter(media), nextPageToken: videos.nextPageToken };
}

/** Whether the file is in the shared folder or in a folder inside it, by walking up from the file. */
async function inRecordings(file: DriveFile): Promise<boolean> {
  const root = rootFolder();
  let parents = file.parents ?? [];
  for (let depth = 0; parents.length && depth <= MAX_DEPTH; depth++) {
    if (parents.includes(root)) return true;
    // The service account cannot see a folder that is not shared with it, so that is outside.
    parents = (await find<{ parents?: string[] }>(parents[0], 'parents'))?.parents ?? [];
  }
  return false;
}

/** Only files inside the shared folder count, whatever id is asked for. */
export async function getRecording(id: string): Promise<DriveFile & { bytes: number }> {
  const file = (await (await get(`${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: FIELDS, supportsAllDrives: 'true' })}`)).json()) as DriveFile;
  if (file.trashed || !(await inRecordings(file))) throw new Error('That file is not in the recordings folder.');
  if (!playable(file)) throw new Error('That file is not an MP4 or MP3, so browsers may not play it. Convert it first.');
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
