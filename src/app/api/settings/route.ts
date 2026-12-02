import { requirePracticeContext } from "@/lib/api/auth";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { notFound } from "@/lib/api/errors";
import { practiceUpdateSchema, settingsUpdateSchema } from "@/lib/validation/practice";
import { z } from "zod";

export const dynamic = "force-dynamic";

const practiceColumns = "id, organisation_id, name, timezone, currency";

/** GET /api/settings — non-knowledge settings and WhatsApp connection status. Business information and policies: see /api/knowledge. */
export async function GET() {
  try {
    const { supabase, practiceId } = await requirePracticeContext();
    const [practice, settings, whatsapp] = await Promise.all([
      supabase.from("practices").select(practiceColumns).eq("id", practiceId).maybeSingle(),
      supabase.from("practice_settings").select("*").eq("practice_id", practiceId).maybeSingle(),
      // Column list deliberately excludes the encrypted access token.
      supabase.from("whatsapp_accounts").select("phone_number_id, display_phone_number, status, last_error").eq("practice_id", practiceId).maybeSingle(),
    ]);
    for (const r of [practice, settings, whatsapp]) if (r.error) throw r.error;
    if (!practice.data || !settings.data) throw notFound("Practice not found");
    return ok({ practice: practice.data, settings: settings.data, whatsapp: whatsapp.data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const patchSchema = z.object({
  practice: practiceUpdateSchema.optional(),
  settings: settingsUpdateSchema.optional(),
});

/** PATCH /api/settings — needs practice.manage (also enforced by RLS). Knowledge fields are not accepted here. */
export async function PATCH(req: Request) {
  try {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "practice.manage" });
    const body = patchSchema.parse(await readJson(req));

    if (body.practice) {
      const s = body.practice;
      const update = {
        ...(s.timezone !== undefined && { timezone: s.timezone }),
        ...(s.currency !== undefined && { currency: s.currency }),
      };
      const { error } = await supabase.from("practices").update(update).eq("id", practiceId);
      if (error) throw error;
    }
    if (body.settings) {
      const s = body.settings;
      const update = {
        ...(s.aiEnabled !== undefined && { ai_enabled: s.aiEnabled }),
        ...(s.notificationEmails !== undefined && { notification_emails: s.notificationEmails }),
        ...(s.notifyOnHandoff !== undefined && { notify_on_handoff: s.notifyOnHandoff }),
        ...(s.notifyOnAppointmentRequest !== undefined && { notify_on_appointment_request: s.notifyOnAppointmentRequest }),
        ...(s.dataRetentionDays !== undefined && { data_retention_days: s.dataRetentionDays }),
        ...(s.appointmentNotesTemplate !== undefined && { appointment_notes_template: s.appointmentNotesTemplate }),
      };
      const { error } = await supabase.from("practice_settings").update(update).eq("practice_id", practiceId);
      if (error) throw error;
    }
    return ok({ updated: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
