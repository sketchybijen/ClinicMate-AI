import { z } from "zod";
import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/security/crypto";
import { AdapterError, getAdapter, INTEGRATION_PROVIDERS } from "@/lib/integrations/adapter";
import { adapterContext, loadIntegration } from "@/lib/integrations/sync";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  credentials: z.record(z.string().min(1).max(60), z.string().min(1).max(500)),
}).strict();

/**
 * PUT /api/integrations/[provider]/credentials — save credentials and test them (integrations.manage).
 *
 * Credentials are encrypted (AES-256-GCM) before they are stored, are never returned by any route,
 * and are only decrypted inside a single adapter call. They are saved only if the test succeeds, so a
 * connection is never left marked "connected" with a key that does not work.
 */
export function PUT(req: Request, ctx: RouteContext<"/api/integrations/[provider]/credentials">) {
  return handle(async () => {
    const { practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const provider = (await ctx.params).provider;
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) throw notFound("Unknown system");
    const b = bodySchema.parse(await readJson(req));

    const admin = createSupabaseAdminClient();
    const row = await loadIntegration(admin, practiceId, provider);
    if (!row) throw notFound("Add the connection first");

    let encrypted: string;
    try {
      encrypted = encryptSecret(JSON.stringify(b.credentials));
    } catch {
      throw new ApiError(500, "not_configured", "This server cannot store credentials: the encryption key is missing");
    }

    try {
      const test = await getAdapter(provider).testConnection(adapterContext({ ...row, credentials_encrypted: encrypted }));
      if (!test.ok) throw new ApiError(422, "connection_failed", test.message);
      const { error } = await admin.rpc("set_integration_credentials", {
        p_practice_id: practiceId, p_provider: provider, p_encrypted: encrypted,
      });
      if (error) throw error;
      return ok({ connected: true, message: test.message });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof AdapterError) throw new ApiError(422, "connection_failed", err.message);
      throw err;
    }
  });
}

/** DELETE — disconnect: the credentials are removed and nothing syncs until they are entered again. */
export function DELETE(_req: Request, ctx: RouteContext<"/api/integrations/[provider]/credentials">) {
  return handle(async () => {
    const { practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const provider = (await ctx.params).provider;
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) throw notFound("Unknown system");

    const { error } = await createSupabaseAdminClient().rpc("set_integration_credentials", {
      p_practice_id: practiceId, p_provider: provider, p_encrypted: null,
    });
    if (error) {
      if (error.code === "P0002") throw notFound("Connection not found");
      throw error;
    }
    return ok({ connected: false });
  });
}
