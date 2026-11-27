"use client";
import { createBrowserClient } from "@supabase/ssr";

/** Browser Supabase client. Uses the public anon key only; RLS protects all data. */
export function createSupabaseBrowserClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
