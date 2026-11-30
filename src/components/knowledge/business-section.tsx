"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { OpeningHoursEditor } from "@/components/settings/opening-hours-editor";
import type { OpeningHours } from "@/lib/validation/practice";
import { api, errorText, type KnowledgeData } from "./api";
import { Field, FormErrors, textareaClass } from "./ui";

const s = (v: unknown) => (typeof v === "string" ? v : "");

/** Business details and opening hours. Saved as a draft on the practice until published. */
export function BusinessSection({ business, canEdit, refresh }: { business: KnowledgeData["business"]; canEdit: boolean; refresh: () => void }) {
  const [hours, setHours] = useState<OpeningHours>((business.openingHours as OpeningHours) ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      business: {
        name: f.get("name"), addressLine1: f.get("addressLine1"), addressLine2: f.get("addressLine2"), city: f.get("city"), postcode: f.get("postcode"),
        phone: f.get("phone"), email: f.get("email"), website: f.get("website"), parkingDirections: f.get("parkingDirections"), openingHours: hours,
      },
    };
    setBusy(true); setError(null);
    const r = await api("PATCH", "/api/knowledge/business", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success("Saved as a draft. Publish to make it live.");
    refresh();
  }

  return (
    <Card id="business">
      <CardHeader><CardTitle>Business information</CardTitle><CardDescription>Your name, address, contact details, opening hours, parking and directions.</CardDescription></CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5">
          <fieldset disabled={!canEdit || busy} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Practice name" htmlFor="b-name"><Input id="b-name" name="name" defaultValue={s(business.name)} required /></Field>
              <Field label="Phone (UK)" htmlFor="b-phone"><Input id="b-phone" name="phone" type="tel" defaultValue={s(business.phone)} placeholder="020 7946 0958" /></Field>
              <Field label="Address line 1" htmlFor="b-a1"><Input id="b-a1" name="addressLine1" defaultValue={s(business.addressLine1)} required /></Field>
              <Field label="Address line 2" htmlFor="b-a2"><Input id="b-a2" name="addressLine2" defaultValue={s(business.addressLine2)} /></Field>
              <Field label="Town or city" htmlFor="b-city"><Input id="b-city" name="city" defaultValue={s(business.city)} required /></Field>
              <Field label="Postcode" htmlFor="b-pc"><Input id="b-pc" name="postcode" defaultValue={s(business.postcode)} required /></Field>
              <Field label="Email" htmlFor="b-email"><Input id="b-email" name="email" type="email" defaultValue={s(business.email)} /></Field>
              <Field label="Website" htmlFor="b-web"><Input id="b-web" name="website" defaultValue={s(business.website)} /></Field>
            </div>
            <Field label="Parking and directions" htmlFor="b-park" hint="For example where to park, nearest station, which door to use.">
              <textarea id="b-park" name="parkingDirections" className={textareaClass} defaultValue={s(business.parkingDirections)} maxLength={2000} />
            </Field>
            <div className="space-y-2">
              <p className="text-sm font-medium">Opening hours</p>
              <OpeningHoursEditor value={hours} onChange={setHours} />
            </div>
          </fieldset>
          <FormErrors message={error} />
          {canEdit ? <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button> : <p className="text-sm text-muted-foreground">Only the owner or an admin can edit this.</p>}
        </form>
      </CardContent>
    </Card>
  );
}
