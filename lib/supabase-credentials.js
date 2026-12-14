/**
 * Shared Edge- and Browser-safe Supabase environment credential resolver.
 * Keeps client, SSR server, and Edge proxy strictly aligned without duplicating logic.
 */

export const sanitizeEnv = (val) => {
  if (!val) return "";
  return String(val)
    .replace(/[\r\n]+/g, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
};

export const isPlaceholderKey = (key) => {
  if (!key) return true;
  const k = key.trim();
  return (
    !k ||
    k === "placeholder-anon-key" ||
    k.includes("your-anon-key") ||
    k.includes("your-publishable-key") ||
    k.includes("your-service-role") ||
    k === "your-key-here"
  );
};

export const isPlaceholderUrl = (url) => {
  if (!url) return true;
  const u = url.trim();
  return (
    !u ||
    u === "https://placeholder.supabase.co" ||
    u.includes("your-project-id") ||
    u.includes("your-project-ref") ||
    u.includes("placeholder.supabase")
  );
};

export const extractSupabaseProjectRef = (url) => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith(".supabase.co")) {
      return host.split(".")[0] || null;
    }
  } catch {
    return null;
  }
  return null;
};

export const extractJwtClaims = (token) => {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const jsonStr =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(jsonStr);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
};

export const extractJwtProjectRef = (token) => {
  const payload = extractJwtClaims(token);
  return typeof payload?.ref === "string" ? payload.ref.trim() : null;
};

export const isKeyCompatibleWithUrl = (key, urlRef) => {
  if (isPlaceholderKey(key)) return false;
  const jwtRef = extractJwtProjectRef(key);
  if (jwtRef && urlRef && jwtRef !== urlRef) {
    return false;
  }
  return true;
};

export const isServiceRoleKeyCompatible = (key, urlRef) => {
  if (!isKeyCompatibleWithUrl(key, urlRef)) return false;
  if (key.startsWith("sb_publishable_")) return false;
  const claims = extractJwtClaims(key);
  if (claims && typeof claims.role === "string" && claims.role !== "service_role") {
    return false;
  }
  return true;
};

export const getSupabaseCredentials = () => {
  const url = sanitizeEnv(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  const rawAnon = sanitizeEnv(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "");
  const rawPub = sanitizeEnv(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "");
  const urlRef = extractSupabaseProjectRef(url);

  // Prefer explicit NEXT_PUBLIC_SUPABASE_ANON_KEY first so stale Marketplace-integration
  // NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY leftovers from another project cannot shadow
  // an operator-configured anon/publishable key, while preserving .env.local setups
  // that define only NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.
  let activeKey = "";
  if (isKeyCompatibleWithUrl(rawAnon, urlRef)) {
    activeKey = rawAnon;
  } else if (isKeyCompatibleWithUrl(rawPub, urlRef)) {
    activeKey = rawPub;
  } else {
    activeKey = rawAnon || rawPub || "";
  }

  const isPlaceholder =
    isPlaceholderUrl(url) || !isKeyCompatibleWithUrl(activeKey, urlRef);

  return {
    url,
    anonKey: activeKey,
    isPlaceholder,
  };
};
