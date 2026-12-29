type Content = import('./lib/content').Content;

declare namespace Cloudflare {
  interface Env {
    ASSETS: Fetcher;
    DB: D1Database;
    MEDIA: R2Bucket;
    COPY: Workflow<{ id: number }>;
    EMAIL?: SendEmail;
    CONTACT_FROM: string;
    CONTACT_TO: string;
    TURNSTILE_SECRET?: string;
    SESSION_SECRET?: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    GOOGLE_SERVICE_ACCOUNT?: string;
    ADMIN_EMAILS?: string;
    DRIVE_FOLDER_ID?: string;
  }
}

declare namespace App {
  interface Locals {
    user: { email: string; name: string } | null;
    content: Content;
    versions: Record<string, number>;
    /** edit('home')('verse') marks an element as editable. Gives nothing to visitors. */
    edit: (file: keyof Content) => (path: string) => Record<string, string>;
    /** Marks a list whose items can be added, removed and moved. */
    list: (file: keyof Content, path: string) => Record<string, string>;
  }
}
