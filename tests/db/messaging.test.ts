import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createTestDb, createPracticeWithOwner } from "../helpers/pg";

let db: PGlite;
let A: { userId: string; practiceId: string };
let B: { userId: string; practiceId: string };

const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);

async function ingest(practiceId: string, over: Partial<Record<string, unknown>> = {}) {
  const p = { event: "wamid.IN1", waId: "447912345678", name: "Jo", wamid: "wamid.IN1", type: "text", body: "Hi there", ts: new Date().toISOString(), ...over };
  const r = await svc(() => db.query<{ r: Record<string, unknown> }>(
    "select public.ingest_inbound_message($1,$2,$3,$4,$5,$6,$7,$8,'{}'::jsonb) as r",
    [practiceId, p.event, p.waId, p.name, p.wamid, p.type, p.body, p.ts]));
  return r.rows[0].r as { duplicate: boolean; message_id?: string; conversation_id?: string; patient_id?: string; job_id?: string };
}

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Practice A");
  B = await createPracticeWithOwner(db, "Practice B");
});
afterAll(async () => { await db.close(); });

describe("ingest_inbound_message", () => {
  it("creates customer, conversation, message and exactly one processing job", async () => {
    const r = await ingest(A.practiceId);
    expect(r.duplicate).toBe(false);
    const conv = await db.query<{ unread_count: number; last_message_preview: string; last_inbound_at: string }>(
      "select unread_count, last_message_preview, last_inbound_at from conversations where id = $1", [r.conversation_id]);
    expect(conv.rows[0]).toMatchObject({ unread_count: 1, last_message_preview: "Hi there" });
    expect(conv.rows[0].last_inbound_at).toBeTruthy();
    const jobs = await db.query("select * from jobs where dedupe_key = $1", [`inbound:${r.message_id}`]);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]).toMatchObject({ type: "process_inbound_message", status: "pending", practice_id: A.practiceId });
  });

  it("ignores a duplicate webhook delivery without double counting", async () => {
    const again = await ingest(A.practiceId);
    expect(again.duplicate).toBe(true);
    const c = await db.query<{ n: string }>("select count(*)::text as n from messages where practice_id = $1 and wa_message_id = 'wamid.IN1'", [A.practiceId]);
    expect(c.rows[0].n).toBe("1");
    const conv = await db.query<{ unread_count: number }>("select unread_count from conversations where practice_id = $1", [A.practiceId]);
    expect(conv.rows[0].unread_count).toBe(1);
    const jobs = await db.query<{ n: string }>("select count(*)::text as n from jobs where type = 'process_inbound_message' and practice_id = $1", [A.practiceId]);
    expect(jobs.rows[0].n).toBe("1");
  });

  it("reuses the customer and conversation for a second message and counts unread", async () => {
    const r2 = await ingest(A.practiceId, { event: "wamid.IN2", wamid: "wamid.IN2", body: "Do you do lashes?" });
    expect(r2.duplicate).toBe(false);
    const patients = await db.query<{ n: string }>("select count(*)::text as n from patients where practice_id = $1", [A.practiceId]);
    const convs = await db.query<{ n: string; unread: number }>("select count(*)::text as n, max(unread_count) as unread from conversations where practice_id = $1", [A.practiceId]);
    expect(patients.rows[0].n).toBe("1");
    expect(convs.rows[0]).toMatchObject({ n: "1", unread: 2 });
  });

  it("keeps the same phone number in different practices separate", async () => {
    const r = await ingest(B.practiceId, { event: "wamid.B1", wamid: "wamid.B1" });
    expect(r.duplicate).toBe(false);
    const a = await db.query<{ id: string }>("select id from patients where practice_id = $1", [A.practiceId]);
    const b = await db.query<{ id: string }>("select id from patients where practice_id = $1", [B.practiceId]);
    expect(a.rows[0].id).not.toBe(b.rows[0].id);
  });

  it("previews non-text messages and never stores a future timestamp", async () => {
    const future = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const r = await ingest(A.practiceId, { event: "wamid.IMG", wamid: "wamid.IMG", type: "image", body: "", ts: future });
    const m = await db.query<{ created_at: string }>("select created_at from messages where id = $1", [r.message_id]);
    expect(new Date(m.rows[0].created_at).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const conv = await db.query<{ last_message_preview: string }>("select last_message_preview from conversations where id = $1", [r.conversation_id]);
    expect(conv.rows[0].last_message_preview).toBe("[image]");
  });

  it("runs only for the service role", async () => {
    for (const actor of [{ kind: "anon" as const }, { kind: "user" as const, id: A.userId }]) {
      await expect(as(db, actor, () => db.query(
        "select public.ingest_inbound_message($1,'x','1','n','x','text','b',now(),'{}'::jsonb)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    }
  });
});

describe("queue_outbound_message", () => {
  let conv: string; let inbound: string;
  beforeAll(async () => {
    const r = await ingest(A.practiceId, { event: "wamid.Q1", wamid: "wamid.Q1", body: "Quote please" });
    conv = r.conversation_id!; inbound = r.message_id!;
  });
  const queue = (args: unknown[]) => svc(() => db.query<{ r: { duplicate: boolean; message_id: string; job_id?: string } }>(
    "select public.queue_outbound_message($1,$2,$3,$4,$5,$6) as r", args));

  it("queues a staff message with a send job and clears unread", async () => {
    const r = (await queue([A.practiceId, conv, "Hello from the team", "staff", null, A.userId])).rows[0].r;
    expect(r.duplicate).toBe(false);
    const m = await db.query("select direction, sender_type, status, sent_by from messages where id = $1", [r.message_id]);
    expect(m.rows[0]).toMatchObject({ direction: "outbound", sender_type: "staff", status: "queued", sent_by: A.userId });
    const j = await db.query("select type, payload from jobs where dedupe_key = $1", [`send:${r.message_id}`]);
    expect(j.rows[0]).toMatchObject({ type: "send_message" });
    const c = await db.query<{ unread_count: number }>("select unread_count from conversations where id = $1", [conv]);
    expect(c.rows[0].unread_count).toBe(0);
  });

  it("is idempotent for AI replies: a retry returns the same message, no second job", async () => {
    const first = (await queue([A.practiceId, conv, "Our gel manicure is £35", "ai", inbound, null])).rows[0].r;
    const second = (await queue([A.practiceId, conv, "Our gel manicure is £35", "ai", inbound, null])).rows[0].r;
    expect(first.duplicate).toBe(false);
    expect(second).toMatchObject({ duplicate: true, message_id: first.message_id });
    const jobs = await db.query<{ n: string }>("select count(*)::text as n from jobs where dedupe_key = $1", [`send:${first.message_id}`]);
    expect(jobs.rows[0].n).toBe("1");
  });

  it("rejects a conversation that belongs to another practice", async () => {
    await expect(queue([B.practiceId, conv, "sneaky", "staff", null, null])).rejects.toThrow(/not found for this practice/);
  });

  it("rejects empty bodies and invalid sender types", async () => {
    await expect(queue([A.practiceId, conv, "   ", "staff", null, null])).rejects.toThrow(/empty/);
    await expect(queue([A.practiceId, conv, "hi", "customer", null, null])).rejects.toThrow(/invalid sender_type/);
  });

  it("runs only for the service role", async () => {
    await expect(as(db, { kind: "user", id: A.userId }, () => db.query(
      "select public.queue_outbound_message($1,$2,'x','staff')", [A.practiceId, conv]))).rejects.toThrow(/permission denied/);
  });
});

describe("record_message_status", () => {
  let wamid: string;
  beforeAll(async () => {
    const conv = (await ingest(A.practiceId, { event: "wamid.S1", wamid: "wamid.S1" })).conversation_id!;
    const q = (await svc(() => db.query<{ r: { message_id: string } }>("select public.queue_outbound_message($1,$2,'status test','staff') as r", [A.practiceId, conv]))).rows[0].r;
    wamid = "wamid.OUT1";
    await db.query("update messages set wa_message_id = $1, status = 'sent' where id = $2", [wamid, q.message_id]);
  });
  const status = (s: string, err: string | null = null, id = wamid, practice = A.practiceId) => svc(() => db.query<{ r: { duplicate: boolean; updated: number } }>(
    "select public.record_message_status($1,$2,$3,$4,'{}'::jsonb) as r", [practice, id, s, err])).then((x) => x.rows[0].r);
  const current = async () => (await db.query<{ status: string; error: string | null }>("select status, error from messages where wa_message_id = $1", [wamid])).rows[0];

  it("moves forward sent -> delivered -> read", async () => {
    expect((await status("delivered")).updated).toBe(1);
    expect((await current()).status).toBe("delivered");
    expect((await status("read")).updated).toBe(1);
    expect((await current()).status).toBe("read");
  });

  it("never moves backwards when receipts arrive out of order", async () => {
    await status("delivered", null, wamid).catch(() => {});
    expect((await current()).status).toBe("read");
  });

  it("ignores duplicate receipts", async () => {
    expect((await status("read")).duplicate).toBe(true);
  });

  it("marks a sent message failed with the error, but not one already delivered", async () => {
    const conv = (await ingest(A.practiceId, { event: "wamid.S2", wamid: "wamid.S2" })).conversation_id!;
    const q = (await svc(() => db.query<{ r: { message_id: string } }>("select public.queue_outbound_message($1,$2,'will fail','staff') as r", [A.practiceId, conv]))).rows[0].r;
    await db.query("update messages set wa_message_id = 'wamid.OUT2', status = 'sent' where id = $1", [q.message_id]);
    await status("failed", "Re-engagement message", "wamid.OUT2");
    const m = await db.query("select status, error from messages where wa_message_id = 'wamid.OUT2'");
    expect(m.rows[0]).toMatchObject({ status: "failed", error: "Re-engagement message" });
    await status("failed", "late failure", wamid);
    expect((await current()).status).toBe("read");
  });

  it("cannot touch another practice's messages", async () => {
    const r = await status("failed", "x", wamid, B.practiceId);
    expect(r.updated).toBe(0);
    expect((await current()).status).toBe("read");
  });

  it("ignores unknown statuses", async () => {
    const r = await svc(() => db.query<{ r: { ignored?: boolean } }>("select public.record_message_status($1,$2,'deleted',null,'{}'::jsonb) as r", [A.practiceId, wamid]));
    expect(r.rows[0].r.ignored).toBe(true);
  });
});
