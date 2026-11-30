import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createTestDb, createPracticeWithOwner, type TestPractice } from "../helpers/pg";

let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let staffId: string;

const asA = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: A.userId }, fn);
const asB = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: B.userId }, fn);
const asStaff = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: staffId }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const publish = (practice: string, who: typeof asA = asA) => who(() => db.query<{ r: Record<string, unknown> }>("select public.publish_knowledge($1) as r", [practice])).then((x) => x.rows[0].r);
const search = (practice: string, terms: string[]) => svc(() => db.query<{ kind: string; id: string; rank: number }>("select * from public.search_knowledge($1, $2::text[], 6)", [practice, terms])).then((x) => x.rows);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Practice A");
  B = await createPracticeWithOwner(db, "Practice B");
  staffId = await createMember(db, { practiceId: A.practiceId, managerUserId: A.userId }, "receptionist");
});
afterAll(async () => { await db.close(); });

describe("draft rows created by users", () => {
  it("start as unpublished drafts even if the client tries to say otherwise", async () => {
    await asA(() => db.query("insert into services (practice_id, name, price_cents) values ($1, 'Hygiene appointment', 4500)", [A.practiceId]));
    await asA(() => db.query("insert into faqs (practice_id, question, answer) values ($1, 'Do you take walk-ins?', 'Yes.')", [A.practiceId]));
    await asA(() => db.query("insert into knowledge_entries (practice_id, kind, title, body) values ($1, 'promotion', 'Summer offer', '10% off hygiene appointments')", [A.practiceId]));
    for (const t of ["services", "faqs", "knowledge_entries"]) {
      const r = await db.query<{ status: string; published_at: string | null }>(`select status, published_at from ${t} where practice_id = $1`, [A.practiceId]);
      expect(r.rows[0]).toMatchObject({ status: "draft", published_at: null });
    }
    // The status column is not even grantable to users.
    await expect(asA(() => db.query("insert into services (practice_id, name, status) values ($1, 'Sneaky', 'published')", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });

  it("are invisible to retrieval until published", async () => {
    expect(await search(A.practiceId, ["hygiene", "walk", "summer"])).toEqual([]);
  });

  it("server-side (service role) inserts stay published, so existing seeds and the simulator keep working", async () => {
    await svc(() => db.query("insert into services (practice_id, name, price_cents) values ($1, 'Server Added', 1000)", [A.practiceId]));
    const r = await db.query<{ status: string }>("select status from services where practice_id = $1 and name = 'Server Added'", [A.practiceId]);
    expect(r.rows[0].status).toBe("published");
    await db.query("delete from services where name = 'Server Added'");
  });
});

describe("publishing", () => {
  it("promotes every draft in one step and makes it searchable", async () => {
    const r = await publish(A.practiceId);
    expect(r).toMatchObject({ services: 1, faqs: 1, entries: 1, version: 1 });
    for (const t of ["services", "faqs", "knowledge_entries"]) {
      const row = await db.query<{ status: string; published_at: string | null }>(`select status, published_at from ${t} where practice_id = $1`, [A.practiceId]);
      expect(row.rows[0].status).toBe("published");
      expect(row.rows[0].published_at).not.toBeNull();
    }
    const kinds = (await search(A.practiceId, ["hygiene"])).map((h) => h.kind).sort();
    expect(kinds).toEqual(["entry", "service"]);
    const settings = await db.query<{ knowledge_version: number; knowledge_published_by: string }>("select knowledge_version, knowledge_published_by from practice_settings where practice_id = $1", [A.practiceId]);
    expect(settings.rows[0]).toMatchObject({ knowledge_version: 1, knowledge_published_by: A.userId });
  });

  it("keeps the live (published) value until an edit is published", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where practice_id = $1", [A.practiceId]);
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: 5500, name: "Hygiene appointment and polish" })]));
    const live = await db.query<{ price_cents: number; name: string }>("select price_cents, name from services where id = $1", [rows[0].id]);
    expect(live.rows[0]).toEqual({ price_cents: 4500, name: "Hygiene appointment" });            // AI still sees the old price
    await publish(A.practiceId);
    const after = await db.query<{ price_cents: number; name: string; draft: unknown }>("select price_cents, name, draft from services where id = $1", [rows[0].id]);
    expect(after.rows[0]).toEqual({ price_cents: 5500, name: "Hygiene appointment and polish", draft: null });
  });

  it("can set optional fields to empty/null through a draft", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where practice_id = $1", [A.practiceId]);
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: null, description: "" })]));
    await publish(A.practiceId);
    const r = await db.query("select price_cents, description from services where id = $1", [rows[0].id]);
    expect(r.rows[0]).toEqual({ price_cents: null, description: null });
  });

  it("applies business information and policies, and parking directions", async () => {
    await asA(() => db.query("update practice_settings set draft = $2::jsonb where practice_id = $1", [A.practiceId, JSON.stringify({
      business: { name: "Elm Street Dental", phone: "+442079460958", opening_hours: { mon: { open: "10:00", close: "18:00" } }, parking_directions: "Car park on Mill Lane" },
      policies: { late_arrival_policy: "15 minutes late and we may need to rebook", refund_policy: "No refunds on completed services" },
    })]));
    // Not live yet.
    expect((await db.query<{ name: string }>("select name from practices where id = $1", [A.practiceId])).rows[0].name).toBe("Practice A");
    await publish(A.practiceId);
    const s = await db.query("select p.name, l.phone, l.opening_hours from practices p join locations l on l.practice_id = p.id and l.is_primary where p.id = $1", [A.practiceId]);
    expect(s.rows[0]).toMatchObject({ name: "Elm Street Dental", phone: "+442079460958", opening_hours: { mon: { open: "10:00", close: "18:00" } } });
    const st = await db.query("select late_arrival_policy, refund_policy, parking_directions, draft from practice_settings where practice_id = $1", [A.practiceId]);
    expect(st.rows[0]).toMatchObject({ late_arrival_policy: expect.stringContaining("15 minutes"), refund_policy: expect.stringContaining("No refunds"), parking_directions: "Car park on Mill Lane", draft: null });
  });

  it("validates before publishing: a bad draft aborts the WHOLE publish and changes nothing", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where practice_id = $1", [A.practiceId]);
    await asA(() => db.query("insert into faqs (practice_id, question, answer) values ($1, 'New question?', 'New answer')", [A.practiceId]));
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: -5 })]));
    await expect(publish(A.practiceId)).rejects.toThrow(/check/i);
    const faq = await db.query<{ status: string }>("select status from faqs where question = 'New question?'");
    expect(faq.rows[0].status).toBe("draft");                // the valid FAQ was not published either
    await asA(() => db.query("update services set draft = null where id = $1", [rows[0].id]));
    await publish(A.practiceId);                                   // fixed: now it works
  });

  it("is limited to owners and admins of that practice", async () => {
    await expect(publish(A.practiceId, asStaff)).rejects.toThrow(/permission to publish/);
    await expect(publish(A.practiceId, asB)).rejects.toThrow(/permission to publish/);
    await expect(as(db, { kind: "anon" }, () => db.query("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });
});

describe("discarding", () => {
  it("removes never-published rows and clears pending edits, leaving published content alone", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where practice_id = $1", [A.practiceId]);
    await asA(() => db.query("insert into services (practice_id, name, price_cents) values ($1, 'Unpublished idea', 100)", [A.practiceId]));
    await asA(() => db.query("update services set draft = '{\"price_cents\": 999}'::jsonb where id = $1", [rows[0].id]));
    await asA(() => db.query("update practice_settings set draft = '{\"policies\": {\"refund_policy\": \"x\"}}'::jsonb where practice_id = $1", [A.practiceId]));
    const r = await asA(() => db.query<{ r: Record<string, number> }>("select public.discard_knowledge_drafts($1) as r", [A.practiceId]));
    expect(r.rows[0].r.removed_services).toBe(1);
    expect((await db.query("select 1 from services where name = 'Unpublished idea'")).rows).toHaveLength(0);
    expect((await db.query<{ draft: unknown }>("select draft from services where id = $1", [rows[0].id])).rows[0].draft).toBeNull();
    expect((await db.query<{ draft: unknown }>("select draft from practice_settings where practice_id = $1", [A.practiceId])).rows[0].draft).toBeNull();
    await expect(asStaff(() => db.query("select public.discard_knowledge_drafts($1)", [A.practiceId]))).rejects.toThrow(/permission to discard/);
  });
});

describe("tenant isolation and permissions", () => {
  it("users cannot touch live columns, status or another practice's drafts", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where practice_id = $1", [A.practiceId]);
    await expect(asA(() => db.query("update services set price_cents = 1 where id = $1", [rows[0].id]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("update services set status = 'draft' where id = $1", [rows[0].id]))).rejects.toThrow(/permission denied/);
    const other = await asB(() => db.query("update services set draft = '{}'::jsonb where id = $1", [rows[0].id]));
    expect(other.affectedRows).toBe(0);
    await expect(asB(() => db.query("insert into knowledge_entries (practice_id, title, body) values ($1, 'x', 'y')", [A.practiceId]))).rejects.toThrow(/row-level security/);
    expect((await asB(() => db.query("select 1 from knowledge_entries where practice_id = $1", [A.practiceId]))).rows).toHaveLength(0);
  });

  it("staff can read knowledge but cannot create or edit it", async () => {
    expect((await asStaff(() => db.query("select 1 from knowledge_entries where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    await expect(asStaff(() => db.query("insert into faqs (practice_id, question, answer) values ($1, 'q', 'a')", [A.practiceId]))).rejects.toThrow(/row-level security/);
  });

  it("search_knowledge only returns the requested practice's published rows", async () => {
    await svc(() => db.query("insert into services (practice_id, name, price_cents) values ($1, 'Teeth whitening', 6000)", [B.practiceId]));
    const a = await search(A.practiceId, ["hygiene"]);
    const b = await search(B.practiceId, ["whitening"]);
    const idsB = (await db.query<{ id: string }>("select id from services where practice_id = $1", [B.practiceId])).rows.map((r) => r.id);
    expect(a.some((h) => idsB.includes(h.id))).toBe(false);
    expect(b.map((h) => h.id)).toEqual(idsB);
  });
});

describe("search_knowledge retrieval quality", () => {
  beforeAll(async () => {
    await svc(async () => {
      await db.query("insert into services (practice_id, name, category, description, keywords, price_cents) values ($1,'Scale and polish','Hygiene','Maintain gum health every 6 months','clean cleaning hygienist',3500)", [B.practiceId]);
      await db.query("insert into services (practice_id, name, category, description, price_cents) values ($1,'Hygienist deep clean','Hygiene','A longer hygiene appointment for gum treatment',6500)", [B.practiceId]);
      await db.query("insert into faqs (practice_id, question, answer, keywords) values ($1,'Do you take walk-ins?','Yes, subject to availability.','drop in without appointment turn up')", [B.practiceId]);
      await db.query("insert into faqs (practice_id, question, answer) values ($1,'Is there parking nearby?','Car park on Mill Lane.')", [B.practiceId]);
    });
  });

  it("matches ANY term (the old AND semantics needed every word)", async () => {
    const hits = await search(B.practiceId, ["scale", "price", "how", "much"]);
    expect(hits.some((h) => h.kind === "service")).toBe(true);
  });

  it("finds a record from a different wording via the owner's keywords", async () => {
    const hits = await search(B.practiceId, ["drop", "appointment"]);
    expect(hits[0].kind).toBe("faq");
    const refill = await search(B.practiceId, ["cleaning"]);
    expect(refill[0].kind).toBe("service");
  });

  it("ranks the most relevant record first and returns several where several match", async () => {
    const hits = await search(B.practiceId, ["hygiene", "polish"]);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0].rank).toBeGreaterThanOrEqual(hits[hits.length - 1].rank);
  });

  it("ignores unsafe or malformed terms instead of failing", async () => {
    expect(await search(B.practiceId, ["'; drop table services; --", "a", "x".repeat(40), "&|!"])).toEqual([]);
    expect((await db.query("select count(*) from services")).rows.length).toBe(1);
  });

  it("hides expired promotions and inactive records", async () => {
    await svc(async () => {
      await db.query("insert into knowledge_entries (practice_id, title, body, expires_on) values ($1,'Old promo','half price whitening','2020-01-01')", [B.practiceId]);
      await db.query("insert into knowledge_entries (practice_id, title, body, is_active) values ($1,'Paused promo','half price brows',false)", [B.practiceId]);
    });
    expect((await search(B.practiceId, ["half"])).filter((h) => h.kind === "entry")).toEqual([]);
  });
});

describe("apply_ai_decision v2", () => {
  it("does not pause the AI when told not to (information-unavailable handovers)", async () => {
    const i = (await svc(() => db.query<{ r: { conversation_id: string; message_id: string } }>("select public.ingest_inbound_message($1,'k1','447700900555','Jo','k1','text','hi',now(),'{}'::jsonb) as r", [A.practiceId]))).rows[0].r;
    await svc(() => db.query("select public.apply_ai_decision($1,$2,$3,'I do not have that',null,null,'low_confidence','no info',null,false)", [A.practiceId, i.conversation_id, i.message_id]));
    const h = await db.query("select reason, status from handoffs where conversation_id = $1", [i.conversation_id]);
    expect(h.rows[0]).toEqual({ reason: "low_confidence", status: "open" });
    expect((await db.query<{ ai_paused: boolean }>("select ai_paused from conversations where id = $1", [i.conversation_id])).rows[0].ai_paused).toBe(false);
  });
});
