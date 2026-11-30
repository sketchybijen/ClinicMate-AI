import { notFound, redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { whatsappMode } from "@/lib/whatsapp/client";
import { SimulatorChat } from "@/components/simulator/simulator-chat";

export const metadata = { title: "WhatsApp simulator" };
export const dynamic = "force-dynamic";

export default async function SimulatorPage() {
  // The simulator exists only in mock mode, so it cannot be reached against real WhatsApp.
  if (whatsappMode() !== "mock") notFound();
  try { await requirePracticeContext({ permission: "knowledge.publish" }); } catch { redirect("/dashboard"); }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp simulator</h1>
        <p className="text-sm text-muted-foreground">Chat as a patient to see how your receptionist answers, collects appointment requests and hands over to staff.</p>
      </div>
      <SimulatorChat />
    </div>
  );
}
