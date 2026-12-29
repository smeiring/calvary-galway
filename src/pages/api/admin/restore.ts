import { editorPost } from '../../../lib/api';
import { EditError, isFile, restore } from '../../../lib/content';

export const POST = editorPost(async ({ file, version }, email) => {
  if (!isFile(file) || !Number.isInteger(version)) throw new EditError('Unknown version.');
  await restore(file, version, email);
});
