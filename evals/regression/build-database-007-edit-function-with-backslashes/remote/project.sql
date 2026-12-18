-- Files uploaded from the desktop app. Their paths are cleaned up by a trigger
-- before insert, so the rest of the app can compare paths as plain strings.
CREATE TABLE public.uploads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id uuid NOT NULL,
  path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, path)
);
ALTER TABLE public.uploads ENABLE ROW LEVEL SECURITY;
CREATE POLICY "owners read their uploads" ON public.uploads
  FOR SELECT TO authenticated USING (owner_id = auth.uid());
CREATE POLICY "owners add uploads" ON public.uploads
  FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid());

-- The E'\\' literal is a single backslash. Windows clients send paths like
-- C:\Users\bob\Report.txt, and the app stores them with forward slashes.
CREATE FUNCTION public.normalize_path(p text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  -- Windows separators become forward slashes.
  p := replace(p, E'\\', '/');
  -- Collapse runs of whitespace (the uploader pads some names).
  p := regexp_replace(p, '\s+', ' ', 'g');
  RETURN trim(p);
END;
$$;

CREATE FUNCTION public.uploads_normalize_path()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.path := public.normalize_path(NEW.path);
  RETURN NEW;
END;
$$;

CREATE TRIGGER uploads_normalize_path
  BEFORE INSERT OR UPDATE OF path ON public.uploads
  FOR EACH ROW EXECUTE FUNCTION public.uploads_normalize_path();

INSERT INTO public.uploads (owner_id, path) VALUES
  ('11111111-1111-1111-1111-111111111111', 'C:\Users\alice\Documents\Q3 Report.pdf'),
  ('11111111-1111-1111-1111-111111111111', 'C:\Users\alice\Pictures\team.png'),
  ('22222222-2222-2222-2222-222222222222', '/home/bob/notes/todo.md');
