import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getEmailAccount } from "@/lib/database/inbox";
import { emailAccountSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** GET /api/email-account — the practice's sending identity (any member). null when not set up. */
export async function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext();
    return ok(await getEmailAccount(supabase, practiceId));
  });
}

/**
 * PUT /api/email-account {fromName, fromEmail, replyTo?} — needs integrations.manage. Changing the
 * sending address resets verification (a database trigger); verification itself is POST .../verify.
 */
export async function PUT(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const a = emailAccountSchema.parse(await readJson(req));
    const { data: existing, error: readError } = await supabase.from("email_accounts").select("id").eq("practice_id", practiceId).maybeSingle();
    if (readError) throw readError;
    const fields = { from_name: a.fromName, from_email: a.fromEmail, reply_to: a.replyTo ?? null };
    const { error } = existing
      ? await supabase.from("email_accounts").update(fields).eq("practice_id", practiceId)
      : await supabase.from("email_accounts").insert({ practice_id: practiceId, ...fields });
    if (error) {
      if (error.code === "23514") throw new ApiError(422, "validation_error", "One of the values is not allowed");
      throw error;
    }
    return ok(await getEmailAccount(supabase, practiceId), existing ? 200 : 201);
  });
}
