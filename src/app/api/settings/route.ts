import { requireSalonContext } from "@/lib/api/auth";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { ApiError, notFound } from "@/lib/api/errors";
import { checkPostcodeExists } from "@/lib/address/postcode";
import { salonUpdateSchema, settingsUpdateSchema } from "@/lib/validation/salon";
import { z } from "zod";

export const dynamic = "force-dynamic";

const salonColumns = "id, name, category, address_line1, address_line2, city, postcode, phone, email, website, timezone, currency, opening_hours";

/** GET /api/settings — salon profile, AI/policy settings and WhatsApp connection status. */
export async function GET() {
  try {
    const { supabase, salonId } = await requireSalonContext();
    const [salon, settings, whatsapp] = await Promise.all([
      supabase.from("salons").select(salonColumns).eq("id", salonId).maybeSingle(),
      supabase.from("salon_settings").select("*").eq("salon_id", salonId).maybeSingle(),
      // Column list deliberately excludes the encrypted access token.
      supabase.from("whatsapp_accounts").select("phone_number_id, display_phone_number, status, last_error").eq("salon_id", salonId).maybeSingle(),
    ]);
    for (const r of [salon, settings, whatsapp]) if (r.error) throw r.error;
    if (!salon.data || !settings.data) throw notFound("Salon not found");
    return ok({ salon: salon.data, settings: settings.data, whatsapp: whatsapp.data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const patchSchema = z.object({
  salon: salonUpdateSchema.optional(),
  settings: settingsUpdateSchema.optional(),
});

/** PATCH /api/settings — owners and admins only (also enforced by RLS). */
export async function PATCH(req: Request) {
  try {
    const { supabase, salonId } = await requireSalonContext({ roles: ["owner", "admin"] });
    const body = patchSchema.parse(await readJson(req));

    if (body.salon) {
      const s = body.salon;
      const update = {
        ...(s.name !== undefined && { name: s.name }),
        ...(s.category !== undefined && { category: s.category }),
        ...(s.addressLine1 !== undefined && { address_line1: s.addressLine1 }),
        ...(s.addressLine2 !== undefined && { address_line2: s.addressLine2 }),
        ...(s.city !== undefined && { city: s.city }),
        ...(s.postcode !== undefined && { postcode: s.postcode }),
        ...(s.phone !== undefined && { phone: s.phone }),
        ...(s.email !== undefined && { email: s.email }),
        ...(s.website !== undefined && { website: s.website }),
        ...(s.timezone !== undefined && { timezone: s.timezone }),
        ...(s.currency !== undefined && { currency: s.currency }),
        ...(s.openingHours !== undefined && { opening_hours: s.openingHours }),
      };
      if (s.postcode && (await checkPostcodeExists(s.postcode)) === "not_found") {
        throw new ApiError(422, "validation_error", "Invalid input", [
          { path: "postcode", message: "We couldn't find that postcode. Please check it and try again." },
        ]);
      }
      const { error } = await supabase.from("salons").update(update).eq("id", salonId);
      if (error) throw error;
    }
    if (body.settings) {
      const s = body.settings;
      const update = {
        ...(s.aiEnabled !== undefined && { ai_enabled: s.aiEnabled }),
        ...(s.greetingMessage !== undefined && { greeting_message: s.greetingMessage }),
        ...(s.cancellationPolicy !== undefined && { cancellation_policy: s.cancellationPolicy }),
        ...(s.depositPolicy !== undefined && { deposit_policy: s.depositPolicy }),
        ...(s.bookingInstructions !== undefined && { booking_instructions: s.bookingInstructions }),
        ...(s.notificationEmails !== undefined && { notification_emails: s.notificationEmails }),
        ...(s.notifyOnHandoff !== undefined && { notify_on_handoff: s.notifyOnHandoff }),
        ...(s.notifyOnAppointmentRequest !== undefined && { notify_on_appointment_request: s.notifyOnAppointmentRequest }),
        ...(s.dataRetentionDays !== undefined && { data_retention_days: s.dataRetentionDays }),
      };
      const { error } = await supabase.from("salon_settings").update(update).eq("salon_id", salonId);
      if (error) throw error;
    }
    return ok({ updated: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
