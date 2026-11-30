import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { RULE_TYPES, listRules, ruleUpdateSchema } from "@/lib/automations/rules";

export const dynamic = "force-dynamic";

/** GET /api/automations — the three follow-up rules with their current settings (any member). */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext();
    return ok(await listRules(supabase, practiceId));
  });
}

/**
 * PUT /api/automations {ruleType, enabled, thresholdHours, priority, assignedTo} — needs automations.manage.
 * Rules only create tasks for staff; they never send messages.
 */
export function PUT(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "automations.manage" });
    const raw = (await readJson(req)) as Record<string, unknown>;
    const ruleType = RULE_TYPES.find((t) => t === raw?.ruleType);
    if (!ruleType) throw new ApiError(422, "validation_error", "Unknown rule");
    const { ruleType: _ignored, ...rest } = raw; void _ignored;
    const v = ruleUpdateSchema.parse(rest);
    const { error } = await supabase.from("automation_rules").upsert(
      { practice_id: practiceId, rule_type: ruleType, enabled: v.enabled, threshold_hours: v.thresholdHours, priority: v.priority, assigned_to: v.assignedTo },
      { onConflict: "practice_id,rule_type" },
    );
    if (error) {
      if (error.code === "23514") throw new ApiError(422, "validation_error", "That person cannot be assigned: they have no access to this practice");
      throw error;
    }
    return ok(await listRules(supabase, practiceId));
  });
}
