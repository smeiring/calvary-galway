# Calvary Galway website

Astro (TypeScript) on a Cloudflare Worker. Editors sign in with Google, change words and lists on the page itself, and copy
recordings from Google Drive to the site.

| Part | Where |
| --- | --- |
| Pages and templates | `src/pages`, `src/layouts`, `src/components` |
| Original words, used until a page is edited | `src/content/*.json` |
| Edits, history, list of recordings | Cloudflare D1 (`migrations/`) |
| Videos | Cloudflare R2, served at `/media/` |
| Drive to Cloudflare copying | `src/lib/copy-recording.ts`, a Cloudflare Workflow |
| Sign-in and who may edit | `src/lib/auth.ts`, `src/pages/api/auth/`, `src/middleware.ts` |

## 1. Cloudflare setup

Needs Node 22.12 or newer. R2 asks for a payment card even though the first 10 GB are free.

```sh
npm ci
npx wrangler login
npx wrangler d1 create calvary-galway              # paste the database_id it prints into wrangler.jsonc
npx wrangler r2 bucket create calvary-galway-media
npm run deploy                                     # prints https://calvary-galway.<name>.workers.dev
```

The public site works from here. Signing in needs step 2.

## 2. Google setup

Use a project that belongs to you or the church, not an employer's.

1. **APIs & Services > Library:** enable the Google Drive API.
2. **OAuth consent screen:** External, app name "Calvary Galway". The only scopes are `openid`, `email` and `profile`.
   Publish the app, or only listed test users can sign in.
3. **Credentials > OAuth client ID > Web application.** Redirect addresses:
   - `https://calvary-galway.<name>.workers.dev/api/auth/callback`
   - `https://www.calvarygalway.com/api/auth/callback`
   - `http://localhost:8787/api/auth/callback`
4. **IAM > Service accounts:** create one with no roles, then add a JSON key. It reads the recordings.
5. In Google Drive, make a folder for recordings and share it with the service account's email address as **Viewer**.
   The account can see nothing else.

Then store the settings. Each command asks for the value:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # makes a random value
npx wrangler secret put SESSION_SECRET             # paste that value
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ADMIN_EMAILS               # one@gmail.com, two@gmail.com
npx wrangler secret put DRIVE_FOLDER_ID            # last part of the folder's web address
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT < key.json
```

In Windows PowerShell the last line is `Get-Content -Raw key.json | npx wrangler secret put GOOGLE_SERVICE_ACCOUNT`.

Delete `key.json` afterwards. Never commit it. Then go to `/admin`.

**Adding or removing an editor:** run the `ADMIN_EMAILS` command again with the full list. Removal takes effect at once.

## 3. Go live

Nothing touches the Weebly site until step 4.

1. Find where calvarygalway.com is registered. If it is with Weebly, keep that account open until the move is done.
2. Add the domain to Cloudflare (Free plan). **Compare every imported DNS record with the current ones, above all MX and TXT.**
   They carry info@calvarygalway.com, and a missing one stops church email.
3. Change the nameservers. Weebly keeps serving the site because its records were copied.
4. Remove the old web records for `www` and the bare domain, uncomment `routes` in `wrangler.jsonc`, and deploy.
5. In Rules, redirect `calvarygalway.com` to `https://www.calvarygalway.com`.
6. Submit `https://www.calvarygalway.com/sitemap.xml` in Google Search Console. Cancel Weebly after a week or two.

## Contact form

Until this is done the form tells people to email instead; it never pretends to have sent.

1. In Cloudflare Email Service, add `info@calvarygalway.com` as a destination address and click the link it receives.
2. Onboard the domain for **Email Sending**. Do not turn on Email Routing: it replaces the MX records and would take over church email.
3. Uncomment `send_email` in `wrangler.jsonc` and deploy.
4. If spam arrives, create a Turnstile widget, put its site key in `src/content/site.json`, and run `npx wrangler secret put TURNSTILE_SECRET`.

## Recordings

Each week: download the stream from Facebook in HD (an MP4), name it with the date, such as `Service 2027-01-03.mp4`, and put it
in the shared Drive folder, or in any folder inside it (such as one per series). MP3 audio works too. **Facebook deletes live videos after 30 days**, so Drive holds the only lasting copy.

Then use Admin > Recordings: **Copy to website**, watch it, **Publish**.
Cloudflare copies in the background, so the page can be closed. **Remove copy** frees space; Drive keeps the original and it can be copied back.

Facebook downloads should need no conversion. For anything else, export at 720p, H.264, or convert first:

```sh
ffmpeg -i original.mov -vf scale=-2:720 -c:v libx264 -crf 24 -c:a aac -b:a 128k -movflags +faststart "Service 2027-01-03.mp4"
```

A date in the file name is picked up for you.

## Working on the code

```sh
cp .dev.vars.example .dev.vars    # fill in
npm run preview                   # full site at http://localhost:8787
```

To deploy from GitHub, connect the repo to the Worker. Build command `npm run build`, deploy command `npm run db:live && npx wrangler deploy`.

Good to know:

- Visitors see an edit within a minute. Editors see it at once.
- After a page has been edited on the site, changing its file in `src/content` no longer changes that page.
- Back up the edits with `npx wrangler d1 export calvary-galway --remote --output backup.sql`.

## Next: requests for older messages

The database already separates a recording's details from its copy (`video = 'archived'` means Drive only), and any copy can be
started with one call. A request feature needs a public list of archived messages, a request button with spam protection, a place for
editors to approve, and an optional start time for the copy.
