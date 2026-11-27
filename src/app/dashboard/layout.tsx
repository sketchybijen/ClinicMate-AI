import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Sidebar } from "@/components/dashboard/sidebar";
import { whatsappMode } from "@/lib/whatsapp/client";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: membership } = await supabase
    .from("salon_members")
    .select("salon_id, salons(name)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()
    .overrideTypes<{ salon_id: string; salons: { name: string } | null }>();
  if (!membership) redirect("/onboarding");

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar salonName={membership.salons?.name ?? "Your salon"} userEmail={user.email} showSimulator={whatsappMode() === "mock"} />
      <main className="min-w-0 flex-1 bg-muted/30 p-4 md:p-8">{children}</main>
    </div>
  );
}
