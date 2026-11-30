"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
  mode: "live" | "mock";
  hasExisting: boolean;
  defaultPhoneNumberId?: string;
  defaultWabaId?: string;
}

/** Connect or replace the practice's WhatsApp number. The token is sent once and never shown again. */
export function WhatsAppConnectionForm({ mode, hasExisting, defaultPhoneNumberId = "", defaultWabaId = "" }: Props) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setLoading(true);
    setErrors([]);
    const f = new FormData(form);
    const wabaId = String(f.get("wabaId") ?? "").trim();

    const res = await fetch("/api/onboarding/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phoneNumberId: f.get("phoneNumberId"),
        accessToken: f.get("accessToken"),
        ...(wabaId ? { wabaId } : {}),
      }),
    });
    const body = await res.json().catch(() => null);
    setLoading(false);

    if (res.ok) {
      form.reset();
      if (body?.data?.verified) toast.success("WhatsApp connected and verified with Meta");
      else toast.warning("Saved in test mode. Not verified with Meta.");
      router.refresh();
      return;
    }
    const details: { message: string }[] | undefined = body?.error?.details;
    setErrors(details?.length ? details.map((d) => d.message) : [body?.error?.message ?? "Something went wrong"]);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="phoneNumberId">Phone number ID</Label>
        <Input id="phoneNumberId" name="phoneNumberId" inputMode="numeric" defaultValue={defaultPhoneNumberId} placeholder="e.g. 109876543210987" required />
        <p className="text-xs text-muted-foreground">From Meta → WhatsApp → API Setup. Digits only.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="wabaId">WhatsApp Business Account ID (optional)</Label>
        <Input id="wabaId" name="wabaId" inputMode="numeric" defaultValue={defaultWabaId} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="accessToken">Access token</Label>
        <Input id="accessToken" name="accessToken" type="password" autoComplete="off" placeholder={hasExisting ? "Enter a new token to replace the saved one" : ""} required />
        <p className="text-xs text-muted-foreground">
          Stored encrypted and never shown again.{" "}
          {mode === "live"
            ? "Meta will check these details before they are saved as connected."
            : "Test mode is on, so nothing is checked with Meta."}
        </p>
      </div>
      {errors.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
          {errors.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      )}
      <Button type="submit" disabled={loading}>
        {loading ? (mode === "live" ? "Checking with Meta…" : "Saving…") : hasExisting ? "Update connection" : "Connect WhatsApp"}
      </Button>
    </form>
  );
}
