/** Payloads shaped like Meta's WhatsApp Cloud API webhooks (field layout per Meta's documentation). */
export const PHONE_NUMBER_ID = "109876543210987";

export function inboundTextPayload(opts: { wamid?: string; from?: string; body?: string; name?: string; phoneNumberId?: string; ts?: number } = {}) {
  const { wamid = "wamid.HBgLTEST1", from = "447912345678", body = "Hi, how much is a gel manicure?", name = "Jo Bloggs", phoneNumberId = PHONE_NUMBER_ID, ts = Math.floor(Date.now() / 1000) } = opts;
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "WABA_ID",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550001111", phone_number_id: phoneNumberId },
          contacts: [{ profile: { name }, wa_id: from }],
          messages: [{ from, id: wamid, timestamp: String(ts), type: "text", text: { body } }],
        },
      }],
    }],
  };
}

export function statusPayload(opts: { wamid?: string; status?: string; phoneNumberId?: string; errors?: unknown[] } = {}) {
  const { wamid = "wamid.OUT1", status = "delivered", phoneNumberId = PHONE_NUMBER_ID, errors } = opts;
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "WABA_ID",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550001111", phone_number_id: phoneNumberId },
          statuses: [{ id: wamid, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: "447912345678", ...(errors ? { errors } : {}) }],
        },
      }],
    }],
  };
}
