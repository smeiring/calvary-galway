import { editorPost } from '../../../lib/api';
import { applyChanges, EditError } from '../../../lib/content';

export const POST = editorPost(async ({ changes, versions }, email) => {
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) throw new EditError('There is nothing to save.');
  await applyChanges(changes, versions && typeof versions === 'object' ? versions : {}, email);
});
