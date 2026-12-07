-- Keep upload/result credentials server-side.
--
-- dataspace_params, service_chains and dataspace_configs are readable by the
-- anon role (public gateway), so any Authorization header stored in them was
-- readable by anyone holding the public anon key. Real values now live in
-- public.resource_credentials, which only service_role can read. The original
-- columns keep a mask ('********') so the admin UI can show "a credential is
-- set" and round-trip it unchanged; edge functions resolve the real value.
--
-- Write semantics for every *_authorization field (column or embedded JSON):
--   NULL / ''                    -> credential removed
--   '********' or 'ptx-cred:...' -> existing credential kept (unchanged form field)
--   anything else                -> stored as the new credential, column masked

CREATE SCHEMA IF NOT EXISTS ptx_private;
REVOKE ALL ON SCHEMA ptx_private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.resource_credentials (
  owner_table text NOT NULL CHECK (owner_table IN ('dataspace_params', 'service_chains', 'dataspace_configs')),
  owner_id uuid NOT NULL,
  slot text NOT NULL,
  organization_id uuid,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_table, owner_id, slot)
);

ALTER TABLE public.resource_credentials ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: only service_role (BYPASSRLS) may access.
REVOKE ALL ON public.resource_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.resource_credentials TO service_role;

CREATE OR REPLACE FUNCTION ptx_private.credential_mask()
RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT '********'::text $$;

CREATE OR REPLACE FUNCTION ptx_private.store_credential(
  p_table text, p_owner uuid, p_org uuid, p_slot text, p_value text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v text := NULLIF(btrim(COALESCE(p_value, '')), '');
BEGIN
  IF v IS NULL THEN
    DELETE FROM public.resource_credentials
     WHERE owner_table = p_table AND owner_id = p_owner AND slot = p_slot;
    RETURN NULL;
  END IF;

  IF v = ptx_private.credential_mask() OR v LIKE 'ptx-cred:%' THEN
    IF EXISTS (SELECT 1 FROM public.resource_credentials
                WHERE owner_table = p_table AND owner_id = p_owner AND slot = p_slot) THEN
      RETURN ptx_private.credential_mask();
    END IF;
    RETURN NULL; -- mask without a stored value (e.g. copied row): nothing to keep
  END IF;

  INSERT INTO public.resource_credentials (owner_table, owner_id, slot, organization_id, value)
  VALUES (p_table, p_owner, p_slot, p_org, v)
  ON CONFLICT (owner_table, owner_id, slot)
  DO UPDATE SET value = EXCLUDED.value, organization_id = EXCLUDED.organization_id, updated_at = now();
  RETURN ptx_private.credential_mask();
END $$;

-- Embedded resources are keyed by service_index + resource_url so reordering
-- the array in the admin UI keeps each credential attached to its resource.
CREATE OR REPLACE FUNCTION ptx_private.capture_embedded_credentials(
  p_owner uuid, p_org uuid, p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  result jsonb := '[]'::jsonb;
  item jsonb;
  kind text;
  slot_name text;
  masked text;
  kept text[] := '{}';
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    DELETE FROM public.resource_credentials
     WHERE owner_table = 'service_chains' AND owner_id = p_owner AND slot LIKE 'embedded:%';
    RETURN p_items;
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item) = 'object' THEN
      FOREACH kind IN ARRAY ARRAY['upload', 'result'] LOOP
        IF item ? (kind || '_authorization') THEN
          slot_name := 'embedded:' || COALESCE(item->>'service_index', '') || ':' || kind || ':' || COALESCE(item->>'resource_url', '');
          masked := ptx_private.store_credential('service_chains', p_owner, p_org, slot_name, item->>(kind || '_authorization'));
          item := jsonb_set(item, ARRAY[kind || '_authorization'], COALESCE(to_jsonb(masked), 'null'::jsonb));
          IF masked IS NOT NULL THEN
            kept := kept || slot_name;
          END IF;
        END IF;
      END LOOP;
    END IF;
    result := result || jsonb_build_array(item);
  END LOOP;

  DELETE FROM public.resource_credentials
   WHERE owner_table = 'service_chains' AND owner_id = p_owner
     AND slot LIKE 'embedded:%' AND NOT (slot = ANY (kept));
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION ptx_private.capture_dataspace_params_credentials()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.upload_authorization := ptx_private.store_credential('dataspace_params', NEW.id, NEW.organization_id, 'upload', NEW.upload_authorization);
  NEW.result_authorization := ptx_private.store_credential('dataspace_params', NEW.id, NEW.organization_id, 'result', NEW.result_authorization);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION ptx_private.capture_service_chains_credentials()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.result_authorization := ptx_private.store_credential('service_chains', NEW.id, NEW.organization_id, 'result', NEW.result_authorization);
  NEW.embedded_resources := ptx_private.capture_embedded_credentials(NEW.id, NEW.organization_id, NEW.embedded_resources);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION ptx_private.capture_dataspace_configs_credentials()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.fallback_result_authorization := ptx_private.store_credential('dataspace_configs', NEW.id, NEW.organization_id, 'fallback_result', NEW.fallback_result_authorization);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION ptx_private.delete_owner_credentials()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.resource_credentials WHERE owner_table = TG_TABLE_NAME AND owner_id = OLD.id;
  RETURN OLD;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ptx_private FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS capture_credentials ON public.dataspace_params;
CREATE TRIGGER capture_credentials BEFORE INSERT OR UPDATE ON public.dataspace_params
  FOR EACH ROW EXECUTE FUNCTION ptx_private.capture_dataspace_params_credentials();
DROP TRIGGER IF EXISTS capture_credentials ON public.service_chains;
CREATE TRIGGER capture_credentials BEFORE INSERT OR UPDATE ON public.service_chains
  FOR EACH ROW EXECUTE FUNCTION ptx_private.capture_service_chains_credentials();
DROP TRIGGER IF EXISTS capture_credentials ON public.dataspace_configs;
CREATE TRIGGER capture_credentials BEFORE INSERT OR UPDATE ON public.dataspace_configs
  FOR EACH ROW EXECUTE FUNCTION ptx_private.capture_dataspace_configs_credentials();

DROP TRIGGER IF EXISTS delete_credentials ON public.dataspace_params;
CREATE TRIGGER delete_credentials AFTER DELETE ON public.dataspace_params
  FOR EACH ROW EXECUTE FUNCTION ptx_private.delete_owner_credentials();
DROP TRIGGER IF EXISTS delete_credentials ON public.service_chains;
CREATE TRIGGER delete_credentials AFTER DELETE ON public.service_chains
  FOR EACH ROW EXECUTE FUNCTION ptx_private.delete_owner_credentials();
DROP TRIGGER IF EXISTS delete_credentials ON public.dataspace_configs;
CREATE TRIGGER delete_credentials AFTER DELETE ON public.dataspace_configs
  FOR EACH ROW EXECUTE FUNCTION ptx_private.delete_owner_credentials();

-- Backfill: re-writing the columns fires the triggers, which move existing
-- secrets into resource_credentials and leave the mask behind.
UPDATE public.dataspace_params
   SET upload_authorization = upload_authorization, result_authorization = result_authorization
 WHERE upload_authorization IS NOT NULL OR result_authorization IS NOT NULL;
UPDATE public.service_chains
   SET result_authorization = result_authorization, embedded_resources = embedded_resources
 WHERE result_authorization IS NOT NULL OR embedded_resources::text LIKE '%_authorization%';
UPDATE public.dataspace_configs
   SET fallback_result_authorization = fallback_result_authorization
 WHERE fallback_result_authorization IS NOT NULL;
