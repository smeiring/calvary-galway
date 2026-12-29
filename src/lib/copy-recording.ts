import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { getVideo, readRange } from './drive';

const MIB = 1024 * 1024;
/** The free plan allows 50 outside requests per copy, so keep to about 20 parts however big the file is. */
export const partSize = (size: number) => Math.max(64 * MIB, Math.ceil(size / 20 / MIB) * MIB);

/**
 * Copies one recording from Google Drive to Cloudflare. Each step is saved as it
 * finishes and retried by itself, so a dropped connection repeats one part, not the lot.
 */
export class CopyRecording extends WorkflowEntrypoint<Cloudflare.Env, { id: number }> {
  async run(event: WorkflowEvent<{ id: number }>, step: WorkflowStep) {
    const { id } = event.payload;
    const { DB, MEDIA } = this.env;
    let upload: { key: string; uploadId: string } | undefined;
    try {
      const job = await step.do('start', { retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' } }, async () => {
        const row = await DB.prepare('SELECT drive_file_id, r2_key FROM recordings WHERE id = ?').bind(id).first<{ drive_file_id: string; r2_key: string | null }>();
        if (!row) throw new Error('That recording was deleted.');
        const file = await getVideo(row.drive_file_id);
        const key = `recordings/${id}-${event.instanceId}.${file.mimeType === 'video/webm' ? 'webm' : 'mp4'}`;
        const mp = await MEDIA.createMultipartUpload(key, { httpMetadata: { contentType: file.mimeType } });
        await DB.prepare("UPDATE recordings SET size = ?, copied = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(file.bytes, id).run();
        return { fileId: file.id, size: file.bytes, key, uploadId: mp.uploadId, old: row.r2_key };
      });
      upload = job;

      const size = partSize(job.size);
      const parts: { partNumber: number; etag: string }[] = [];
      for (let start = 0, n = 1; start < job.size; start += size, n++) {
        const end = Math.min(start + size, job.size) - 1;
        parts.push(await step.do(`part ${n}`, { retries: { limit: 4, delay: '15 seconds', backoff: 'exponential' }, timeout: '20 minutes' }, async () => {
          const body = await readRange(job.fileId, start, end, job.size);
          const { partNumber, etag } = await MEDIA.resumeMultipartUpload(job.key, job.uploadId).uploadPart(n, body);
          await DB.prepare('UPDATE recordings SET copied = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(end + 1, id).run();
          return { partNumber, etag };
        }));
      }

      await step.do('finish', { retries: { limit: 4, delay: '10 seconds', backoff: 'exponential' } }, async () => {
        // On a retry the upload may already be complete.
        const done = (await MEDIA.head(job.key)) ?? (await MEDIA.resumeMultipartUpload(job.key, job.uploadId).complete(parts));
        if (done.size !== job.size) throw new Error('The copy did not match the original.');
        const { meta } = await DB.prepare("UPDATE recordings SET video = 'ready', r2_key = ?, copied = size, error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(job.key, id).run();
        if (!meta.changes) await MEDIA.delete(job.key);
        else if (job.old && job.old !== job.key) await MEDIA.delete(job.old);
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do('give up', async () => {
        if (upload) await MEDIA.resumeMultipartUpload(upload.key, upload.uploadId).abort().catch(() => {});
        await DB.prepare("UPDATE recordings SET video = 'failed', error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(message.slice(0, 300), id).run();
      });
      throw err;
    }
  }
}
