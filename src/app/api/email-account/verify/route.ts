import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getEmailAccount } from "@/lib/database/inbox";
import { domainOf, getEmailProvider } from "@/lib/email/client";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * POST /api/email-account/verify — ask the email provider whether the sending domain is verified,
 * then record the result. Needs integrations.manage. The result is written by the SERVER (the
 * status columns are not user-writable), and the practice comes from the session.
 */
export async function POST() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const account = await getEmailAccount(supabase, practiceId);
    if (!account) throw notFound("Set up your sending address first");
    const status = await getEmailProvider().domainStatus(domainOf(account.fromEmail));
    const { error } = await createSupabaseAdminClient().from("email_accounts").update({
      domain_status: status, status: status === "verified" ? "connected" : status === "failed" ? "error" : "pending",
      last_error: status === "verified" ? null : status === "failed" ? "The provider could not verify this domain" : null,
    }).eq("practice_id", practiceId);
    if (error) throw error;
    if (status !== "verified") throw new ApiError(409, "domain_not_verified", status === "pending" ? "The domain is still being verified. Add the DNS records from your email provider and try again." : "This domain is not verified with the email provider yet.");
    return ok(await getEmailAccount(supabase, practiceId));
  });
}
