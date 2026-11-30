import { redirect } from "next/navigation";
import { getOptionalPracticeContext } from "@/lib/api/auth";
import { OnboardingForm } from "@/components/settings/onboarding-form";

export const metadata = { title: "Set up your practice" };

export default async function OnboardingPage() {
  const { user, ctx } = await getOptionalPracticeContext();
  if (!user) redirect("/login");
  if (ctx) redirect("/dashboard");

  const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : "";
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Let&apos;s set up your practice</h1>
      <p className="mb-8 mt-1 text-sm text-muted-foreground">
        This information is what your receptionist assistant uses to answer patients&apos; administrative questions. You can change it any time.
      </p>
      <div className="rounded-2xl border bg-card p-6 shadow-sm">
        <OnboardingForm defaultOwnerName={fullName} />
      </div>
    </main>
  );
}
