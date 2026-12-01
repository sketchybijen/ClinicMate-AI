"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * One-click WhatsApp connection through Meta's Embedded Signup.
 *
 * NOT verified against real Meta (needs an approved Tech Provider app). Rendered only when the
 * server reports the feature as configured.
 *
 * Two things arrive separately and in either order, so we wait for both:
 *   1. a one-time code from FB.login's callback, and
 *   2. a postMessage from Meta's pop-up with the chosen phone number id and WABA id.
 * The ids are only a hint; the server proves the code's token can reach that number.
 */
interface FacebookSdk {
  init(opts: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: { authResponse?: { code?: string } | null }) => void, opts: Record<string, unknown>): void;
}
declare global {
  interface Window { FB?: FacebookSdk; fbAsyncInit?: () => void }
}

const isMetaOrigin = (origin: string) => {
  try { const h = new URL(origin).hostname; return h === "facebook.com" || h.endsWith(".facebook.com"); } catch { return false; }
};

export function WhatsAppEmbeddedSignup({ appId, configId, graphVersion, solutionId }: { appId: string; configId: string; graphVersion: string; solutionId?: string | null }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const code = useRef<string | null>(null);
  const ids = useRef<{ phoneNumberId: string; wabaId: string } | null>(null);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reset = useCallback(() => {
    code.current = null; ids.current = null; setBusy(false);
    if (waitTimer.current) clearTimeout(waitTimer.current);
  }, []);

  const submitIfComplete = useCallback(async () => {
    if (!code.current || !ids.current) return;
    if (waitTimer.current) clearTimeout(waitTimer.current);
    const payload = { code: code.current, ...ids.current };
    code.current = null; ids.current = null;

    const res = await fetch("/api/onboarding/whatsapp/embedded", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    setBusy(false);
    if (res.ok) {
      toast.success("WhatsApp connected");
      if (body?.data?.note) toast.warning(body.data.note);
      router.refresh();
    } else {
      toast.error(body?.error?.message ?? "Could not connect WhatsApp");
    }
  }, [router]);

  // Load Meta's JavaScript SDK once.
  useEffect(() => {
    const init = () => { window.FB?.init({ appId, autoLogAppEvents: true, xfbml: true, version: graphVersion }); setReady(true); };
    if (window.FB) { init(); return; }
    window.fbAsyncInit = init;
    if (!document.getElementById("facebook-jssdk")) {
      const s = document.createElement("script");
      s.id = "facebook-jssdk"; s.async = true; s.defer = true; s.crossOrigin = "anonymous";
      s.src = "https://connect.facebook.net/en_US/sdk.js";
      document.body.appendChild(s);
    }
  }, [appId, graphVersion]);

  // Listen for the pop-up's session information.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!isMetaOrigin(event.origin)) return;
      let data: { type?: string; event?: string; data?: { phone_number_id?: string; waba_id?: string; current_step?: string; error_message?: string } };
      try { data = typeof event.data === "string" ? JSON.parse(event.data) : event.data; } catch { return; }
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;

      // v4 sends FINISH for the Cloud API flow. FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING is a
      // different product we do not support, so it is ignored rather than half-connected.
      if (data.event === "FINISH" && data.data?.phone_number_id && data.data?.waba_id) {
        ids.current = { phoneNumberId: data.data.phone_number_id, wabaId: data.data.waba_id };
        void submitIfComplete();
      } else if (data.event === "CANCEL") {
        reset();
        toast.info("Connection cancelled");
      } else if (data.event === "ERROR") {
        reset();
        toast.error(data.data?.error_message ?? "WhatsApp reported an error");
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [reset, submitIfComplete]);

  function start() {
    if (!window.FB) return;
    setBusy(true);
    code.current = null; ids.current = null;
    window.FB.login(
      (response) => {
        const c = response.authResponse?.code;
        if (!c) { reset(); return; }          // user closed the pop-up
        code.current = c;
        waitTimer.current = setTimeout(() => { reset(); toast.error("WhatsApp did not finish the connection. Please try again."); }, 15_000);
        void submitIfComplete();
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        // Embedded Signup v4 (v2 and v3 were retired on 15 October 2026). v4 takes `setup` alone:
        // `featureType` and `sessionInfoVersion` belonged to the retired versions and are not sent.
        // Meta's v4 example shows an empty `setup`; the solution id is included only when configured,
        // because partner documentation still describes it for Tech Provider solutions.
        extras: { setup: solutionId ? { solutionID: solutionId } : {} },
      },
    );
  }

  return (
    <div className="space-y-2">
      <Button onClick={start} disabled={!ready || busy} size="lg">
        {busy ? "Connecting…" : "Connect WhatsApp with Facebook"}
      </Button>
      <p className="text-xs text-muted-foreground">
        A Meta window opens where you choose your business and WhatsApp number. You don&apos;t need to copy any IDs or tokens.
      </p>
    </div>
  );
}
