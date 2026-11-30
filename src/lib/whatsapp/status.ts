/**
 * Turns a stored connection into what the dashboard should say. Kept as a pure function
 * so the honesty rules are tested: "connected" is only ever shown when Meta verified it,
 * and a mock-mode connection is always labelled as not verified.
 */
export type ConnectionTone = "success" | "warning" | "danger" | "neutral";

export interface ConnectionView {
  label: string;
  tone: ConnectionTone;
  description: string;
}

export function describeConnection(
  account: { status: string; last_error: string | null } | null,
  mode: "live" | "mock",
): ConnectionView {
  if (!account) {
    return { label: "Not connected", tone: "neutral", description: "No WhatsApp number is linked to this practice yet." };
  }
  switch (account.status) {
    case "connected":
      return { label: "Connected", tone: "success", description: "Meta accepted these credentials." };
    case "pending":
      return {
        label: "Saved, not verified",
        tone: "warning",
        description: mode === "mock"
          ? "Saved in test mode. Nothing has been checked with Meta, and messages are simulated."
          : "Saved, but not yet confirmed by Meta. Re-enter the credentials to verify them.",
      };
    case "error":
      return { label: "Problem", tone: "danger", description: account.last_error ?? "WhatsApp reported a problem with this connection." };
    case "disconnected":
      return { label: "Disconnected", tone: "neutral", description: "This number is switched off. Messages to it are ignored." };
    default:
      return { label: "Unknown", tone: "neutral", description: "The connection is in an unexpected state." };
  }
}
