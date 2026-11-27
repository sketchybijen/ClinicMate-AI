"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OpeningHoursEditor } from "./opening-hours-editor";
import type { OpeningHours } from "@/lib/validation/salon";

const CATEGORIES = [
  { value: "nails", label: "Nail salon" },
  { value: "lashes_brows", label: "Lash & brow studio" },
  { value: "hair", label: "Hair salon" },
  { value: "beauty", label: "Beauty salon" },
  { value: "other", label: "Other" },
];

const DEFAULT_HOURS: OpeningHours = {
  mon: { open: "09:00", close: "17:30" }, tue: { open: "09:00", close: "17:30" },
  wed: { open: "09:00", close: "17:30" }, thu: { open: "09:00", close: "17:30" },
  fri: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" },
  sun: { closed: true },
};

export function OnboardingForm({ defaultOwnerName }: { defaultOwnerName: string }) {
  const router = useRouter();
  const [hours, setHours] = useState<OpeningHours>(DEFAULT_HOURS);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setErrors([]);
    const f = new FormData(e.currentTarget);
    const res = await fetch("/api/onboarding/salon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: f.get("name"),
        category: f.get("category"),
        addressLine1: f.get("addressLine1"),
        addressLine2: f.get("addressLine2"),
        city: f.get("city"),
        postcode: f.get("postcode"),
        phone: f.get("phone"),
        ownerName: f.get("ownerName"),
        openingHours: hours,
      }),
    });
    if (res.ok) {
      toast.success("Your salon is set up");
      router.push("/dashboard");
      router.refresh();
      return;
    }
    const body = await res.json().catch(() => null);
    const details: { message: string }[] | undefined = body?.error?.details;
    setErrors(details?.length ? details.map((d) => d.message) : [body?.error?.message ?? "Something went wrong"]);
    setLoading(false);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      <section className="space-y-4">
        <h2 className="font-semibold">About you</h2>
        <div className="space-y-2">
          <Label htmlFor="ownerName">Your name</Label>
          <Input id="ownerName" name="ownerName" defaultValue={defaultOwnerName} required />
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-semibold">Your salon</h2>
        <div className="space-y-2">
          <Label htmlFor="name">Salon name</Label>
          <Input id="name" name="name" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="category">Business category</Label>
          <select
            id="category" name="category" defaultValue="beauty"
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="addressLine1">Address line 1</Label>
          <Input id="addressLine1" name="addressLine1" autoComplete="address-line1" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="addressLine2">Address line 2 (optional)</Label>
          <Input id="addressLine2" name="addressLine2" autoComplete="address-line2" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="city">Town or city</Label>
            <Input id="city" name="city" autoComplete="address-level2" required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="postcode">Postcode</Label>
            <Input id="postcode" name="postcode" autoComplete="postal-code" placeholder="SW1A 1AA" required />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="phone">Contact phone (UK)</Label>
          <Input id="phone" name="phone" type="tel" autoComplete="tel" placeholder="020 7946 0958 or 07912 345678" />
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-semibold">Opening hours</h2>
        <OpeningHoursEditor value={hours} onChange={setHours} />
      </section>

      <section className="rounded-xl border bg-muted/40 p-4">
        <h2 className="font-semibold">WhatsApp connection</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Not connected yet. You&apos;ll connect your WhatsApp Business number from Settings once your salon details are saved.
        </p>
      </section>

      {errors.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
          {errors.map((m, i) => <li key={i}>{m}</li>)}
        </ul>
      )}
      <Button type="submit" size="lg" disabled={loading}>{loading ? "Saving…" : "Finish setup"}</Button>
    </form>
  );
}
