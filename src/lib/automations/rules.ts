import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Automation rules. Each rule only ever creates a follow-up TASK for staff; none sends a message.
 * These defaults mirror `automation_setting()` in migration 18 (a practice with no saved row uses them).
 */
export const RULE_TYPES = ["unanswered_enquiry", "new_lead_no_contact", "awaiting_patient_chase"] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const RULE_DEFAULTS: Record<RuleType, { thresholdHours: number; priority: "low" | "normal" | "high"; title: string; description: string }> = {
  unanswered_enquiry: { thresholdHours: 4, priority: "normal", title: "Unanswered messages", description: "A patient wrote in and nobody has replied after this many hours." },
  new_lead_no_contact: { thresholdHours: 24, priority: "normal", title: "New enquiries not followed up", description: "An enquiry is still marked new after this many hours." },
  awaiting_patient_chase: { thresholdHours: 72, priority: "low", title: "Enquiries waiting on the patient", description: "We asked the patient something and they have not replied after this many hours." },
};

export interface RuleDto {
  ruleType: RuleType;
  title: string;
  description: string;
  enabled: boolean;
  thresholdHours: number;
  priority: "low" | "normal" | "high";
  assignedTo: string | null;
  isDefault: boolean;
}

export const ruleUpdateSchema = z.object({
  enabled: z.boolean(),
  thresholdHours: z.number().int().min(1).max(1440),
  priority: z.enum(["low", "normal", "high"]),
  assignedTo: z.string().uuid().nullable(),
}).strict();

type Row = { rule_type: RuleType; enabled: boolean; threshold_hours: number; priority: "low" | "normal" | "high"; assigned_to: string | null };

export async function listRules(supabase: SupabaseClient, practiceId: string): Promise<RuleDto[]> {
  const { data, error } = await supabase.from("automation_rules")
    .select("rule_type, enabled, threshold_hours, priority, assigned_to").eq("practice_id", practiceId).overrideTypes<Row[]>();
  if (error) throw error;
  const saved = new Map((data ?? []).map((r) => [r.rule_type, r]));
  return RULE_TYPES.map((t) => {
    const d = RULE_DEFAULTS[t]; const r = saved.get(t);
    return {
      ruleType: t, title: d.title, description: d.description,
      enabled: r?.enabled ?? true, thresholdHours: r?.threshold_hours ?? d.thresholdHours,
      priority: r?.priority ?? d.priority, assignedTo: r?.assigned_to ?? null, isDefault: !r,
    };
  });
}
