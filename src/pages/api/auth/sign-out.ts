import type { APIRoute } from 'astro';
import { SESSION } from '../../../lib/auth';

export const POST: APIRoute = ({ cookies, redirect }) => {
  cookies.delete(SESSION, { path: '/', secure: true });
  return redirect('/', 303);
};
