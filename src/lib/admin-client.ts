/** Sends a change. Returns null if it worked, or the message to show. */
export async function post(url: string, body: object): Promise<string | null> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return res.ok ? null : ((await res.json()) as { error: string }).error;
  } catch {
    return 'Not saved. Check your connection and try again.';
  }
}
