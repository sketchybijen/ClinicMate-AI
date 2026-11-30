import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { conflict } from "@/lib/api/errors";
import { encryptSecret } from "@/lib/security/crypto";

export interface SaveAccountInput {
  practiceId: string;
  phoneNumberId: string;
  wabaId: string | null;
  displayPhoneNumber: string | null;
  accessToken: string;
  status: "connected" | "pending";
  note: string | null;
  connectedVia: "manual" | "embedded_signup";
  registrationPin?: string | null;
}

/**
 * Throws 409 if another practice already owns this phone number. Without this check a practice
 * could connect someone else's number and receive that practice's patients' messages.
 */
export async function assertNumberAvailable(db: SupabaseClient, practiceId: string, phoneNumberId: string) {
  const { data, error } = await db.from("whatsapp_accounts").select("practice_id").eq("phone_number_id", phoneNumberId).maybeSingle();
  if (error) throw error;
  if (data && data.practice_id !== practiceId) throw conflict("That WhatsApp number is already connected to another practice");
}

/** Saves (or replaces) the practice's single WhatsApp connection. Secrets are encrypted before the insert. */
export async function saveWhatsAppAccount(db: SupabaseClient, input: SaveAccountInput) {
  const { error } = await db.from("whatsapp_accounts").upsert({
    practice_id: input.practiceId,
    phone_number_id: input.phoneNumberId,
    waba_id: input.wabaId,
    display_phone_number: input.displayPhoneNumber,
    access_token_encrypted: encryptSecret(input.accessToken),
    status: input.status,
    last_error: input.note,
    // Columns added by the embedded-signup migration are written only for one-click connections,
    // so manual connections keep working on a database that has not received that migration yet.
    ...(input.connectedVia === "embedded_signup" && { connected_via: input.connectedVia }),
    ...(input.registrationPin && { registration_pin_encrypted: encryptSecret(input.registrationPin) }),
  }, { onConflict: "practice_id" });
  if (error) throw error;
}
