import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicEnv, serverEnv } from "@/lib/env";

let cached: SupabaseClient | null = null;

/**
 * Service-role client. BYPASSES Row Level Security.
 *
 * Only use it for work the customer (not a logged-in user) triggers: the WhatsApp
 * webhook, the job worker, cron routes. Every query made with it must filter by an
 * explicit, server-derived practice_id. The `server-only` import makes the build fail
 * if this module is ever pulled into client code.
 */
export function createSupabaseAdminClient(): SupabaseClient {
  if (!cached) {
    cached = createClient(publicEnv.supabaseUrl, serverEnv().SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cached;
}
