import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { conflict } from "@/lib/api/errors";
import { encryptSecret } from "@/lib/security/crypto";

export interface SaveAccountInput {
  salonId: string;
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
 * Throws 409 if another salon already owns this phone number. Without this check a salon
 * could connect someone else's number and receive that salon's customers' messages.
 */
export async function assertNumberAvailable(db: SupabaseClient, salonId: string, phoneNumberId: string) {
  const { data, error } = await db.from("whatsapp_accounts").select("salon_id").eq("phone_number_id", phoneNumberId).maybeSingle();
  if (error) throw error;
  if (data && data.salon_id !== salonId) throw conflict("That WhatsApp number is already connected to another salon");
}

/** Saves (or replaces) the salon's single WhatsApp connection. Secrets are encrypted before the insert. */
export async function saveWhatsAppAccount(db: SupabaseClient, input: SaveAccountInput) {
  const { error } = await db.from("whatsapp_accounts").upsert({
    salon_id: input.salonId,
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
  }, { onConflict: "salon_id" });
  if (error) throw error;
}
