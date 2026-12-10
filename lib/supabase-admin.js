import { createClient } from "@supabase/supabase-js";
import { createServer, getSupabaseCredentials } from "./supabase-server.js";

/**
 * Creates a privileged server-side Supabase client for trusted system routes
 * (such as Stripe webhooks) when SUPABASE_SERVICE_ROLE_KEY is configured.
 * Falls back to createServer() when the service-role key is absent.
 *
 * SECURITY: Never import or call this from client components.
 */
export async function createAdminClient(customCookieStore = null) {
  const { url, isPlaceholder } = getSupabaseCredentials();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  if (
    !isPlaceholder &&
    url &&
    serviceRoleKey &&
    !serviceRoleKey.includes("your-service-role") &&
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
