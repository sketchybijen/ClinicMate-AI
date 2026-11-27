import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { OnboardingForm } from "@/components/settings/onboarding-form";

export const metadata = { title: "Set up your salon" };

export default async function OnboardingPage() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: membership } = await supabase
    .from("salon_members").select("salon_id").eq("user_id", user.id).limit(1).maybeSingle();
  if (membership) redirect("/dashboard");

  const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : "";
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Let&apos;s set up your salon</h1>
      <p className="mb-8 mt-1 text-sm text-muted-foreground">
        This information is what your WhatsApp receptionist uses to answer customers. You can change it any time.
      </p>
      <div className="rounded-2xl border bg-card p-6 shadow-sm">
        <OnboardingForm defaultOwnerName={fullName} />
      </div>
    </main>
  );
}
