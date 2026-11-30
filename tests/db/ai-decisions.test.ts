import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createTestDb, createPracticeWithOwner } from "../helpers/pg";

let db: PGlite;
let A: { userId: string; practiceId: string };
let B: { userId: string; practiceId: string };
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);

let seq = 0;
/** Each call uses a fresh customer number unless one is given, so tests do not share conversations. */
async function inbound(practiceId: string, tag: string, wa = `4477009${String(++seq).padStart(5, "0")}`) {
  const r = await svc(() => db.query<{ r: { conversation_id: string; message_id: string } }>(
    "select public.ingest_inbound_message($1,$2,$3,'Jo',$2,'text','hi',now(),'{}'::jsonb) as r", [practiceId, tag, wa]));
  return r.rows[0].r;
}

const waOf = async (conv: string) =>
  (await db.query<{ wa_id: string }>("select cu.wa_id from conversations c join patients cu on cu.id = c.patient_id where c.id = $1", [conv])).rows[0].wa_id;

const apply = (practiceId: string, conv: string, inReplyTo: string, over: Partial<{ body: string; fields: unknown; reason: string | null; appt: unknown }> = {}) =>
  svc(() => db.query<{ r: Record<string, unknown> }>(
    "select public.apply_ai_decision($1,$2,$3,$4,$5,$6,$7,$8,$9) as r",
    [practiceId, conv, inReplyTo, over.body ?? "Reply", JSON.stringify({ provider: "test" }),
      over.fields === undefined ? null : JSON.stringify(over.fields), over.reason ?? null, over.reason ? "because" : null,
      over.appt === undefined ? null : JSON.stringify(over.appt)])).then((x) => x.rows[0].r);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Practice A");
  B = await createPracticeWithOwner(db, "Practice B");
});
afterAll(async () => { await db.close(); });

describe("apply_ai_decision", () => {
  it("queues the reply and stores collected fields", async () => {
    const i = await inbound(A.practiceId, "w1");
    const r = await apply(A.practiceId, i.conversation_id, i.message_id, { fields: { service_name: "Gel Manicure" } });
    expect(r.duplicate).toBe(false);
    const m = await db.query("select sender_type, status, in_reply_to, ai_meta from messages where id = $1", [r.message_id]);
    expect(m.rows[0]).toMatchObject({ sender_type: "ai", status: "queued", in_reply_to: i.message_id, ai_meta: { provider: "test" } });
    const c = await db.query("select collected_fields, ai_paused from conversations where id = $1", [i.conversation_id]);
    expect(c.rows[0]).toMatchObject({ collected_fields: { service_name: "Gel Manicure" }, ai_paused: false });
  });

  it("is idempotent: a retried turn creates no second reply, handover or request", async () => {
    const i = await inbound(A.practiceId, "w2");
    const opts = { reason: "complaint", appt: { customer_name: "Jo", service_name: "Gel", preferred_date: "2030-01-10", preferred_time: "14:00" } };
    const first = await apply(A.practiceId, i.conversation_id, i.message_id, opts);
    const second = await apply(A.practiceId, i.conversation_id, i.message_id, opts);
    expect(first.duplicate).toBe(false);
    expect(second).toMatchObject({ duplicate: true, message_id: first.message_id });
    for (const [table, expected] of [["handoffs", 1], ["appointment_requests", 1]] as const) {
      const n = await db.query<{ n: string }>(`select count(*)::text as n from ${table} where conversation_id = $1`, [i.conversation_id]);
      expect(Number(n.rows[0].n)).toBe(expected);
    }
  });

  it("opens a handover and pauses the AI", async () => {
    const i = await inbound(A.practiceId, "w3");
    const r = await apply(A.practiceId, i.conversation_id, i.message_id, { reason: "clinical_concern" });
    expect(r.handoff_id).toBeTruthy();
    const h = await db.query("select reason, status, details from handoffs where id = $1", [r.handoff_id]);
    expect(h.rows[0]).toMatchObject({ reason: "clinical_concern", status: "open", details: "because" });
    const c = await db.query("select ai_paused, ai_paused_reason from conversations where id = $1", [i.conversation_id]);
    expect(c.rows[0]).toMatchObject({ ai_paused: true, ai_paused_reason: "clinical_concern" });
  });

  it("does not open a second handover while one is open", async () => {
    const i = await inbound(A.practiceId, "w4");
    await apply(A.practiceId, i.conversation_id, i.message_id, { reason: "human_request" });
    const i2 = await inbound(A.practiceId, "w4b", await waOf(i.conversation_id));
    const r2 = await apply(A.practiceId, i2.conversation_id, i2.message_id, { reason: "complaint" });
    expect(r2.handoff_id).toBeNull();
    const n = await db.query<{ n: string }>("select count(*)::text as n from handoffs where conversation_id = $1 and status = 'open'", [i.conversation_id]);
    expect(n.rows[0].n).toBe("1");
  });

  it("creates a PENDING appointment request with the customer's WhatsApp number and clears the draft", async () => {
    const i = await inbound(B.practiceId, "w5");
    const svcRow = await db.query<{ id: string }>("insert into services (practice_id, name, price_cents) values ($1,'Gel Manicure',3500) returning id", [B.practiceId]);
    await apply(B.practiceId, i.conversation_id, i.message_id, { fields: { service_name: "Gel Manicure" } });
    const i2 = await inbound(B.practiceId, "w5b", await waOf(i.conversation_id));
    const r = await apply(B.practiceId, i2.conversation_id, i2.message_id, {
      fields: {}, appt: { customer_name: "Jo Bloggs", service_id: svcRow.rows[0].id, service_name: "Gel Manicure", preferred_date: "2030-02-01", preferred_time: "after 5pm", notes: "First visit" },
    });
    const a = await db.query("select * from appointment_requests where id = $1", [r.appointment_id]);
    expect(a.rows[0]).toMatchObject({
      status: "PENDING", customer_name: "Jo Bloggs", whatsapp_number: expect.stringMatching(/^4477009\d{5}$/), service_name: "Gel Manicure",
      service_id: svcRow.rows[0].id, preferred_time: "after 5pm", notes: "First visit", practice_id: B.practiceId,
    });
    const c = await db.query<{ collected_fields: unknown }>("select collected_fields from conversations where id = $1", [i.conversation_id]);
    // The draft is cleared for any later request, but the customer's name is kept so they are not asked again.
    expect(c.rows[0].collected_fields).toEqual({ customer_name: "Jo Bloggs" });
    const cu = await db.query<{ name: string }>("select name from patients where practice_id = $1", [B.practiceId]);
    expect(cu.rows[0].name).toBe("Jo"); // existing profile name is kept, not overwritten
  });

  it("ignores a service id that belongs to another practice", async () => {
    const other = await db.query<{ id: string }>("select id from services where practice_id = $1 limit 1", [B.practiceId]);
    const i = await inbound(A.practiceId, "w6");
    const r = await apply(A.practiceId, i.conversation_id, i.message_id, {
      appt: { customer_name: "Jo", service_id: other.rows[0].id, service_name: "Gel Manicure", preferred_date: "2030-03-01", preferred_time: "10:00" },
    });
    const a = await db.query<{ service_id: string | null }>("select service_id from appointment_requests where id = $1", [r.appointment_id]);
    expect(a.rows[0].service_id).toBeNull();
  });

  it("rejects a conversation from another practice", async () => {
    const i = await inbound(A.practiceId, "w7");
    await expect(apply(B.practiceId, i.conversation_id, i.message_id)).rejects.toThrow(/not found for this practice/);
  });

  it("runs only for the service role", async () => {
    const i = await inbound(A.practiceId, "w8");
    await expect(as(db, { kind: "user", id: A.userId }, () => db.query(
      "select public.apply_ai_decision($1,$2,$3,'x',null,null,null,null,null)", [A.practiceId, i.conversation_id, i.message_id]))).rejects.toThrow(/permission denied/);
  });

  it("rejects invalid appointment data at the database (statuses, dates)", async () => {
    const i = await inbound(A.practiceId, "w9");
    await expect(apply(A.practiceId, i.conversation_id, i.message_id, {
      appt: { customer_name: "Jo", service_name: "Gel", preferred_date: "not-a-date", preferred_time: "10:00" } })).rejects.toThrow();
  });
});
