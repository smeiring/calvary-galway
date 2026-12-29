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

export async function listVideos(pageToken?: string): Promise<{ files: DriveFile[]; nextPageToken?: string }> {
  if (!env.DRIVE_FOLDER_ID || !/^[\w-]+$/.test(env.DRIVE_FOLDER_ID)) throw new Error('No Drive folder is set. See the README, "Google setup".');
  const q = new URLSearchParams({
    q: `'${env.DRIVE_FOLDER_ID}' in parents and mimeType contains 'video/' and trashed = false`,
    orderBy: 'createdTime desc', pageSize: '30', fields: `nextPageToken,files(${FIELDS})`,
    supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
  });
  if (pageToken) q.set('pageToken', pageToken);
  return (await get(`${API}?${q}`)).json();
}

/** Only files directly inside the shared folder count, whatever id is asked for. */
export async function getVideo(id: string): Promise<DriveFile & { bytes: number }> {
  const file = (await (await get(`${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: FIELDS, supportsAllDrives: 'true' })}`)).json()) as DriveFile;
  if (file.trashed || !file.parents?.includes(env.DRIVE_FOLDER_ID ?? '')) throw new Error('That file is not in the recordings folder.');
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
