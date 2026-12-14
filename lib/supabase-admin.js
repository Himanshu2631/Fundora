import { createClient } from "@supabase/supabase-js";
import { createServer, getSupabaseCredentials } from "./supabase-server.js";
import {
  extractSupabaseProjectRef,
  isServiceRoleKeyCompatible,
  sanitizeEnv,
} from "./supabase-credentials.js";

/**
 * Resolves the privileged server-side service-role credential strictly from
 * SUPABASE_SERVICE_ROLE_KEY (ignoring integration-managed SUPABASE_SECRET_KEY
 * leftovers unless explicitly desired by removing stale integration vars).
 */
export function resolveServiceRoleKey(url) {
  const urlRef = extractSupabaseProjectRef(url);
  const rawServiceRole = sanitizeEnv(process.env.SUPABASE_SERVICE_ROLE_KEY || "");
  if (isServiceRoleKeyCompatible(rawServiceRole, urlRef)) {
    return rawServiceRole;
  }
  return "";
}

/**
 * Creates a privileged server-side Supabase client for trusted system routes
 * (such as Stripe webhooks) when SUPABASE_SERVICE_ROLE_KEY is configured.
 * Falls back to createServer() only when no valid service-role key is present.
 *
 * SECURITY: Never import or call this from client components.
 */
export async function createAdminClient(customCookieStore = null) {
  const { url, isPlaceholder } = getSupabaseCredentials();
  const serviceRoleKey = resolveServiceRoleKey(url);

  if (
    !isPlaceholder &&
    url &&
    serviceRoleKey &&
    !serviceRoleKey.includes("placeholder")
  ) {
    return createClient(url, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  return createServer(customCookieStore);
}
