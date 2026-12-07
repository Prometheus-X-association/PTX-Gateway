import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Upload/result credentials never reach the browser. The database stores them
// in public.resource_credentials (service_role only) and the public tables only
// carry a mask. The gateway sends a reference instead of the header value:
//   ptx-cred:<params|chains|configs>:<owner uuid>:<slot>
// and the proxy resolves it here.

export const CREDENTIAL_REF_PREFIX = "ptx-cred:";
export const CREDENTIAL_MASK = "********";

const OWNER_TABLES = {
  params: "dataspace_params",
  chains: "service_chains",
  configs: "dataspace_configs",
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLOT_RE = /^(upload|result|fallback_result|embedded:\d*:(upload|result):.+)$/;

export class CredentialError extends Error {}

export const isCredentialRef = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.trim().startsWith(CREDENTIAL_REF_PREFIX);

export const isCredentialMask = (value: string | null | undefined): boolean =>
  typeof value === "string" && value.trim() === CREDENTIAL_MASK;

const parseCredentialRef = (ref: string) => {
  const [kind, ownerId, ...slotParts] = ref.trim().slice(CREDENTIAL_REF_PREFIX.length).split(":");
  const slot = slotParts.join(":");
  const table = OWNER_TABLES[kind as keyof typeof OWNER_TABLES];
  if (!table || !UUID_RE.test(ownerId || "") || !SLOT_RE.test(slot)) {
    throw new CredentialError("Invalid credential reference");
  }
  return { table, ownerId, slot };
};

const collectOrigins = (value: unknown, origins: Set<string>, depth = 0) => {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (/^https?:\/\//i.test(value.trim())) {
      try {
        origins.add(new URL(value.trim()).origin);
      } catch {
        // not a URL
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectOrigins(item, origins, depth + 1));
    return;
  }
  if (typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach((item) => collectOrigins(item, origins, depth + 1));
  }
};

/**
 * Resolve a credential reference to the stored Authorization value.
 * The credential is only released for targets whose origin is configured on
 * the owning resource/chain/config (or the organization's PDC config, since
 * result credentials may apply to the fallback result URL), so a caller cannot
 * redirect it to a host of their choosing.
 */
export const resolveCredentialRef = async (ref: string, targetUrl: string): Promise<string> => {
  const { table, ownerId, slot } = parseCredentialRef(ref);

  let targetOrigin: string;
  try {
    targetOrigin = new URL(targetUrl).origin;
  } catch {
    throw new CredentialError("Invalid target URL");
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) throw new Error("Credential store is not configured");
  const client = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const [ownerResult, credentialResult] = await Promise.all([
    client.from(table).select("*").eq("id", ownerId).maybeSingle(),
    client.from("resource_credentials").select("value")
      .eq("owner_table", table).eq("owner_id", ownerId).eq("slot", slot).maybeSingle(),
  ]);
  if (ownerResult.error || credentialResult.error) throw new Error("Credential lookup failed");
  const owner = ownerResult.data as Record<string, unknown> | null;
  const value = (credentialResult.data as { value?: string } | null)?.value;
  if (!owner || !value) throw new CredentialError("Credential not found");

  const origins = new Set<string>();
  collectOrigins(owner, origins);
  let configsQuery = client.from("dataspace_configs").select("pdc_url, fallback_result_url");
  configsQuery = typeof owner.organization_id === "string"
    ? configsQuery.eq("organization_id", owner.organization_id)
    : configsQuery.is("organization_id", null);
  const { data: configs } = await configsQuery;
  collectOrigins(configs, origins);

  if (!origins.has(targetOrigin)) {
    throw new CredentialError("Target URL is not allowed for this credential");
  }
  return value;
};

/**
 * Turn whatever the browser sent as an Authorization value into the header to
 * forward: references are resolved server-side, masks are dropped, and any
 * other value (typed by the user themselves) is passed through unchanged.
 */
export const resolveForwardAuthorization = async (
  supplied: string | null,
  targetUrl: string,
): Promise<string | null> => {
  if (!supplied || !supplied.trim() || isCredentialMask(supplied)) return null;
  if (isCredentialRef(supplied)) return await resolveCredentialRef(supplied, targetUrl);
  return supplied;
};

const isPrivateIPv4 = (host: string) => {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
};

/**
 * Basic SSRF guard for the proxies: refuse loopback, link-local/private IP
 * literals and single-label hosts (e.g. docker service names like supabase-db).
 */
export const assertPublicTarget = (targetUrl: string) => {
  const host = new URL(targetUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") ||
    (!host.includes(".") && !host.includes(":")) || isPrivateIPv4(host) ||
    (host.includes(":") && (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host.startsWith("::ffff:")))
  ) {
    throw new CredentialError("Target host is not allowed");
  }
};

/** Fill the real credential values back into rows (admin backup export only). */
export const hydrateCredentials = async (
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  table: "dataspace_params" | "service_chains" | "dataspace_configs",
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> => {
  const ids = rows.map((row) => row.id).filter((id): id is string => typeof id === "string");
  if (ids.length === 0) return rows;
  const { data, error } = await adminClient.from("resource_credentials")
    .select("owner_id, slot, value").eq("owner_table", table).in("owner_id", ids);
  if (error) throw new Error("Failed to read stored credentials");
  const byOwner = new Map<string, Map<string, string>>();
  for (const c of (data ?? []) as Array<{ owner_id: string; slot: string; value: string }>) {
    if (!byOwner.has(c.owner_id)) byOwner.set(c.owner_id, new Map());
    byOwner.get(c.owner_id)!.set(c.slot, c.value);
  }
  const columnSlots: Record<string, string> = {
    upload_authorization: "upload",
    result_authorization: "result",
    fallback_result_authorization: "fallback_result",
  };
  return rows.map((row) => {
    const slots = byOwner.get(String(row.id)) ?? new Map<string, string>();
    const next: Record<string, unknown> = { ...row };
    for (const [column, slot] of Object.entries(columnSlots)) {
      if (column in next) next[column] = slots.get(slot) ?? null;
    }
    if (Array.isArray(next.embedded_resources)) {
      next.embedded_resources = next.embedded_resources.map((item) => {
        if (typeof item !== "object" || item === null) return item;
        const resource = { ...(item as Record<string, unknown>) };
        for (const kind of ["upload", "result"]) {
          const key = `${kind}_authorization`;
          if (key in resource) {
            const slot = `embedded:${resource.service_index ?? ""}:${kind}:${resource.resource_url ?? ""}`;
            resource[key] = slots.get(slot) ?? null;
          }
        }
        return resource;
      });
    }
    return next;
  });
};
