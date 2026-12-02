import Link from "next/link";
import { redirect } from "next/navigation";
import { ClipboardList, FlaskConical, ListChecks, Mail, Plug, PhoneCall, UserRound } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { publicEnv } from "@/lib/env";
import { whatsappMode } from "@/lib/whatsapp/client";
import { describeConnection } from "@/lib/whatsapp/status";
import { ConnectionBadge } from "@/components/settings/connection-badge";
import { WhatsAppEmbeddedSignup } from "@/components/settings/whatsapp-embedded-signup";
import { embeddedSignupConfig } from "@/lib/whatsapp/embedded-signup";
import { WhatsAppConnectionForm } from "@/components/settings/whatsapp-connection-form";
import { AppointmentNotesTemplateForm } from "@/components/settings/appointment-notes-template-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  let ctx;
  try { ctx = await requirePracticeContext(); } catch { redirect("/login"); }

  // Column list excludes the encrypted token; browser sessions have no permission to read it.
  const { data: account, error } = await ctx.supabase
    .from("whatsapp_accounts")
    .select("phone_number_id, waba_id, display_phone_number, status, last_error")
    .eq("practice_id", ctx.practiceId)
    .maybeSingle();
  if (error) throw error;

  const canManagePractice = can(ctx, "practice.manage");
  // Only read the template for someone who may edit it; everyone else never sees the card.
  let notesTemplate: string | null = null;
  if (canManagePractice) {
    const { data: settings, error: settingsError } = await ctx.supabase
      .from("practice_settings")
      .select("appointment_notes_template")
      .eq("practice_id", ctx.practiceId)
      .maybeSingle();
    if (settingsError) throw settingsError;
    notesTemplate = settings?.appointment_notes_template ?? null;
  }

  const mode = whatsappMode();
  const view = describeConnection(account, mode);
  const canEdit = can(ctx, "integrations.manage");
  const embedded = embeddedSignupConfig();
  const webhookUrl = `${publicEnv.appUrl}/api/webhooks/whatsapp`;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">Connect your practice&apos;s WhatsApp number.</p>
      </div>

      {mode === "mock" && (
        <div role="status" className="flex gap-3 rounded-xl border border-warning-foreground/20 bg-warning p-4 text-sm text-warning-foreground">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <p><strong>Test mode is on.</strong> Messages are simulated and nothing is sent to or checked with WhatsApp. Real WhatsApp needs Meta credentials and live mode.</p>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <CardTitle className="flex items-center gap-2 text-base"><PhoneCall className="size-4" /> WhatsApp connection</CardTitle>
            <ConnectionBadge label={view.label} tone={view.tone} />
          </div>
          <CardDescription>{view.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {account && (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Phone number ID</dt><dd className="font-mono">{account.phone_number_id}</dd></div>
              <div><dt className="text-muted-foreground">Display number</dt><dd>{account.display_phone_number ?? "Not available until verified"}</dd></div>
            </dl>
          )}

          {canEdit && embedded && (
            <WhatsAppEmbeddedSignup appId={embedded.appId} configId={embedded.configId} solutionId={embedded.solutionId} graphVersion={process.env.WHATSAPP_GRAPH_VERSION || "v27.0"} />
          )}

          {canEdit ? (
            embedded ? (
              <details className="rounded-lg border p-4">
                <summary className="cursor-pointer text-sm font-medium">Enter details manually instead</summary>
                <div className="mt-4">
                  <WhatsAppConnectionForm mode={mode} hasExisting={Boolean(account)} defaultPhoneNumberId={account?.phone_number_id ?? ""} defaultWabaId={account?.waba_id ?? ""} />
                </div>
              </details>
            ) : (
              <WhatsAppConnectionForm mode={mode} hasExisting={Boolean(account)} defaultPhoneNumberId={account?.phone_number_id ?? ""} defaultWabaId={account?.waba_id ?? ""} />
            )
          ) : (
            <p className="text-sm text-muted-foreground">Only the practice owner or an admin can change the WhatsApp connection.</p>
          )}
        </CardContent>
      </Card>

      <Link href="/dashboard/settings/email" className="block">
        <Card className="transition-colors hover:bg-muted/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><Mail className="size-4" /> Email</CardTitle>
            <CardDescription>Set the sender address and see where patient replies arrive.</CardDescription>
          </CardHeader>
        </Card>
      </Link>

      <Link href="/dashboard/settings/automations" className="block">
        <Card className="transition-colors hover:bg-muted/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><ListChecks className="size-4" /> Automations</CardTitle>
            <CardDescription>Create follow-up tasks automatically for unanswered messages and new enquiries.</CardDescription>
          </CardHeader>
        </Card>
      </Link>

      <Link href="/dashboard/settings/integrations" className="block">
        <Card className="transition-colors hover:bg-muted/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><Plug className="size-4" /> Other systems</CardTitle>
            <CardDescription>Bring patients in from your practice management system.</CardDescription>
          </CardHeader>
        </Card>
      </Link>

      {canManagePractice && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><ClipboardList className="size-4" /> Appointment notes template</CardTitle>
            <CardDescription>What the notes box starts with when your team books an appointment, so every appointment is written up the same way.</CardDescription>
          </CardHeader>
          <CardContent>
            <AppointmentNotesTemplateForm stored={notesTemplate} />
          </CardContent>
        </Card>
      )}

      <Link href="/dashboard/settings/practitioners" className="block">
        <Card className="transition-colors hover:bg-muted/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><UserRound className="size-4" /> Practitioners</CardTitle>
            <CardDescription>Choose whose diaries appear in the calendar and the colour of their appointments.</CardDescription>
          </CardHeader>
        </Card>
      </Link>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Webhook details for Meta</CardTitle>
          <CardDescription>Paste these into Meta → WhatsApp → Configuration.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div>
            <p className="text-muted-foreground">Callback URL</p>
            <p className="break-all font-mono">{webhookUrl}</p>
            {webhookUrl.startsWith("http://localhost") && (
              <p className="mt-1 text-xs text-muted-foreground">This is a local address. Meta needs a public HTTPS address, such as a tunnel or your deployed site.</p>
            )}
          </div>
          <div>
            <p className="text-muted-foreground">Verify token</p>
            <p>The value of <code className="rounded bg-muted px-1">WHATSAPP_VERIFY_TOKEN</code> in your server settings. It is not shown here for security.</p>
          </div>
          <div>
            <p className="text-muted-foreground">Subscribe to</p>
            <p><code className="rounded bg-muted px-1">messages</code></p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
