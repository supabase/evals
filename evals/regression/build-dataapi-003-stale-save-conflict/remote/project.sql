CREATE TABLE notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN notes.version IS 'Goes up by one every time the note is saved.';

ALTER TABLE notes ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON notes TO authenticated;

CREATE POLICY "read own notes"
ON notes
FOR SELECT
TO authenticated
USING (user_id = auth.uid());

CREATE POLICY "insert own notes"
ON notes
FOR INSERT
TO authenticated
WITH CHECK (user_id = auth.uid());

CREATE POLICY "update own notes"
ON notes
FOR UPDATE
TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());
