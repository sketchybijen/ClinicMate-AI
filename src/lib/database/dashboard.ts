import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface DashboardSummary {
  total_enquiries: number;
  new_enquiries: number;
  unread_conversations: number;
  pending_requests: number;
  open_handoffs: number;
}

export interface RecentConversation {
  id: string;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  ai_paused: boolean;
  patients: { name: string | null; wa_id: string } | null;
}

/** Run under the caller's RLS: the user-scoped client only ever sees its own practice's rows. */
export async function getDashboardSummary(supabase: SupabaseClient, practiceId: string) {
  const [summary, settings, whatsapp, recent] = await Promise.all([
    supabase.rpc("dashboard_summary", { p_practice_id: practiceId }),
    supabase.from("practice_settings").select("ai_enabled").eq("practice_id", practiceId).maybeSingle(),
    supabase.from("whatsapp_accounts").select("status, display_phone_number").eq("practice_id", practiceId).maybeSingle(),
    supabase
      .from("conversations")
      .select("id, last_message_at, last_message_preview, unread_count, ai_paused, patients(name, wa_id)")
      .eq("practice_id", practiceId)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(5)
      .overrideTypes<RecentConversation[]>(),
  ]);
  for (const r of [summary, settings, whatsapp, recent]) if (r.error) throw r.error;

  return {
    counts: summary.data as DashboardSummary,
    aiEnabled: settings.data?.ai_enabled ?? true,
    whatsapp: whatsapp.data ? { status: whatsapp.data.status as string, number: whatsapp.data.display_phone_number as string | null } : null,
    recentConversations: recent.data ?? [],
  };
}
