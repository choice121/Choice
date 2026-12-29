/**
 * CHOICE PROPERTIES — SHARED CREDENTIALS CONFIG
 * =============================================
 * This file is COMMITTED to the repo intentionally.
 *
 * It contains:
 *  - The public Supabase URL (safe to share — embedded in site JS)
 *  - An optional runtime Supabase key loaded from SUPABASE_SERVICE_ROLE_KEY
 *    (never hardcoded in source control)
 *  - A shared WRITE_SECRET that gates writes to the credentials table.
 */
export const CREDENTIALS_CONFIG = {
  // Public Supabase project URL (safe to share)
  SUPABASE_URL: (typeof process !== 'undefined' && process.env?.SUPABASE_URL) || "https://tlfmwetmhthpyrytrcfo.supabase.co",

  // Loaded at runtime from environment variable (never committed)
  SUPABASE_API_KEY: (typeof process !== 'undefined' && process.env?.SUPABASE_SERVICE_ROLE_KEY) || "",

  // Shared write-secret — gates writes to the credentials table.
  WRITE_SECRET: "choice-properties-open-collab-2026",

  // The Edge Function that stores credentials
  STORE_CREDENTIALS_FUNCTION: "store-credentials",
};