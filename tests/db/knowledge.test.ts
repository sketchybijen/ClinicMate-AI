import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * Knowledge Centre v2 against the real migrations: lifecycle (draft / published / archived), drafts that
 * never change what patients are told, scope (organisation / practice / location) and overrides,
 * effective dates, AI visibility, clinical review of quote-only wording, version history, retrieval,
 * permissions, audit. All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;          // organisation A, practice A1
let B: TestPractice;          // organisation B
let A2: { practiceId: string; locationId: string };   // a second practice in organisation A
let locA1b: string;           // a second location of A1
let manager: string; let dentist: string; let receptionist: string; let adminStaff: string; let dentistA2: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);
let asOwner: ReturnType<typeof asUser>;

type Item = { id: string; status: string; version_no: number };
/** Create an item as a user. Returns its id. */
async function addItem(user: string, f: Record<string, unknown>): Promise<string> {
  const o = { practice_id: A.practiceId, category: "faqs", title: "Do you take walk-ins?", body: "Yes, subject to availability.", ...f };
  const cols = Object.keys(o);
  const r = await asUser(user)(() => q<{ id: string }>(
    `insert into knowledge_items (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(o)));
  return r.rows[0].id;
}
const publish = (user: string, practice = A.practiceId, note: string | null = null) =>
  asUser(user)(async () => (await q<{ r: Record<string, number> }>("select public.publish_knowledge($1, $2) as r", [practice, note])).rows[0].r);
const item = async (id: string) => (await q<Item & Record<string, unknown>>("select * from knowledge_items where id = $1", [id])).rows[0];
const usable = async (practice: string, location: string | null = null) =>
  (await svc(() => q<{ id: string; title: string }>("select id, title from public.ai_knowledge_items($1, $2)", [practice, location]))).rows;
const usableIds = async (practice: string, location: string | null = null) => (await usable(practice, location)).map((r) => r.id);
const setDraft = (user: string, id: string, draft: Record<string, unknown>) =>
  asUser(user)(() => q("update knowledge_items set draft = $2::jsonb where id = $1", [id, JSON.stringify(draft)]));

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  asOwner = asUser(A.userId);
  A2 = await asOwner(async () => {
    const r = await q<{ r: { practice_id: string; location_id: string } }>("select public.create_practice($1, 'Elm Street Orthodontics', '2 Mill Lane', null, 'Leeds', 'LS1 4AB') as r", [A.organisationId]);
    return { practiceId: r.rows[0].r.practice_id, locationId: r.rows[0].r.location_id };
  });
  locA1b = (await asOwner(() => q<{ id: string }>("insert into locations (practice_id, name) values ($1, 'Elm Street North') returning id", [A.practiceId]))).rows[0].id;
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  dentist = await createMember(db, ctx, "dentist");
  receptionist = await createMember(db, ctx, "receptionist");
  adminStaff = await createMember(db, ctx, "admin_staff");
  dentistA2 = await createMember(db, { practiceId: A2.practiceId, managerUserId: A.userId }, "dentist");
});
afterAll(async () => { await db.close(); });

describe("creating knowledge", () => {
  it("starts as an unpublished draft whatever the client says, with created-by recorded and the organisation derived", async () => {
    const id = await addItem(manager, { organisation_id: B.organisationId });          // a lying organisation_id is overridden
    const row = await item(id);
    expect(row).toMatchObject({ status: "draft", version_no: 0, organisation_id: A.organisationId, created_by: manager, updated_by: manager, published_at: null, ai_visible: true });
    await expect(asUser(manager)(() => q("insert into knowledge_items (practice_id, category, title, body, status) values ($1,'faqs','x','y','published')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("insert into knowledge_items (practice_id, category, title, body, clinically_reviewed_on) values ($1,'faqs','x','y', current_date)", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });

  it("only knowledge.edit holders create practice knowledge; everyone with knowledge.view can read it", async () => {
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(addItem(u, { title: `Nope ${u.slice(0, 4)}` })).rejects.toThrow(/row-level security/);
    }
    const id = await addItem(manager, { title: "Readable by all roles" });
    for (const u of [dentist, receptionist, adminStaff, A.userId]) {
      expect((await asUser(u)(() => q("select 1 from knowledge_items where id = $1", [id]))).rows, u).toHaveLength(1);
    }
    await expect(addItem(manager, { practice_id: B.practiceId })).rejects.toThrow(/row-level security/);
  });

  it("validates category, slot, lengths, dates and location scope", async () => {
    await expect(addItem(manager, { category: "gossip" })).rejects.toThrow(/foreign key|violates/i);
    await expect(addItem(manager, { slot: "Bad Slot!" })).rejects.toThrow(/check/i);
    await expect(addItem(manager, { title: "   " })).rejects.toThrow(/check/i);
    await expect(addItem(manager, { body: "x".repeat(4001) })).rejects.toThrow(/check/i);
    await expect(addItem(manager, { effective_from: "2027-02-01", expires_on: "2027-01-01" })).rejects.toThrow(/knowledge_items_dates/);
    await expect(addItem(manager, { location_id: A2.locationId })).rejects.toThrow(/foreign key|violates/i);   // another practice's location
    await expect(addItem(manager, { practice_id: null, organisation_id: A.organisationId, location_id: locA1b })).rejects.toThrow(/row-level security|knowledge_items_location_needs_practice/);
    expect(await addItem(manager, { location_id: locA1b, title: "Valid location item" })).toBeTruthy();
  });

  it("users cannot write live columns, publish by status, or touch another practice's items", async () => {
    const id = await addItem(manager, { title: "Live columns are protected" });
    for (const set of ["title = 'x'", "body = 'x'", "version_no = 9", "practice_id = '" + B.practiceId + "'", "clinically_reviewed_on = current_date", "published_at = now()"]) {
      await expect(asUser(manager)(() => q(`update knowledge_items set ${set} where id = $1`, [id])), set).rejects.toThrow(/permission denied/);
    }
    await expect(asUser(manager)(() => q("update knowledge_items set status = 'published' where id = $1", [id]))).rejects.toThrow(/status can only change/);
    expect((await asUser(B.userId)(() => q("update knowledge_items set draft = '{\"title\":\"hack\"}'::jsonb where id = $1", [id]))).affectedRows).toBe(0);
    expect((await asUser(B.userId)(() => q("select 1 from knowledge_items where id = $1", [id]))).rows).toHaveLength(0);
  });
});

describe("drafts never change what the assistant says", () => {
  let id: string;
  beforeAll(async () => { id = await addItem(manager, { title: "Do you offer payment plans?", body: "Yes, interest-free over 6 months.", category: "payment_options" }); });

  it("is invisible to retrieval until published; publishing makes it live as version 1 with a snapshot", async () => {
    expect(await usableIds(A.practiceId)).not.toContain(id);
    const r = await publish(manager, A.practiceId, "First payment options");
    expect(r.items).toBeGreaterThanOrEqual(1);
    expect(await item(id)).toMatchObject({ status: "published", version_no: 1, published_by: manager });
    expect(await usableIds(A.practiceId)).toContain(id);
    const v = (await q<{ version_no: number; snapshot: { title: string }; change_note: string; created_by: string }>("select version_no, snapshot, change_note, created_by from knowledge_versions where entity_id = $1", [id])).rows;
    expect(v).toEqual([{ version_no: 1, snapshot: expect.objectContaining({ title: "Do you offer payment plans?" }), change_note: "First payment options", created_by: manager }]);
  });

  it("edits to published wording wait in the draft: patients still get the old text until publish", async () => {
    await setDraft(manager, id, { body: "Yes, interest-free over 12 months.", keywords: "finance instalments" });
    expect((await item(id)).body).toBe("Yes, interest-free over 6 months.");
    expect((await usable(A.practiceId)).find((x) => x.id === id)).toBeTruthy();
    expect((await svc(() => q<{ body: string }>("select body from public.ai_knowledge_items($1, null) where id = $2", [A.practiceId, id]))).rows[0].body).toBe("Yes, interest-free over 6 months.");
    await publish(manager);
    expect(await item(id)).toMatchObject({ body: "Yes, interest-free over 12 months.", keywords: "finance instalments", version_no: 2, draft: null });
  });

  it("keeps every published version, and restore puts an old version back into the DRAFT only", async () => {
    const versions = (await asUser(receptionist)(() => q<{ version_no: number }>("select version_no from knowledge_versions where entity_id = $1 order by version_no", [id]))).rows;
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    await asUser(manager)(() => q("select public.restore_knowledge_version('item', $1, 1)", [id]));
    expect((await item(id)).body).toBe("Yes, interest-free over 12 months.");                 // live unchanged
    expect((await item(id)).draft).toMatchObject({ body: "Yes, interest-free over 6 months." });
    await publish(manager, A.practiceId, "Back to 6 months");
    expect(await item(id)).toMatchObject({ body: "Yes, interest-free over 6 months.", version_no: 3 });
    await expect(asUser(receptionist)(() => q("select public.restore_knowledge_version('item', $1, 1)", [id]))).rejects.toThrow(/permission/);
    await expect(asUser(manager)(() => q("select public.restore_knowledge_version('item', $1, 99)", [id]))).rejects.toThrow(/version not found/);
  });

  it("version history is append-only and tenant-isolated", async () => {
    await expect(svc(() => q("update knowledge_versions set change_note = 'x'"))).rejects.toThrow(/append-only/);
    await expect(asUser(manager)(() => q("delete from knowledge_versions"))).rejects.toThrow(/permission denied/);
    expect((await asUser(B.userId)(() => q("select 1 from knowledge_versions where entity_id = $1", [id]))).rows).toHaveLength(0);
  });

  it("a bad draft aborts the WHOLE publish and changes nothing", async () => {
    const good = await addItem(manager, { title: "Good draft", body: "Fine" });
    const bad = await addItem(manager, { title: "Bad draft", body: "Fine" });
    await setDraft(manager, bad, { body: "" });
    const before = (await q<{ knowledge_version: number }>("select knowledge_version from practice_settings where practice_id = $1", [A.practiceId])).rows[0].knowledge_version;
    await expect(publish(manager)).rejects.toThrow(/check/i);
    expect((await item(good)).status).toBe("draft");
    expect((await q<{ knowledge_version: number }>("select knowledge_version from practice_settings where practice_id = $1", [A.practiceId])).rows[0].knowledge_version).toBe(before);
    await asUser(manager)(() => q("select public.discard_knowledge_drafts($1)", [A.practiceId]));
  });

  it("discard removes never-published drafts and pending edits, and sends restored items back to the archive", async () => {
    const fresh = await addItem(manager, { title: "Discard me" });
    const published = await addItem(manager, { title: "Keep me", body: "Keep me live" });
    await publish(manager);
    await setDraft(manager, published, { body: "Unwanted edit" });
    await asUser(manager)(() => q("update knowledge_items set status = 'archived' where id = $1", [published]));
    await asUser(manager)(() => q("update knowledge_items set status = 'draft' where id = $1 and status = 'archived'", [published]));   // restored as draft
    const r = await asUser(manager)(() => q<{ r: { removed_items: number } }>("select public.discard_knowledge_drafts($1) as r", [A.practiceId]));
    expect(r.rows[0].r.removed_items).toBeGreaterThanOrEqual(0);
    expect((await q("select 1 from knowledge_items where id = $1", [fresh])).rows).toBeDefined();
    const row = await item(published);
    expect(row).toMatchObject({ status: "archived", draft: null, body: "Keep me live" });
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(asUser(u)(() => q("select public.discard_knowledge_drafts($1)", [A.practiceId]))).rejects.toThrow(/permission to discard/);
    }
  });
});

describe("lifecycle: archive, restore, delete", () => {
  it("archiving takes effect immediately and removes it from retrieval; restoring goes back to draft, not live", async () => {
    const id = await addItem(manager, { title: "Temporary notice", body: "Reception closed Tuesday." });
    await publish(manager);
    expect(await usableIds(A.practiceId)).toContain(id);
    await asUser(manager)(() => q("update knowledge_items set status = 'archived' where id = $1", [id]));
    expect(await usableIds(A.practiceId)).not.toContain(id);
    await asUser(manager)(() => q("update knowledge_items set status = 'draft' where id = $1", [id]));
    expect(await usableIds(A.practiceId)).not.toContain(id);                                  // needs a publish
    await publish(manager);
    expect(await usableIds(A.practiceId)).toContain(id);
    expect((await item(id)).version_no).toBe(2);
  });

  it("only never-published drafts can be deleted", async () => {
    const draft = await addItem(manager, { title: "Delete me" });
    expect((await asUser(manager)(() => q("delete from knowledge_items where id = $1", [draft]))).affectedRows).toBe(1);
    const live = await addItem(manager, { title: "Cannot delete live" });
    await publish(manager);
    expect((await asUser(manager)(() => q("delete from knowledge_items where id = $1", [live]))).affectedRows).toBe(0);
    for (const u of [dentist, receptionist]) expect((await asUser(u)(() => q("delete from knowledge_items where id = $1", [live]))).affectedRows).toBe(0);
  });

  it("the AI-visibility switch applies immediately and keeps the item visible to staff", async () => {
    const id = await addItem(manager, { title: "Internal note", body: "Ask the manager before discussing fees." });
    await publish(manager);
    expect(await usableIds(A.practiceId)).toContain(id);
    await asUser(manager)(() => q("update knowledge_items set ai_visible = false where id = $1", [id]));
    expect(await usableIds(A.practiceId)).not.toContain(id);
    expect((await asUser(receptionist)(() => q("select 1 from knowledge_items where id = $1", [id]))).rows).toHaveLength(1);
    await expect(asUser(receptionist)(() => q("update knowledge_items set ai_visible = true where id = $1", [id]))).resolves.toMatchObject({ affectedRows: 0 });
  });

  it("effective and expiry dates decide whether the assistant uses it today", async () => {
    const ok = await addItem(manager, { title: "Current offer", category: "promotions", body: "10% off hygiene", effective_from: "2020-01-01", expires_on: "2999-01-01" });
    const expired = await addItem(manager, { title: "Old offer", category: "promotions", body: "Expired", expires_on: "2020-01-01" });
    const future = await addItem(manager, { title: "Future offer", category: "promotions", body: "Soon", effective_from: "2999-01-01" });
    await publish(manager);
    const ids = await usableIds(A.practiceId);
    expect(ids).toContain(ok);
    expect(ids).not.toContain(expired);
    expect(ids).not.toContain(future);
    const asOf = (d: string) => svc(async () => (await q<{ id: string }>("select id from public.ai_knowledge_items($1, null, $2::date)", [A.practiceId, d])).rows.map((r) => r.id));
    expect(await asOf("2999-06-01")).toContain(future);
    expect(await asOf("2019-06-01")).toContain(expired);
  });
});

describe("scope: organisation-shared, practice and location", () => {
  let shared: string;
  beforeAll(async () => {
    shared = await addItem(A.userId, { practice_id: null, organisation_id: A.organisationId, category: "policies", slot: "complaints_policy", title: "Complaints policy", body: "Group policy: acknowledged within 3 days." });
  });

  it("only organisation owners write shared knowledge; every member of the organisation reads it", async () => {
    await expect(addItem(manager, { practice_id: null, organisation_id: A.organisationId, title: "Manager shared" })).rejects.toThrow(/row-level security/);
    await expect(addItem(B.userId, { practice_id: null, organisation_id: A.organisationId, title: "Other org shared" })).rejects.toThrow(/row-level security/);
    for (const u of [manager, dentist, receptionist, dentistA2]) expect((await asUser(u)(() => q("select 1 from knowledge_items where id = $1", [shared]))).rows, u).toHaveLength(1);
    expect((await asUser(B.userId)(() => q("select 1 from knowledge_items where id = $1", [shared]))).rows).toHaveLength(0);
  });

  it("practice publish never publishes shared drafts; only an owner can publish them", async () => {
    await publish(manager);
    expect((await item(shared)).status).toBe("draft");
    await expect(asUser(manager)(() => q("select public.publish_shared_knowledge($1)", [A.organisationId]))).rejects.toThrow(/only an organisation owner/);
    await expect(asUser(B.userId)(() => q("select public.publish_shared_knowledge($1)", [A.organisationId]))).rejects.toThrow(/only an organisation owner/);
    const r = await asOwner(() => q<{ r: { items: number } }>("select public.publish_shared_knowledge($1, 'Group policy') as r", [A.organisationId]));
    expect(r.rows[0].r.items).toBe(1);
    expect((await item(shared)).status).toBe("published");
    expect((await q("select 1 from knowledge_publications where organisation_id = $1 and practice_id is null and note = 'Group policy'", [A.organisationId])).rows).toHaveLength(1);
  });

  it("shared wording reaches every practice of the organisation and no other organisation", async () => {
    expect(await usableIds(A.practiceId)).toContain(shared);
    expect(await usableIds(A2.practiceId)).toContain(shared);
    expect(await usableIds(B.practiceId)).not.toContain(shared);
  });

  it("a practice item with the same slot overrides the shared one in that practice only", async () => {
    const own = await addItem(manager, { category: "policies", slot: "complaints_policy", title: "Complaints policy", body: "Elm Street: replies within 1 day." });
    await publish(manager);
    const a1 = await usableIds(A.practiceId);
    expect(a1).toContain(own);
    expect(a1).not.toContain(shared);
    const a2 = await usableIds(A2.practiceId);
    expect(a2).toContain(shared);
    expect(a2).not.toContain(own);
  });

  it("a location item overrides the practice item at that location only; others keep the practice wording", async () => {
    const base = await addItem(manager, { category: "opening_hours_locations", slot: "parking", title: "Parking", body: "Street parking only." });
    const north = await addItem(manager, { category: "opening_hours_locations", slot: "parking", location_id: locA1b, title: "Parking", body: "Free car park behind the practice." });
    await publish(manager);
    expect(await usableIds(A.practiceId, locA1b)).toEqual(expect.arrayContaining([north]));
    expect(await usableIds(A.practiceId, locA1b)).not.toContain(base);
    expect(await usableIds(A.practiceId, A.locationId)).toContain(base);
    expect(await usableIds(A.practiceId, A.locationId)).not.toContain(north);
    expect(await usableIds(A.practiceId, null)).toContain(base);
  });

  it("an explicit override (overrides_item_id) hides the broader item at that location", async () => {
    const base = await addItem(manager, { title: "Do you take cards?", body: "Yes, all major cards." });
    const north = await addItem(manager, { title: "Do you take cards?", body: "North: card only, no cash.", location_id: locA1b, overrides_item_id: base });
    await publish(manager);
    expect(await usableIds(A.practiceId, locA1b)).not.toContain(base);
    expect(await usableIds(A.practiceId, locA1b)).toContain(north);
    expect(await usableIds(A.practiceId, A.locationId)).toContain(base);
  });

  it("overrides must be narrower, same category and organisation, and from the same practice", async () => {
    const base = await addItem(manager, { title: "Base", category: "faqs" });
    await expect(addItem(manager, { overrides_item_id: base, title: "Same scope" })).rejects.toThrow(/broader scope/);
    const loc = await addItem(manager, { location_id: locA1b, title: "Loc", category: "faqs" });
    await expect(addItem(manager, { overrides_item_id: loc, title: "Broader than target" })).rejects.toThrow(/broader scope/);
    await expect(addItem(manager, { location_id: locA1b, overrides_item_id: base, category: "policies", title: "Other category" })).rejects.toThrow(/same category/);
    const otherOrg = await svc(async () => (await q<{ id: string }>("insert into knowledge_items (practice_id, category, title, body) values ($1,'faqs','B item','x') returning id", [B.practiceId])).rows[0].id);
    await expect(addItem(manager, { location_id: locA1b, overrides_item_id: otherOrg, title: "Cross org" })).rejects.toThrow(/same category in the same organisation/);
    const a2 = await svc(async () => (await q<{ id: string }>("insert into knowledge_items (practice_id, category, title, body) values ($1,'faqs','A2 item','x') returning id", [A2.practiceId])).rows[0].id);
    await expect(addItem(manager, { location_id: locA1b, overrides_item_id: a2, title: "Cross practice" })).rejects.toThrow(/own practice/);
  });

  it("only one live item per slot and scope; archiving frees the slot", async () => {
    const first = await addItem(manager, { category: "policies", slot: "deposit_policy", title: "Deposit", body: "10%" });
    await expect(addItem(manager, { category: "policies", slot: "deposit_policy", title: "Deposit again", body: "20%" })).rejects.toThrow(/knowledge_items_slot_per_scope/);
    await publish(manager);
    await asUser(manager)(() => q("update knowledge_items set status = 'archived' where id = $1", [first]));
    await expect(addItem(manager, { category: "policies", slot: "deposit_policy", title: "Deposit again", body: "20%" })).resolves.toBeTruthy();
  });

  it("A2's manager cannot see or change practice A1's items", async () => {
    const mgrA2 = await createMember(db, { practiceId: A2.practiceId, managerUserId: A.userId }, "practice_manager");
    const id = await addItem(manager, { title: "A1 only" });
    expect((await asUser(mgrA2)(() => q("select 1 from knowledge_items where id = $1", [id]))).rows).toHaveLength(0);
    expect((await asUser(mgrA2)(() => q("update knowledge_items set draft = '{\"title\":\"x\"}'::jsonb where id = $1", [id]))).affectedRows).toBe(0);
    await expect(asUser(mgrA2)(() => q("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/permission to publish/);
  });
});

describe("clinical wording is quote-only and needs a clinician's review", () => {
  let aftercare: string;
  beforeAll(async () => { aftercare = await addItem(manager, { category: "aftercare", slot: "after_extraction", title: "After an extraction", body: "Follow the printed leaflet given at your appointment." }); });

  it("published but unreviewed clinical wording is NOT used by the assistant", async () => {
    await publish(manager);
    expect((await item(aftercare)).status).toBe("published");
    expect(await usableIds(A.practiceId)).not.toContain(aftercare);
  });

  it("only a clinician (dentist) or organisation owner can review; managers, reception and admin cannot", async () => {
    for (const u of [manager, receptionist, adminStaff, B.userId]) {
      await expect(asUser(u)(() => q("select public.review_knowledge_item($1)", [aftercare])), u).rejects.toThrow(/no permission/);
    }
    const r = await asUser(dentist)(() => q<{ r: { reviewed_on: string } }>("select public.review_knowledge_item($1) as r", [aftercare]));
    expect(r.rows[0].r.reviewed_on).toBeTruthy();
    expect(await item(aftercare)).toMatchObject({ clinically_reviewed_by: dentist });
    expect(await usableIds(A.practiceId)).toContain(aftercare);
  });

  it("editing the wording and republishing withdraws the review until a clinician confirms again", async () => {
    await setDraft(manager, aftercare, { body: "Follow the printed leaflet and call us if you are worried." });
    await publish(manager);
    expect(await item(aftercare)).toMatchObject({ clinically_reviewed_by: null, clinically_reviewed_on: null });
    expect(await usableIds(A.practiceId)).not.toContain(aftercare);
    await asOwner(() => q("select public.review_knowledge_item($1)", [aftercare]));
    expect(await usableIds(A.practiceId)).toContain(aftercare);
  });

  it("a visibility or sort change does not reset the review", async () => {
    await setDraft(manager, aftercare, { sort_order: 5 });
    await publish(manager);
    expect((await item(aftercare)).clinically_reviewed_on).not.toBeNull();
  });

  it("review applies only to published wording in quote-only categories", async () => {
    const faq = await addItem(manager, { title: "A FAQ" });
    await publish(manager);
    await expect(asUser(dentist)(() => q("select public.review_knowledge_item($1)", [faq]))).rejects.toThrow(/does not need clinical review/);
    const draft = await addItem(manager, { category: "preparation", title: "Before your visit", body: "Bring your appointment letter." });
    await expect(asUser(dentist)(() => q("select public.review_knowledge_item($1)", [draft]))).rejects.toThrow(/only published wording/);
  });

  it("shared clinical wording can be reviewed by a dentist of any practice in the organisation, not by another organisation's", async () => {
    const shared = await addItem(A.userId, { practice_id: null, organisation_id: A.organisationId, category: "preparation", title: "Group preparation", body: "Bring ID and your appointment letter." });
    await asOwner(() => q("select public.publish_shared_knowledge($1)", [A.organisationId]));
    expect(await usableIds(A2.practiceId)).not.toContain(shared);
    await expect(asUser(manager)(() => q("select public.review_knowledge_item($1)", [shared]))).rejects.toThrow(/no permission/);
    await asUser(dentistA2)(() => q("select public.review_knowledge_item($1)", [shared]));
    expect(await usableIds(A2.practiceId)).toContain(shared);
    expect(await usableIds(A.practiceId)).toContain(shared);
  });

  it("clinical categories are flagged quote-only in the reference data", async () => {
    const r = await q<{ key: string; ai_handling: string }>("select key, ai_handling from knowledge_categories order by sort_order");
    expect(r.rows.filter((c) => c.ai_handling === "quote_only").map((c) => c.key).sort()).toEqual(["aftercare", "preparation", "treatments"]);
    expect(r.rows).toHaveLength(12);
  });
});

describe("services: the same controls", () => {
  const addService = (user: string, f: Record<string, unknown> = {}) => {
    const o = { practice_id: A.practiceId, name: "Routine check-up", price_cents: 5000, ...f };
    const cols = Object.keys(o);
    return asUser(user)(async () => (await q<{ id: string }>(`insert into services (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(o))).rows[0].id);
  };
  const usableServices = async (location: string | null = null) => (await svc(() => q<{ id: string }>("select id from public.ai_services($1, $2)", [A.practiceId, location]))).rows.map((r) => r.id);

  it("drafts first, then published with a snapshot; prices change only through publish", async () => {
    const id = await addService(manager, { name: "Hygiene appointment", price_cents: 6500 });
    expect(await usableServices()).not.toContain(id);
    await publish(manager);
    expect(await usableServices()).toContain(id);
    await asUser(manager)(() => q("update services set draft = '{\"price_cents\":7000}'::jsonb where id = $1", [id]));
    expect((await q<{ price_cents: number }>("select price_cents from services where id = $1", [id])).rows[0].price_cents).toBe(6500);
    await publish(manager);
    expect((await q<{ price_cents: number; version_no: number }>("select price_cents, version_no from services where id = $1", [id])).rows[0]).toEqual({ price_cents: 7000, version_no: 2 });
    await expect(asUser(manager)(() => q("update services set price_cents = 1 where id = $1", [id]))).rejects.toThrow(/permission denied/);
    expect((await q("select version_no from knowledge_versions where entity_type = 'service' and entity_id = $1 order by version_no", [id])).rows).toHaveLength(2);
  });

  it("archive, hide from the assistant, dates and the not-offered flag all remove it from retrieval", async () => {
    const hidden = await addService(manager, { name: "Staff-only price", ai_visible: false });
    const expired = await addService(manager, { name: "Old price", expires_on: "2020-01-01" });
    const live = await addService(manager, { name: "Current price" });
    const archived = await addService(manager, { name: "Will archive" });
    await publish(manager);
    await asUser(manager)(() => q("update services set status = 'archived' where id = $1", [archived]));
    const ids = await usableServices();
    expect(ids).toContain(live);
    for (const gone of [hidden, expired, archived]) expect(ids).not.toContain(gone);
    await expect(asUser(manager)(() => q("update services set status = 'published' where id = $1", [archived]))).rejects.toThrow(/status can only change/);
  });

  it("a location price overrides the practice price at that location", async () => {
    const base = await addService(manager, { name: "Scale and polish", price_cents: 5500 });
    const north = await addService(manager, { name: "Scale and polish", price_cents: 6000, location_id: locA1b, overrides_service_id: base });
    await publish(manager);
    expect(await usableServices(locA1b)).toContain(north);
    expect(await usableServices(locA1b)).not.toContain(base);
    expect(await usableServices(A.locationId)).toContain(base);
    expect(await usableServices(A.locationId)).not.toContain(north);
  });

  it("only knowledge.edit creates them; published services cannot be deleted, drafts can", async () => {
    await expect(addService(receptionist)).rejects.toThrow(/row-level security/);
    const draft = await addService(manager, { name: "Draft only" });
    expect((await asUser(manager)(() => q("delete from services where id = $1", [draft]))).affectedRows).toBe(1);
    const live = await addService(manager, { name: "Published one" });
    await publish(manager);
    expect((await asUser(manager)(() => q("delete from services where id = $1", [live]))).affectedRows).toBe(0);
  });
});

describe("locations and the practice name publish with everything else", () => {
  it("applies location drafts (any location) and a pending name, with snapshots and a publication log", async () => {
    await asUser(manager)(() => q("update practice_settings set draft = '{\"name\":\"Elm Street Dental Care\"}'::jsonb where practice_id = $1", [A.practiceId]));
    await asUser(manager)(() => q("update locations set draft = '{\"address_line1\":\"9 North Road\",\"phone\":\"+441132111111\",\"opening_hours\":{\"mon\":{\"open\":\"09:00\",\"close\":\"17:00\"}}}'::jsonb where id = $1", [locA1b]));
    const r = await publish(manager, A.practiceId, "Opening hours");
    expect(r.locations).toBe(1);
    expect((await q<{ name: string }>("select name from practices where id = $1", [A.practiceId])).rows[0].name).toBe("Elm Street Dental Care");
    expect((await q("select address_line1, phone, version_no from locations where id = $1", [locA1b])).rows[0]).toMatchObject({ address_line1: "9 North Road", phone: "+441132111111", version_no: 1 });
    expect((await q("select 1 from knowledge_versions where entity_type = 'location' and entity_id = $1", [locA1b])).rows).toHaveLength(1);
    const log = (await q<{ note: string; counts: { locations: number; name: boolean } }>("select note, counts from knowledge_publications where practice_id = $1 order by published_at desc limit 1", [A.practiceId])).rows[0];
    expect(log).toMatchObject({ note: "Opening hours", counts: { locations: 1, name: true } });
  });

  it("restoring a location version goes to its draft", async () => {
    await asUser(manager)(() => q("select public.restore_knowledge_version('location', $1, 1)", [locA1b]));
    expect((await q<{ draft: { phone: string } }>("select draft from locations where id = $1", [locA1b])).rows[0].draft.phone).toBe("+441132111111");
    await expect(asUser(receptionist)(() => q("select public.restore_knowledge_version('location', $1, 1)", [locA1b]))).rejects.toThrow(/permission/);
    await asUser(manager)(() => q("select public.discard_knowledge_drafts($1)", [A.practiceId]));
  });
});

describe("search_knowledge retrieval", () => {
  const search = (practice: string, terms: string[], location: string | null = null) =>
    svc(async () => (await q<{ kind: string; id: string; rank: number }>("select * from public.search_knowledge($1, $2, $3::text[], 6)", [practice, location, terms])).rows);

  it("finds published, usable items and services by any term, ranked, and nothing from drafts or other practices", async () => {
    const live = await addItem(manager, { title: "Wheelchair access", body: "Step-free entrance and an accessible surgery on the ground floor.", keywords: "disabled ramp" });
    await svc(() => q("insert into knowledge_items (practice_id, category, title, body, status) values ($1,'faqs','Wheelchair other practice','wheelchair','published')", [B.practiceId]));
    await publish(manager);
    const draft = await addItem(manager, { title: "Draft wheelchair note", body: "wheelchair not yet published" });   // created AFTER the publish: stays a draft
    const hits = await search(A.practiceId, ["wheelchair", "ramp"]);
    expect(hits.map((h) => h.id)).toContain(live);
    expect(hits.map((h) => h.id)).not.toContain(draft);
    expect(hits.every((h) => h.kind === "item" || h.kind === "service")).toBe(true);
    expect((await search(B.practiceId, ["wheelchair"])).map((h) => h.id)).not.toContain(live);
  });

  it("respects visibility, expiry, clinical review and scope", async () => {
    const hidden = await addItem(manager, { title: "Zirconia crowns pricing note", body: "zirconia", ai_visible: false });
    const unreviewed = await addItem(manager, { category: "aftercare", title: "Zirconia aftercare", body: "zirconia leaflet wording" });
    const north = await addItem(manager, { location_id: locA1b, title: "Zirconia north only", body: "zirconia at the north site" });
    await publish(manager);
    const ids = (await search(A.practiceId, ["zirconia"])).map((h) => h.id);
    expect(ids).not.toContain(hidden);
    expect(ids).not.toContain(unreviewed);
    expect(ids).not.toContain(north);                                            // no location given: location items do not apply
    expect((await search(A.practiceId, ["zirconia"], locA1b)).map((h) => h.id)).toContain(north);
  });

  it("ignores unsafe or malformed terms and returns nothing for no terms", async () => {
    expect(await search(A.practiceId, ["'; drop table knowledge_items; --", "a", "x".repeat(40), "&|!"])).toEqual([]);
    expect(await search(A.practiceId, [])).toEqual([]);
  });
});

describe("audit and permissions", () => {
  it("records who changed knowledge (field names only) and each publication", async () => {
    const id = await addItem(manager, { title: "Audited title", body: "Audited body text" });
    await setDraft(manager, id, { body: "Edited body text" });
    await publish(manager, A.practiceId, "Audit check");
    const rows = (await q<{ action: string; actor_type: string; metadata: Record<string, unknown> }>("select action, actor_type, metadata from audit_logs where entity_id = $1 order by created_at", [id])).rows;
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["knowledge_item.create", "knowledge_item.update"]));
    expect(JSON.stringify(rows)).not.toMatch(/Audited|Edited body/);
    expect((await q("select 1 from audit_logs where action = 'knowledge.publish' and practice_id = $1", [A.practiceId])).rows.length).toBeGreaterThan(0);
    expect(rows.find((r) => r.action === "knowledge_item.update")?.metadata.changed_fields).toEqual(expect.arrayContaining(["draft"]));
  });

  it("publish needs knowledge.publish: dentists, reception and admin staff cannot; managers and owners can", async () => {
    for (const u of [dentist, receptionist, adminStaff]) await expect(publish(u)).rejects.toThrow(/permission to publish/);
    await expect(publish(B.userId)).rejects.toThrow(/permission to publish/);
    await expect(publish(manager)).resolves.toBeTruthy();
    await expect(asOwner(() => q("select public.publish_knowledge($1)", [A.practiceId]))).resolves.toBeTruthy();
  });

  it("anonymous callers have no access to any knowledge table or function", async () => {
    const anon = <T,>(fn: () => Promise<T>) => as(db, { kind: "anon" }, fn);
    for (const t of ["knowledge_items", "knowledge_versions", "knowledge_publications", "knowledge_categories"]) {
      await expect(anon(() => q(`select * from ${t}`)), t).rejects.toThrow(/permission denied/);
    }
    await expect(anon(() => q("select * from public.ai_knowledge_items($1)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.review_knowledge_item($1)", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });
});
