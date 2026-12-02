import { redirect } from "next/navigation";
import { Sidebar } from "@/components/dashboard/sidebar";
import { getOptionalPracticeContext } from "@/lib/api/auth";
import { ROLE_LABELS, ROLE_PERMISSIONS } from "@/lib/auth/permissions";
import { whatsappMode } from "@/lib/whatsapp/client";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, ctx } = await getOptionalPracticeContext();
  if (!user) redirect("/login");
  if (!ctx) redirect("/onboarding");

  const active = ctx.practices.find((p) => p.id === ctx.practiceId);
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar
        practiceName={active?.name ?? "Your practice"}
        practices={ctx.practices.map((p) => ({ id: p.id, name: p.name }))}
        activePracticeId={ctx.practiceId}
        roleLabel={ROLE_LABELS[ctx.role]}
        permissions={[...ROLE_PERMISSIONS[ctx.role]]}
        userEmail={user.email}
        showSimulator={whatsappMode() === "mock"}
      />
      <main className="min-w-0 flex-1 bg-background p-4 md:p-8">{children}</main>
    </div>
  );
}
