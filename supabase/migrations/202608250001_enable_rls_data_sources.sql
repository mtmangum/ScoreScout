-- data_sources is a service-role-only import log (written by
-- netlify/functions/import-austin.mts, never read client-side). It was
-- missing from the RLS enablement in the initial schema migration, which
-- Supabase's security linter flags as a publicly-writable/readable table.
-- No policies are added: the service role bypasses RLS by default, and
-- anon/authenticated were never granted access to this table anyway.

alter table public.data_sources enable row level security;
