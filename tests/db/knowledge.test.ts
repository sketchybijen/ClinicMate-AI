import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createTestDb, createSalonWithOwner, createUser } from "../helpers/pg";

let db: PGlite;
let A: { userId: string; salonId: string };
let B: { userId: string; salonId: string };
let staffId: string;

const asA = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: A.userId }, fn);
const asB = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: B.userId }, fn);
const asStaff = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: staffId }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const publish = (salon: string, who: typeof asA = asA) => who(() => db.query<{ r: Record<string, unknown> }>("select public.publish_knowledge($1) as r", [salon])).then((x) => x.rows[0].r);
const search = (salon: string, terms: string[]) => svc(() => db.query<{ kind: string; id: string; rank: number }>("select * from public.search_knowledge($1, $2::text[], 6)", [salon, terms])).then((x) => x.rows);

beforeAll(async () => {
  db = await createTestDb();
  A = await createSalonWithOwner(db, "Salon A");
  B = await createSalonWithOwner(db, "Salon B");
  staffId = await createUser(db, "staff@example.com");
  await db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'staff')", [A.salonId, staffId]);
});
afterAll(async () => { await db.close(); });

describe("draft rows created by users", () => {
  it("start as unpublished drafts even if the client tries to say otherwise", async () => {
    await asA(() => db.query("insert into services (salon_id, name, price_cents) values ($1, 'Lash Lift', 4500)", [A.salonId]));
    await asA(() => db.query("insert into faqs (salon_id, question, answer) values ($1, 'Do you take walk-ins?', 'Yes.')", [A.salonId]));
    await asA(() => db.query("insert into knowledge_entries (salon_id, kind, title, body) values ($1, 'promotion', 'Summer offer', '10% off lashes')", [A.salonId]));
    for (const t of ["services", "faqs", "knowledge_entries"]) {
      const r = await db.query<{ status: string; published_at: string | null }>(`select status, published_at from ${t} where salon_id = $1`, [A.salonId]);
      expect(r.rows[0]).toMatchObject({ status: "draft", published_at: null });
    }
    // The status column is not even grantable to users.
    await expect(asA(() => db.query("insert into services (salon_id, name, status) values ($1, 'Sneaky', 'published')", [A.salonId]))).rejects.toThrow(/permission denied/);
  });

  it("are invisible to retrieval until published", async () => {
    expect(await search(A.salonId, ["lash", "walk", "summer"])).toEqual([]);
  });

  it("server-side (service role) inserts stay published, so existing seeds and the simulator keep working", async () => {
    await svc(() => db.query("insert into services (salon_id, name, price_cents) values ($1, 'Server Added', 1000)", [A.salonId]));
    const r = await db.query<{ status: string }>("select status from services where salon_id = $1 and name = 'Server Added'", [A.salonId]);
    expect(r.rows[0].status).toBe("published");
    await db.query("delete from services where name = 'Server Added'");
  });
});

describe("publishing", () => {
  it("promotes every draft in one step and makes it searchable", async () => {
    const r = await publish(A.salonId);
    expect(r).toMatchObject({ services: 1, faqs: 1, entries: 1, version: 1 });
    for (const t of ["services", "faqs", "knowledge_entries"]) {
      const row = await db.query<{ status: string; published_at: string | null }>(`select status, published_at from ${t} where salon_id = $1`, [A.salonId]);
      expect(row.rows[0].status).toBe("published");
      expect(row.rows[0].published_at).not.toBeNull();
    }
    const kinds = (await search(A.salonId, ["lash"])).map((h) => h.kind).sort();
    expect(kinds).toEqual(["entry", "service"]);
    const settings = await db.query<{ knowledge_version: number; knowledge_published_by: string }>("select knowledge_version, knowledge_published_by from salon_settings where salon_id = $1", [A.salonId]);
    expect(settings.rows[0]).toMatchObject({ knowledge_version: 1, knowledge_published_by: A.userId });
  });

  it("keeps the live (published) value until an edit is published", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where salon_id = $1", [A.salonId]);
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: 5500, name: "Lash Lift & Tint" })]));
    const live = await db.query<{ price_cents: number; name: string }>("select price_cents, name from services where id = $1", [rows[0].id]);
    expect(live.rows[0]).toEqual({ price_cents: 4500, name: "Lash Lift" });            // AI still sees the old price
    await publish(A.salonId);
    const after = await db.query<{ price_cents: number; name: string; draft: unknown }>("select price_cents, name, draft from services where id = $1", [rows[0].id]);
    expect(after.rows[0]).toEqual({ price_cents: 5500, name: "Lash Lift & Tint", draft: null });
  });

  it("can set optional fields to empty/null through a draft", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where salon_id = $1", [A.salonId]);
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: null, description: "" })]));
    await publish(A.salonId);
    const r = await db.query("select price_cents, description from services where id = $1", [rows[0].id]);
    expect(r.rows[0]).toEqual({ price_cents: null, description: null });
  });

  it("applies business information and policies, and parking directions", async () => {
    await asA(() => db.query("update salon_settings set draft = $2::jsonb where salon_id = $1", [A.salonId, JSON.stringify({
      business: { name: "Glow Studio", phone: "+442079460958", opening_hours: { mon: { open: "10:00", close: "18:00" } }, parking_directions: "Car park on Mill Lane" },
      policies: { late_arrival_policy: "15 minutes late and we may need to rebook", refund_policy: "No refunds on completed services" },
    })]));
    // Not live yet.
    expect((await db.query<{ name: string }>("select name from salons where id = $1", [A.salonId])).rows[0].name).toBe("Salon A");
    await publish(A.salonId);
    const s = await db.query("select name, phone, opening_hours from salons where id = $1", [A.salonId]);
    expect(s.rows[0]).toMatchObject({ name: "Glow Studio", phone: "+442079460958", opening_hours: { mon: { open: "10:00", close: "18:00" } } });
    const st = await db.query("select late_arrival_policy, refund_policy, parking_directions, draft from salon_settings where salon_id = $1", [A.salonId]);
    expect(st.rows[0]).toMatchObject({ late_arrival_policy: expect.stringContaining("15 minutes"), refund_policy: expect.stringContaining("No refunds"), parking_directions: "Car park on Mill Lane", draft: null });
  });

  it("validates before publishing: a bad draft aborts the WHOLE publish and changes nothing", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where salon_id = $1", [A.salonId]);
    await asA(() => db.query("insert into faqs (salon_id, question, answer) values ($1, 'New question?', 'New answer')", [A.salonId]));
    await asA(() => db.query("update services set draft = $2::jsonb where id = $1", [rows[0].id, JSON.stringify({ price_cents: -5 })]));
    await expect(publish(A.salonId)).rejects.toThrow(/check/i);
    const faq = await db.query<{ status: string }>("select status from faqs where question = 'New question?'");
    expect(faq.rows[0].status).toBe("draft");                // the valid FAQ was not published either
    await asA(() => db.query("update services set draft = null where id = $1", [rows[0].id]));
    await publish(A.salonId);                                   // fixed: now it works
  });

  it("is limited to owners and admins of that salon", async () => {
    await expect(publish(A.salonId, asStaff)).rejects.toThrow(/only the owner or an admin/);
    await expect(publish(A.salonId, asB)).rejects.toThrow(/only the owner or an admin/);
    await expect(as(db, { kind: "anon" }, () => db.query("select public.publish_knowledge($1)", [A.salonId]))).rejects.toThrow(/permission denied/);
  });
});

describe("discarding", () => {
  it("removes never-published rows and clears pending edits, leaving published content alone", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where salon_id = $1", [A.salonId]);
    await asA(() => db.query("insert into services (salon_id, name, price_cents) values ($1, 'Unpublished idea', 100)", [A.salonId]));
    await asA(() => db.query("update services set draft = '{\"price_cents\": 999}'::jsonb where id = $1", [rows[0].id]));
    await asA(() => db.query("update salon_settings set draft = '{\"policies\": {\"refund_policy\": \"x\"}}'::jsonb where salon_id = $1", [A.salonId]));
    const r = await asA(() => db.query<{ r: Record<string, number> }>("select public.discard_knowledge_drafts($1) as r", [A.salonId]));
    expect(r.rows[0].r.removed_services).toBe(1);
    expect((await db.query("select 1 from services where name = 'Unpublished idea'")).rows).toHaveLength(0);
    expect((await db.query<{ draft: unknown }>("select draft from services where id = $1", [rows[0].id])).rows[0].draft).toBeNull();
    expect((await db.query<{ draft: unknown }>("select draft from salon_settings where salon_id = $1", [A.salonId])).rows[0].draft).toBeNull();
    await expect(asStaff(() => db.query("select public.discard_knowledge_drafts($1)", [A.salonId]))).rejects.toThrow(/only the owner or an admin/);
  });
});

describe("tenant isolation and permissions", () => {
  it("users cannot touch live columns, status or another salon's drafts", async () => {
    const { rows } = await db.query<{ id: string }>("select id from services where salon_id = $1", [A.salonId]);
    await expect(asA(() => db.query("update services set price_cents = 1 where id = $1", [rows[0].id]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("update services set status = 'draft' where id = $1", [rows[0].id]))).rejects.toThrow(/permission denied/);
    const other = await asB(() => db.query("update services set draft = '{}'::jsonb where id = $1", [rows[0].id]));
    expect(other.affectedRows).toBe(0);
    await expect(asB(() => db.query("insert into knowledge_entries (salon_id, title, body) values ($1, 'x', 'y')", [A.salonId]))).rejects.toThrow(/row-level security/);
    expect((await asB(() => db.query("select 1 from knowledge_entries where salon_id = $1", [A.salonId]))).rows).toHaveLength(0);
  });

  it("staff can read knowledge but cannot create or edit it", async () => {
    expect((await asStaff(() => db.query("select 1 from knowledge_entries where salon_id = $1", [A.salonId]))).rows.length).toBeGreaterThan(0);
    await expect(asStaff(() => db.query("insert into faqs (salon_id, question, answer) values ($1, 'q', 'a')", [A.salonId]))).rejects.toThrow(/row-level security/);
  });

  it("search_knowledge only returns the requested salon's published rows", async () => {
    await svc(() => db.query("insert into services (salon_id, name, price_cents) values ($1, 'Classic Lash Extensions', 6000)", [B.salonId]));
    const a = await search(A.salonId, ["lash"]);
    const b = await search(B.salonId, ["lash"]);
    const idsB = (await db.query<{ id: string }>("select id from services where salon_id = $1", [B.salonId])).rows.map((r) => r.id);
    expect(a.some((h) => idsB.includes(h.id))).toBe(false);
    expect(b.map((h) => h.id)).toEqual(idsB);
  });
});

describe("search_knowledge retrieval quality", () => {
  beforeAll(async () => {
    await svc(async () => {
      await db.query("insert into services (salon_id, name, category, description, keywords, price_cents) values ($1,'Lash Infills','Lashes','Maintain your set every 2-3 weeks','refill fill top up',3500)", [B.salonId]);
      await db.query("insert into faqs (salon_id, question, answer, keywords) values ($1,'Do you take walk-ins?','Yes, subject to availability.','drop in without appointment turn up')", [B.salonId]);
      await db.query("insert into faqs (salon_id, question, answer) values ($1,'Is there parking nearby?','Car park on Mill Lane.')", [B.salonId]);
    });
  });

  it("matches ANY term (the old AND semantics needed every word)", async () => {
    const hits = await search(B.salonId, ["infill", "price", "how", "much"]);
    expect(hits.some((h) => h.kind === "service")).toBe(true);
  });

  it("finds a record from a different wording via the owner's keywords", async () => {
    const hits = await search(B.salonId, ["drop", "appointment"]);
    expect(hits[0].kind).toBe("faq");
    const refill = await search(B.salonId, ["refill"]);
    expect(refill[0].kind).toBe("service");
  });

  it("ranks the most relevant record first and returns several where several match", async () => {
    const hits = await search(B.salonId, ["lash", "infill"]);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0].rank).toBeGreaterThanOrEqual(hits[hits.length - 1].rank);
  });

  it("ignores unsafe or malformed terms instead of failing", async () => {
    expect(await search(B.salonId, ["'; drop table services; --", "a", "x".repeat(40), "&|!"])).toEqual([]);
    expect((await db.query("select count(*) from services")).rows.length).toBe(1);
  });

  it("hides expired promotions and inactive records", async () => {
    await svc(async () => {
      await db.query("insert into knowledge_entries (salon_id, title, body, expires_on) values ($1,'Old promo','half price lashes','2020-01-01')", [B.salonId]);
      await db.query("insert into knowledge_entries (salon_id, title, body, is_active) values ($1,'Paused promo','half price brows',false)", [B.salonId]);
    });
    expect((await search(B.salonId, ["half"])).filter((h) => h.kind === "entry")).toEqual([]);
  });
});

describe("apply_ai_decision v2", () => {
  it("does not pause the AI when told not to (information-unavailable handovers)", async () => {
    const i = (await svc(() => db.query<{ r: { conversation_id: string; message_id: string } }>("select public.ingest_inbound_message($1,'k1','447700900555','Jo','k1','text','hi',now(),'{}'::jsonb) as r", [A.salonId]))).rows[0].r;
    await svc(() => db.query("select public.apply_ai_decision($1,$2,$3,'I do not have that',null,null,'low_confidence','no info',null,false)", [A.salonId, i.conversation_id, i.message_id]));
    const h = await db.query("select reason, status from handoffs where conversation_id = $1", [i.conversation_id]);
    expect(h.rows[0]).toEqual({ reason: "low_confidence", status: "open" });
    expect((await db.query<{ ai_paused: boolean }>("select ai_paused from conversations where id = $1", [i.conversation_id])).rows[0].ai_paused).toBe(false);
  });
});
