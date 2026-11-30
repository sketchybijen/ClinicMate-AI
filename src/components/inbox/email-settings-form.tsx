"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { EmailAccountDto } from "@/lib/inbox/dto";
import { api, errorText } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";

const DOMAIN_LABEL = { unverified: "Domain not checked", pending: "Domain check pending", verified: "Domain verified", failed: "Domain check failed" } as const;
const STATUS_LABEL = { pending: "Pending", connected: "Connected", error: "Error", disconnected: "Disconnected" } as const;

export function EmailSettingsForm({ account, canEdit }: { account: EmailAccountDto | null; canEdit: boolean }) {
  const router = useRouter();
  const [fromName, setFromName] = useState(account?.fromName ?? "");
  const [fromEmail, setFromEmail] = useState(account?.fromEmail ?? "");
  const [replyTo, setReplyTo] = useState(account?.replyTo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const res = await api("PUT", "/api/email-account", { fromName, fromEmail, replyTo: replyTo.trim() || null });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Email settings saved");
    router.refresh();
  }

  async function check() {
    setBusy(true); setError(null);
    const res = await api("POST", "/api/email-account/verify");
    setBusy(false);
    if (!res.ok) { setError(res.message); toast.error(res.message); return; }
    toast.success("Domain checked");
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {account?.mode === "mock" && (
        <div role="status" className="flex gap-3 rounded-xl border border-warning-foreground/20 bg-warning p-4 text-sm text-warning-foreground">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <p><strong>Test mode: nothing is sent.</strong> Emails are simulated and do not leave this system.</p>
        </div>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Sender details</CardTitle>
            {account && (
              <div className="flex gap-2">
                <Badge variant={account.domainStatus === "verified" ? "default" : "secondary"}>{DOMAIN_LABEL[account.domainStatus]}</Badge>
                <Badge variant={account.status === "connected" ? "default" : account.status === "error" ? "destructive" : "secondary"}>{STATUS_LABEL[account.status]}</Badge>
              </div>
            )}
          </div>
          <CardDescription>Patients see this name and address on emails from the practice.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={save} className="space-y-3">
            <Field label="From name" htmlFor="em-name"><Input id="em-name" required maxLength={120} value={fromName} disabled={!canEdit} onChange={(e) => setFromName(e.target.value)} /></Field>
            <Field label="From email" htmlFor="em-from"><Input id="em-from" type="email" required value={fromEmail} disabled={!canEdit} onChange={(e) => setFromEmail(e.target.value)} /></Field>
            <Field label="Reply-to email (optional)" htmlFor="em-reply" hint="Replies go here if it differs from the from address."><Input id="em-reply" type="email" value={replyTo} disabled={!canEdit} onChange={(e) => setReplyTo(e.target.value)} /></Field>
            <FormError message={error} />
            {canEdit ? (
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy}>Save</Button>
                {account && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={check}>Check domain</Button>}
              </div>
            ) : <p className="text-sm text-muted-foreground">Only the practice owner or a manager can change email settings.</p>}
          </form>
          {account?.lastError && <p role="alert" className="text-sm text-destructive">Last error: {account.lastError}</p>}
        </CardContent>
      </Card>

      {account && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Receiving email</CardTitle>
            <CardDescription>Forward or route mail to this address so patient replies appear in the inbox.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            {account.inboundAddress
              ? <p className="break-all font-mono">{account.inboundAddress}</p>
              : <p className="text-muted-foreground">Not available yet. Set EMAIL_INBOUND_DOMAIN in the server settings.</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
