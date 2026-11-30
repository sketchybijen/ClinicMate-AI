import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { assertNumberAvailable, saveWhatsAppAccount } from "@/lib/database/whatsapp-accounts";
import { EmbeddedSignupError, completeEmbeddedSignup, embeddedSignupConfig } from "@/lib/whatsapp/embedded-signup";
import { embeddedSignupSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/onboarding/whatsapp/embedded — finish Meta's one-click "Embedded Signup".
 *
 * The browser sends the one-time code and the ids of the number the user picked. The ids are
 * untrusted: completeEmbeddedSignup proves the resulting token can reach that number before
 * anything is saved. Saved as "connected" only after Meta has accepted it.
 *
 * Not verified against real Meta (needs an approved Tech Provider app). Disabled unless the
 * Meta app id, configuration id and app secret are set and WHATSAPP_MODE=live.
 */
export async function POST(req: Request) {
  try {
    const { practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const config = embeddedSignupConfig();
    if (!config) throw new ApiError(400, "embedded_signup_unavailable", "One-click connect is not set up on this server.");

    const input = embeddedSignupSchema.parse(await readJson(req));
    const db = createSupabaseAdminClient();
    await assertNumberAvailable(db, practiceId, input.phoneNumberId);

    let result;
    try {
      result = await completeEmbeddedSignup(input, config);
    } catch (err) {
      if (err instanceof EmbeddedSignupError) {
        throw err.retryable
          ? new ApiError(502, "whatsapp_unreachable", "Could not reach WhatsApp to finish connecting. Please try again.")
          : new ApiError(422, "whatsapp_rejected", `WhatsApp could not complete the connection (${err.step}). ${err.message}`);
      }
      throw err;
    }

    await saveWhatsAppAccount(db, {
      practiceId, phoneNumberId: input.phoneNumberId, wabaId: input.wabaId, displayPhoneNumber: result.displayPhoneNumber,
      accessToken: result.accessToken, registrationPin: result.registrationPin,
      status: "connected", note: result.note, connectedVia: "embedded_signup",
    });

    return ok({ status: "connected", verified: true, displayPhoneNumber: result.displayPhoneNumber, note: result.note }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
