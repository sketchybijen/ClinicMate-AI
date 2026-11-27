/**
 * WhatsApp's customer-service window: free-form (non-template) messages may only be sent
 * within 24 hours of the customer's most recent inbound message. Outside it, Meta rejects
 * the send (error 131047) and only an approved template can reopen the conversation.
 */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWithinServiceWindow(lastInboundAt: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) && now.getTime() - t < SERVICE_WINDOW_MS;
}

/** When the window closes, or null if the customer has never messaged. */
export function serviceWindowClosesAt(lastInboundAt: string | Date | null | undefined): Date | null {
  if (!lastInboundAt) return null;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) ? new Date(t + SERVICE_WINDOW_MS) : null;
}
