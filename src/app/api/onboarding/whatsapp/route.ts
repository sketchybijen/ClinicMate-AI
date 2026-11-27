import { requireSalonContext } from "@/lib/api/auth";
import { ApiError, conflict } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/security/crypto";
import { WhatsAppSendError, verifyCredentials, whatsappMode } from "@/lib/whatsapp/client";
import { connectWhatsAppSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/onboarding/whatsapp — connect (or replace) the salon's WhatsApp number.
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
    const { salonId } = await requireSalonContext({ roles: ["owner", "admin"] });
    const input = connectWhatsAppSchema.parse(await readJson(req));
    const db = createSupabaseAdminClient();

    // One phone number may serve only one salon; otherwise a salon could hijack another's inbound traffic.
    const { data: existing, error: lookupError } = await db
      .from("whatsapp_accounts").select("salon_id").eq("phone_number_id", input.phoneNumberId).maybeSingle();
    if (lookupError) throw lookupError;
    if (existing && existing.salon_id !== salonId) throw conflict("That WhatsApp number is already connected to another salon");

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

    const { error } = await db.from("whatsapp_accounts").upsert({
      salon_id: salonId,
      phone_number_id: input.phoneNumberId,
      waba_id: input.wabaId ?? null,
      display_phone_number: displayPhoneNumber,
      access_token_encrypted: encryptSecret(input.accessToken),
      status,
      last_error: note,
    }, { onConflict: "salon_id" });
    if (error) throw error;

    return ok({ status, mode, displayPhoneNumber, verified: status === "connected" }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
