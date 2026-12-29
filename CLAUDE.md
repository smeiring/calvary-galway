# Notes for Claude Code

Church website: Astro 7 (server output) on a Cloudflare Worker, with D1, R2 and Workflows. README.md has setup and structure.

- Stay on `@astrojs/cloudflare` v14. v15 drops `wrangler.jsonc` for Cloudflare's newer `cf` tool.
- Editable text goes in `src/content/*.json` and renders with `{...e('path')}`; lists also need `{...list(file, path)}` and a template in `LISTS` (`src/lib/content.ts`).
- Keep pages light: the free plan allows 10 ms of CPU per request and 50 outside requests per copy.
- No inline scripts and no third-party hosts without changing the policy in `src/middleware.ts`.
- `src/middleware.ts` guards `/admin` and `/api/admin`. Put new editor endpoints there and wrap POSTs in `editorPost`.
- Schema changes are new files in `migrations/`, never edits to old ones.
- Run `npm run build` before finishing; it type-checks first.
