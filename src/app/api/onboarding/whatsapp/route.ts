import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { assertNumberAvailable, saveWhatsAppAccount } from "@/lib/database/whatsapp-accounts";
import { WhatsAppSendError, verifyCredentials, whatsappMode } from "@/lib/whatsapp/client";
import { connectWhatsAppSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/onboarding/whatsapp — connect (or replace) the practice's WhatsApp number by hand.
 * (The one-click flow lives in ./embedded.)
 *
 * Live mode: the credentials are checked against Meta before saving; the connection is
 * marked "connected" only if Meta accepts them.
 * Mock mode: nothing can be verified, so the connection is saved as "pending" and the
 * response says so. It is never reported as connected without a real check.
 *
 * The access token is encrypted before it touches the database and is never returned.
 */
export async function POST(req: Request) {
  try {
    const { practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const input = connectWhatsAppSchema.parse(await readJson(req));
    const db = createSupabaseAdminClient();

    await assertNumberAvailable(db, practiceId, input.phoneNumberId);

    const mode = whatsappMode();
    let status: "connected" | "pending" = "pending";
    let displayPhoneNumber: string | null = null;
    let note: string | null = "Mock mode: credentials were not verified with Meta";

    if (mode === "live") {
      try {
        displayPhoneNumber = (await verifyCredentials(input.phoneNumberId, input.accessToken)).displayPhoneNumber;
        status = "connected";
        note = null;
      } catch (err) {
        if (err instanceof WhatsAppSendError && !err.retryable) {
          throw new ApiError(422, "whatsapp_rejected", `Meta rejected these credentials. ${err.message}`);
        }
        throw new ApiError(502, "whatsapp_unreachable", "Could not reach WhatsApp to verify the credentials. Please try again.");
      }
    }

    await saveWhatsAppAccount(db, {
      practiceId, phoneNumberId: input.phoneNumberId, wabaId: input.wabaId ?? null, displayPhoneNumber,
      accessToken: input.accessToken, status, note, connectedVia: "manual",
    });

    return ok({ status, mode, displayPhoneNumber, verified: status === "connected" }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
