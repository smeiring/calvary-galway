import type { APIRoute } from 'astro';
import { groupSeries, publicRecordings } from '../lib/recordings';

export const GET: APIRoute = async ({ site }) => {
  const recordings = await publicRecordings();
  const paths = ['/', '/about', '/this-week', '/ministries', '/teachings', '/contact', '/give', '/links',
    ...groupSeries(recordings).map((s) => `/series/${s.slug}`), ...recordings.map((r) => `/sermons/${r.slug}`)];
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${new URL(p, site)}</loc></url>`).join('')}</urlset>`,
    { headers: { 'content-type': 'application/xml' } },
  );
};
