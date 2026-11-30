import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isSupabaseConfigured, publicEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — liveness plus a cheap database reachability check.
 * Public by design; reports only coarse status, never configuration values.
 */
export async function GET() {
  let database: "ok" | "unconfigured" | "error" = "unconfigured";
  if (isSupabaseConfigured()) {
    try {
      // Anonymous client: RLS makes this return no rows, but a non-network error means the API is up.
      const client = createClient(publicEnv.supabaseUrl, publicEnv.supabaseAnonKey, { auth: { persistSession: false } });
      const { error } = await client.from("practices").select("id").limit(1);
      // "permission denied" proves the database answered; anything else is a connectivity problem.
      database = !error || error.code === "42501" ? "ok" : "error";
    } catch {
      database = "error";
    }
  }
  const status = database === "error" ? "degraded" : "ok";
  return NextResponse.json(
    { data: { status, checks: { database }, time: new Date().toISOString() } },
    { status: database === "error" ? 503 : 200 },
  );
}
