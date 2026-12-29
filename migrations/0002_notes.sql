-- The pastor's teaching notes, shown under a recording, or on their own for a Sunday whose recording was lost.
-- A message with notes but no recording has a drive_file_id starting "notes:".
ALTER TABLE recordings ADD COLUMN notes TEXT NOT NULL DEFAULT '';
-- A short highlight video in R2, shown when there is no full recording.
ALTER TABLE recordings ADD COLUMN highlight_key TEXT;
ALTER TABLE recordings ADD COLUMN highlight_size INTEGER NOT NULL DEFAULT 0;
