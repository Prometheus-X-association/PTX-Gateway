/**
 * Upload/result credentials are stored server-side (public.resource_credentials).
 * Public config tables only carry a mask, so the gateway never sees the real
 * Authorization value. Instead it passes a reference through the existing
 * `*_authorization` fields; upload-proxy / result-proxy resolve it server-side
 * and only for the origin configured on the owning resource.
 *
 * Slot names must match the database triggers in
 * supabase/migrations/20261118150000_server_side_resource_credentials.sql.
 */
export type CredentialOwnerKind = "params" | "chains" | "configs";

export const credentialRef = (
  kind: CredentialOwnerKind,
  ownerId: string | null | undefined,
  slot: string,
  storedValue: unknown,
): string | null => {
  if (!ownerId || typeof storedValue !== "string" || !storedValue.trim()) return null;
  return `ptx-cred:${kind}:${ownerId}:${slot}`;
};

export const embeddedCredentialSlot = (
  serviceIndex: unknown,
  kind: "upload" | "result",
  resourceUrl: unknown,
): string => `embedded:${serviceIndex ?? ""}:${kind}:${resourceUrl ?? ""}`;
