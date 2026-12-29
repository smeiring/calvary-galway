import { defineMiddleware } from 'astro:middleware';
import { isAdmin, SESSION, unseal } from './lib/auth';
import { loadContent } from './lib/content';

const CSP = [
  "default-src 'self'", "img-src 'self' data:", "media-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com", 'frame-src https://challenges.cloudflare.com',
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

// Addresses from the old Weebly site, so saved links and search results still land somewhere useful.
const OLD: Record<string, string> = {
  '/about-us.html': '/about', '/contact.html': '/contact', '/give.html': '/give', '/links.html': '/links',
  '/ministries.html': '/ministries', '/get-involved.html': '/ministries', '/outreach.html': '/ministries#outreach',
  '/small-groups.html': '/ministries#groups', '/worship.html': '/ministries#sundays', '/this-week.html': '/this-week',
  '/watch-live.html': '/teachings', '/watch': '/teachings', '/social-media.html': '/contact',
};

const json = (status: number, error: string) => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

export const onRequest = defineMiddleware(async (ctx, next) => {
  const { url, request, locals, cookies } = ctx;
  const path = url.pathname;
  const api = path.startsWith('/api/');

  // One address for the site: the bare domain goes to www. Old Weebly pages go to their new homes.
  if (url.hostname === 'calvarygalway.com') return Response.redirect(`https://www.calvarygalway.com${path}${url.search}`, 301);
  if (OLD[path]) return Response.redirect(new URL(OLD[path], url).href, 301);

  // Only this site's own pages may send changes.
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('origin') !== url.origin) return json(403, 'Request refused.');

  const session = cookies.has(SESSION) ? await unseal<{ email: string; name: string }>('session', cookies.get(SESSION)?.value) : null;
  const user = session && isAdmin(session.email) ? { email: session.email, name: session.name } : null;
  locals.user = user;

  if (/^\/(api\/)?admin(\/|$)/.test(path) && path !== '/admin/sign-in' && !user) {
    return api ? json(401, 'Your sign-in has expired. Sign in again in another tab, then retry.') : ctx.redirect(`/admin/sign-in?to=${encodeURIComponent(path)}`);
  }

  // Visitors get a copy up to a minute old. Editors always see the latest.
  const page = !api && !path.startsWith('/media/') && !path.startsWith('/admin');
  const cache = !import.meta.env.DEV && page && !user && request.method === 'GET' ? (caches as unknown as { default: Cache }).default : null;
  const key = `${url.origin}${path}`;
  const hit = await cache?.match(key);
  if (hit) return new Response(hit.body, hit);

  if (!api && !path.startsWith('/media/')) {
    Object.assign(locals, await loadContent());
    locals.edit = (file) => (p) => (user ? { 'data-edit': `${file}:${p}` } : ({} as Record<string, string>));
    locals.list = (file, p) => (user ? { 'data-list': `${file}:${p}` } : ({} as Record<string, string>));
  }

  const res = await next();
  const out = new Response(res.body, res);
  out.headers.set('x-content-type-options', 'nosniff');
  if (out.headers.get('content-type')?.startsWith('text/html')) {
    out.headers.set('content-security-policy', CSP);
    out.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    out.headers.set('strict-transport-security', 'max-age=31536000');
    out.headers.set('cache-control', cache && out.status === 200 ? 'public, max-age=0, s-maxage=60' : 'private, no-store');
    if (path.startsWith('/admin')) out.headers.set('x-robots-tag', 'noindex');
    if (cache && out.status === 200) ctx.locals.cfContext.waitUntil(cache.put(key, out.clone()));
  }
  return out;
});
