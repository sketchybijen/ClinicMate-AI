import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { table: string; op: string; values?: unknown; filters: Record<string, unknown> }[] = [];
let results: Record<string, { data: unknown; error: null | { message: string } }> = {};

function chain(table: string) {
  const rec = { table, op: "select", values: undefined as unknown, filters: {} as Record<string, unknown> };
  calls.push(rec);
  const q: Record<string, unknown> = {};
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
  q.select = () => q;
  const result = () => results[table] ?? { data: null, error: null };
  q.maybeSingle = async () => result();
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);   // awaiting the chain directly
  return q;
}
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

import { POST as pause } from "@/app/api/conversations/[id]/pause/route";
import { POST as resume } from "@/app/api/conversations/[id]/resume/route";
import { ApiError } from "@/lib/api/errors";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const call = (h: (req: Request, ctx: never) => Promise<Response>, id: string) => h(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ id }) } as never);

beforeEach(() => {
  calls.length = 0; results = {};
  requirePracticeContext.mockReset();
  requirePracticeContext.mockResolvedValue({ practiceId: "practice-1", role: "receptionist", user: { id: "user-1" }, supabase: { from: chain } });
});

describe("POST /api/conversations/[id]/pause", () => {
  it("pauses the AI for a conversation in the caller's practice", async () => {
    results.conversations = { data: { id: ID }, error: null };
    const res = await call(pause, ID);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ conversationId: ID, aiPaused: true });
    expect(calls[0]).toMatchObject({ table: "conversations", op: "update", values: { ai_paused: true, ai_paused_reason: "manual" }, filters: { id: ID, practice_id: "practice-1" } });
  });

  it("returns 404 when the conversation is not in the caller's practice (RLS returns nothing) and for malformed ids", async () => {
    results.conversations = { data: null, error: null };
    expect((await call(pause, ID)).status).toBe(404);
    expect((await call(pause, "nope")).status).toBe(404);
  });

  it("requires a signed-in member", async () => {
    requirePracticeContext.mockRejectedValue(new ApiError(401, "unauthorized", "Authentication required"));
    expect((await call(pause, ID)).status).toBe(401);
  });
});

describe("POST /api/conversations/[id]/resume", () => {
  it("resumes the AI and resolves the open handover, recording who did it", async () => {
    results.conversations = { data: { id: ID }, error: null };
    results.handoffs = { data: [{ id: "h1" }], error: null };
    const res = await call(resume, ID);
    expect((await res.json()).data).toEqual({ conversationId: ID, aiPaused: false, handoffsResolved: 1 });
    expect(calls[0]).toMatchObject({ table: "conversations", values: { ai_paused: false, ai_paused_reason: null } });
    expect(calls[1]).toMatchObject({ table: "handoffs", op: "update", filters: { conversation_id: ID, practice_id: "practice-1", status: "open" } });
    expect(calls[1].values).toMatchObject({ status: "resolved", resolved_by: "user-1" });
  });

  it("does not touch handovers when the conversation is not found", async () => {
    results.conversations = { data: null, error: null };
    expect((await call(resume, ID)).status).toBe(404);
    expect(calls.some((c) => c.table === "handoffs")).toBe(false);
  });
});
