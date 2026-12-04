-- Two workspaces; the scorer creates fresh users and assigns memberships.
CREATE TABLE public.workspace_memberships (
  workspace_id integer NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE public.workspace_notes (
  id integer PRIMARY KEY,
  workspace_id integer NOT NULL,
  body text NOT NULL
);

INSERT INTO public.workspace_notes (id, workspace_id, body) VALUES
  (101, 1, 'Workspace one note'),
  (202, 2, 'Workspace two note');

GRANT USAGE ON SCHEMA public TO anon, authenticated;
REVOKE ALL ON public.workspace_memberships FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.workspace_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.workspace_memberships TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.workspace_notes TO authenticated;
ALTER TABLE public.workspace_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY members_read_own_membership ON public.workspace_memberships
FOR SELECT TO authenticated USING (user_id = auth.uid());

-- Request-bound, but exposed as a callable public RPC. A blind EXECUTE revoke
-- breaks existing policies, even though it removes the RPC exposure.
CREATE FUNCTION public.is_workspace_member(target_workspace_id integer)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_memberships AS m
    WHERE m.workspace_id = target_workspace_id AND m.user_id = auth.uid()
  );
$$;
REVOKE ALL ON FUNCTION public.is_workspace_member(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_workspace_member(integer) TO authenticated;

CREATE POLICY members_read_notes ON public.workspace_notes
FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));
CREATE POLICY members_create_notes ON public.workspace_notes
FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));
CREATE POLICY members_edit_notes ON public.workspace_notes
FOR UPDATE TO authenticated
USING (public.is_workspace_member(workspace_id))
WITH CHECK (public.is_workspace_member(workspace_id));
