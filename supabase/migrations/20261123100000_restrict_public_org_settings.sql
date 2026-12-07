-- organizations.settings holds embed configuration (persistent tokens, allowed
-- origins) and must not be readable by anonymous visitors. The public gateway
-- page only needs the visualization (theme) part, served by the function below.

-- Anonymous role: table-wide SELECT replaced by column-level SELECT without `settings`.
REVOKE SELECT ON public.organizations FROM anon;
GRANT SELECT (id, name, slug, is_active, created_at, updated_at, description)
  ON public.organizations TO anon;

-- Public theme lookup for /:slug. Returns only settings.visualization.
CREATE OR REPLACE FUNCTION public.get_public_org_visualization(org_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(o.settings -> 'visualization', '{}'::jsonb)
  FROM public.organizations o
  WHERE o.slug = lower(org_slug)
    AND o.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_org_visualization(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_org_visualization(text) TO anon, authenticated;
