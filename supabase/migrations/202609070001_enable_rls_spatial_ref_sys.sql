-- spatial_ref_sys is PostGIS's coordinate-system reference catalog (~8,500 rows
-- of static SRID/projection definitions, no application or user data). It lands
-- in `public` because 202608170001_initial_schema.sql installs postgis without a
-- dedicated schema, so Supabase's security linter flags it for having no RLS.
--
-- Enabling RLS requires table ownership, which Supabase may not grant for
-- extension-owned tables. If this statement fails with "must be owner of table
-- spatial_ref_sys", drop this migration and dismiss the finding in the Advisors
-- dashboard instead -- Supabase documents this table as a safe-to-ignore case.

alter table public.spatial_ref_sys enable row level security;
