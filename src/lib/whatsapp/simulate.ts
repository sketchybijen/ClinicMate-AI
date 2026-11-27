/**
 * Helpers for the in-app WhatsApp SIMULATOR (see /dashboard/simulator).
 *
 * The simulator impersonates Meta by sending a correctly signed fake webhook to our own webhook
 * route, so the real receive pipeline runs end to end. To make it impossible to confuse a test with
 * a real customer, it only ever uses numbers in 07700 900xxx, the range Ofcom reserves for
 * TV and drama use: 07700 900000 to 07700 900999, i.e. 447700900000 to 447700900999 here. These are
 * never assigned to real people.
 */
export const SIM_PREFIX = "447700900";
export const DEFAULT_SIM_NUMBER = "447700900001";

export const isSimulatedNumber = (wa: string) => /^447700900\d{3}$/.test(wa);

export function buildSimulatedInbound(opts: { phoneNumberId: string; from: string; text: string; name?: string; wamid?: string; now?: Date }) {
  const ts = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "SIMULATED",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "SIMULATED", phone_number_id: opts.phoneNumberId },
          contacts: [{ profile: { name: opts.name ?? "Test Customer" }, wa_id: opts.from }],
          messages: [{ from: opts.from, id: opts.wamid ?? `wamid.SIM.${crypto.randomUUID()}`, timestamp: String(ts), type: "text", text: { body: opts.text } }],
        },
      }],
    }],
  };
}
