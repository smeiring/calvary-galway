import { handle } from '@astrojs/cloudflare/handler';

export { CopyRecording } from './lib/copy-recording';
export default { fetch: handle } satisfies ExportedHandler<Cloudflare.Env>;
