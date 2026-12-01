import { z } from "zod";

/**
 * Typed, validated access to environment variables.
 *
 * Public values are read directly (Next inlines NEXT_PUBLIC_* at build time).
 * Server values are read lazily through serverEnv() so importing this file in a
 * test or at build time without credentials does not throw.
 */
export const publicEnv = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
};

const serverSchema = z.object({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_GRAPH_VERSION: z.string().default("v21.0"),
  WHATSAPP_TOKEN_ENCRYPTION_KEY: z.string().optional(),
  WHATSAPP_MODE: z.enum(["live", "mock"]).default("mock"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  AI_MODE: z.enum(["live", "mock"]).default("mock"),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("ClinicMate <notifications@example.com>"),
  STORAGE_MODE: z.enum(["live", "mock"]).default("mock"),
  CRON_SECRET: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverSchema>;

/** Server-only environment. Throws a readable error naming any missing required variable. */
export function serverEnv(): ServerEnv {
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid or missing server environment variables: ${missing}`);
  }
  return parsed.data;
}

/** True when the browser-safe Supabase settings are present. */
export function isSupabaseConfigured(): boolean {
  return Boolean(publicEnv.supabaseUrl && publicEnv.supabaseAnonKey);
}
