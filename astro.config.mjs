import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  site: 'https://www.calvarygalway.com',
  output: 'server',
  trailingSlash: 'never',
  session: false,
  adapter: cloudflare({ imageService: 'passthrough' }),
  build: { inlineStylesheets: 'never' },
  // Never inline scripts, so the Content-Security-Policy can forbid inline ones.
  vite: { build: { assetsInlineLimit: 0 } },
});
